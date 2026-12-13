use futures_util::{SinkExt, StreamExt};
use log::{debug, error, info, warn};
use serde::Deserialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::net::{TcpListener, TcpStream};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
use tokio::sync::{Mutex, RwLock, broadcast, mpsc, watch};
use tokio::time::{Duration, MissedTickBehavior, interval, timeout};
use tokio_tungstenite::{accept_async, tungstenite::Message};

use crate::media::FfmpegRequest;
use crate::mpv_stream::MpvStream;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum SubtitleTrack {
    Primary,
    Secondary,
}

impl SubtitleTrack {
    fn as_str(self) -> &'static str {
        match self {
            SubtitleTrack::Primary => "primary",
            SubtitleTrack::Secondary => "secondary",
        }
    }
}

/// Parses an ASS timestamp `H:MM:SS.cc` (centiseconds) into absolute seconds.
fn parse_ass_time(s: &str) -> Option<f64> {
    let mut parts = s.trim().split(':');
    let h: f64 = parts.next()?.trim().parse().ok()?;
    let m: f64 = parts.next()?.trim().parse().ok()?;
    let sec: f64 = parts.next()?.trim().parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(h * 3600.0 + m * 60.0 + sec)
}

/// Converts an ASS event Text field to display text: drops `{...}` override
/// blocks and any text in `\p` drawing mode (vector path commands for signs
/// and masks, e.g. `m -64 64 l -60 35 ...`), and converts hard breaks (`\N`,
/// `\n`) to newlines and hard spaces (`\h`) to spaces.
fn strip_ass_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut in_override = false;
    let mut in_drawing = false;
    while let Some(c) = chars.next() {
        match c {
            '{' => in_override = true,
            '}' => in_override = false,
            _ if in_override => {
                // `\p<n>` toggles drawing mode: >0 turns the following event
                // text into path commands, 0 returns to text. `\pos`/`\pbo`
                // have no digit after the `p`, so they never match.
                if c == '\\' && chars.peek() == Some(&'p') {
                    chars.next();
                    let mut scale: Option<u32> = None;
                    while let Some(d) = chars.peek().and_then(|d| d.to_digit(10)) {
                        scale = Some(scale.unwrap_or(0).saturating_mul(10).saturating_add(d));
                        chars.next();
                    }
                    if let Some(scale) = scale {
                        in_drawing = scale > 0;
                    }
                }
            }
            _ if in_drawing => {}
            '\\' => match chars.peek() {
                Some('N') | Some('n') => {
                    out.push('\n');
                    chars.next();
                }
                Some('h') => {
                    out.push(' ');
                    chars.next();
                }
                _ => out.push('\\'),
            },
            _ => out.push(c),
        }
    }
    out
}

/// Extracts `(start, end, style, name, text)` from a single ASS Dialogue line:
/// `[Dialogue: ]Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text`.
/// Times are absolute seconds; `text` is display-cleaned. Returns `None` for any
/// line that isn't a parseable Dialogue (headers, Comment lines, etc.).
fn parse_ass_dialogue(s: &str) -> Option<(f64, f64, &str, &str, String)> {
    let s = s.strip_prefix("Dialogue: ").unwrap_or(s);
    let mut parts = s.splitn(10, ',');
    // Layer is always an integer in a real Dialogue event; this also rejects
    // Comment lines and headers that happen to share the comma layout.
    parts.next()?.trim().parse::<i64>().ok()?;
    let start = parse_ass_time(parts.next()?)?;
    let end = parse_ass_time(parts.next()?)?;
    let style = parts.next()?.trim();
    let name = parts.next()?.trim();
    parts.next()?; // MarginL
    parts.next()?; // MarginR
    parts.next()?; // MarginV
    parts.next()?; // Effect
    let text = parts.next()?;
    Some((start, end, style, name, strip_ass_text(text)))
}

#[derive(Clone)]
pub struct Subtitle {
    pub id: u64,
    pub text: String,
    pub sub_start: f64,
    pub sub_end: f64,
    pub media_path: String,
    pub aid: i64,
    pub track: SubtitleTrack,
    /// ASS Style field; empty for non-ASS tracks (mpv reports SRT as `Default`).
    pub style: String,
    /// ASS Name/Actor field; empty when unset or for non-ASS tracks.
    pub name: String,
}

/// mpv's playback position, kept separate from `SubtitleEvent`: it changes every
/// frame, so it goes through a `watch` channel (latest value only) and is sent to
/// clients at most every `PLAYBACK_SEND_INTERVAL`, letting the page interpolate.
#[derive(Clone, Copy, PartialEq)]
pub struct Playback {
    /// `time-pos` in seconds; `None` when nothing is playing.
    pub time: Option<f64>,
    pub paused: bool,
    pub speed: f64,
}

impl Default for Playback {
    fn default() -> Self {
        Self { time: None, paused: true, speed: 1.0 }
    }
}

const PLAYBACK_SEND_INTERVAL: Duration = Duration::from_millis(100);

fn playback_message(p: &Playback) -> String {
    serde_json::json!({
        "type": "playback",
        "time": p.time,
        "paused": p.paused,
        "speed": p.speed,
    })
    .to_string()
}

#[derive(Clone)]
pub enum SubtitleEvent {
    New(Subtitle),
    MediaChanged(String),
    /// The selected primary/secondary subtitle tracks (see `track_summary`).
    Tracks(Tracks),
}

/// Summaries of the selected subtitle tracks, for the page's "now playing" line.
#[derive(Clone, Default)]
pub struct Tracks {
    primary: serde_json::Value,
    secondary: serde_json::Value,
}

impl Tracks {
    fn message(&self) -> serde_json::Value {
        serde_json::json!({
            "type": "tracks",
            "primary": self.primary,
            "secondary": self.secondary,
        })
    }
}

/// The parts of an mpv `current-tracks/sub` entry the page shows; null when no track is
/// selected (mpv then sends the property change without `data`).
fn track_summary(track: Option<&serde_json::Value>) -> serde_json::Value {
    let Some(t) = track.filter(|t| t.is_object()) else {
        return serde_json::Value::Null;
    };
    serde_json::json!({
        "id": t.get("id"),
        "title": t.get("title"),
        "lang": t.get("lang"),
        "codec": t.get("codec"),
        "external": t.get("external").and_then(|e| e.as_bool()).unwrap_or(false),
        "file": t.get("external-filename"),
    })
}

/// Identity of an emitted subtitle: track, a coarse start-time bucket (see
/// `DEDUP_BUCKET_MS`), and ASS Style/Name/text. The bucket lets mpv's exact
/// re-reports of an overlapping event collapse while keeping the same text said
/// again later as a distinct row.
type SubtitleKey = (SubtitleTrack, i64, String, String, String);

/// Width of the start-time bucket used in `SubtitleKey`, in milliseconds.
const DEDUP_BUCKET_MS: i64 = 5000;

/// Bounded set of recently emitted subtitle identities. mpv re-reports the same
/// `Dialogue` line whenever an overlapping neighbor enters or leaves the screen,
/// so without this every overlap spawns duplicate rows. FIFO eviction keeps
/// memory flat; the cap bounds how far a backward seek can re-enter watched
/// territory before lines re-emit.
struct RecentSubtitles {
    seen: HashSet<SubtitleKey>,
    order: VecDeque<SubtitleKey>,
    cap: usize,
}

impl RecentSubtitles {
    fn new(cap: usize) -> Self {
        Self {
            seen: HashSet::new(),
            order: VecDeque::new(),
            cap,
        }
    }

    /// Records `key`; returns `true` if it was newly seen (caller should emit),
    /// `false` if it's a duplicate to drop.
    fn insert(&mut self, key: SubtitleKey) -> bool {
        if !self.seen.insert(key.clone()) {
            return false;
        }
        self.order.push_back(key);
        if self.order.len() > self.cap
            && let Some(old) = self.order.pop_front()
        {
            self.seen.remove(&old);
        }
        true
    }

    fn clear(&mut self) {
        self.seen.clear();
        self.order.clear();
    }
}

struct SharedState {
    subtitles: RwLock<HashMap<u64, Subtitle>>,
    current_media_path: RwLock<Option<String>>,
    current_tracks: RwLock<Tracks>,
    /// Dedup set for the duplicate Dialogue lines mpv re-reports around overlaps.
    /// Held here (not just in `handle_mpv`) so a client `clear` request can reset
    /// it; reset on media change.
    recent: Mutex<RecentSubtitles>,
    /// Raw IPC command lines for mpv (e.g. seeks from the page), written by `handle_mpv`.
    mpv_commands: mpsc::Sender<String>,
    /// Sent to each client on connect (`server_info`), for the page's setup checklist and
    /// update notice.
    info: ServerInfo,
    /// `update_status` messages for every connected page while an update runs.
    update_events: broadcast::Sender<String>,
    /// Set while an update runs, so a second click doesn't start another installer.
    updating: AtomicBool,
}

#[derive(Clone)]
pub struct ServerInfo {
    /// The page served over HTTP on the WebSocket port (see `http_page`).
    pub page_path: PathBuf,
    /// `ffmpeg -version`'s version string, or None if ffmpeg couldn't be run.
    pub ffmpeg_version: Option<String>,
    /// The mpv config folder the installer put this server in; None turns off updating
    /// from the page (see `self_update`).
    pub install_dir: Option<std::path::PathBuf>,
}

impl SharedState {
    fn new(mpv_commands: mpsc::Sender<String>, info: ServerInfo) -> Arc<Self> {
        Arc::new(Self {
            subtitles: RwLock::new(HashMap::new()),
            current_media_path: RwLock::new(None),
            current_tracks: RwLock::new(Tracks::default()),
            recent: Mutex::new(RecentSubtitles::new(512)),
            mpv_commands,
            info,
            update_events: broadcast::channel(16).0,
            updating: AtomicBool::new(false),
        })
    }
}

async fn query_mpv_property(
    mpv: &mut MpvStream,
    property: &str,
    request_id: u64,
) -> std::io::Result<serde_json::Value> {
    let cmd = format!(
        "{{\"command\":[\"get_property\",\"{}\"],\"request_id\":{}}}\n",
        property, request_id
    );
    mpv.write_all(cmd.as_bytes()).await?;

    let mut line = String::new();
    loop {
        line.clear();
        if mpv.read_line(&mut line).await? == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "mpv IPC closed while waiting for property response",
            ));
        }
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&line)
            && json.get("request_id").and_then(|v| v.as_u64()) == Some(request_id)
        {
            return Ok(json);
        }
    }
}

async fn query_mpv_property_with_timeout(
    mpv: &mut MpvStream,
    property: &str,
    request_id: u64,
) -> std::io::Result<serde_json::Value> {
    timeout(
        Duration::from_secs(1),
        query_mpv_property(mpv, property, request_id),
    )
    .await
    .map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            format!("Timed out querying mpv property '{}'", property),
        )
    })?
}

async fn get_mpv_pid(mpv: &mut MpvStream) -> std::io::Result<u32> {
    let json = match query_mpv_property_with_timeout(mpv, "pid", 1).await {
        Ok(json) => json,
        Err(_) => query_mpv_property_with_timeout(mpv, "process-id", 2).await?,
    };
    let status = json.get("error").and_then(|e| e.as_str()).unwrap_or("");
    if status != "success" {
        return Err(std::io::Error::other(
            format!("mpv returned error querying PID: {}", status),
        ));
    }

    let pid = json
        .get("data")
        .and_then(|d| {
            d.as_u64()
                .or_else(|| d.as_i64().and_then(|n| u64::try_from(n).ok()))
        })
        .ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "mpv returned non-integer PID",
            )
        })?;

    u32::try_from(pid)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "mpv PID out of range"))
}

pub async fn run_server(
    socket_path: &str,
    port: u16,
    expected_mpv_pid: Option<u32>,
    info: ServerInfo,
) -> std::io::Result<()> {
    let mut mpv = MpvStream::connect(socket_path).await?;
    if let Some(expected) = expected_mpv_pid {
        let actual = get_mpv_pid(&mut mpv).await?;
        if actual != expected {
            return Err(std::io::Error::other(
                format!(
                    "MPV_IPC_PID_MISMATCH expected={} actual={} socket={}",
                    expected, actual, socket_path
                ),
            ));
        }
    }
    let listener = TcpListener::bind(("0.0.0.0", port)).await?;

    println!(
        "WebSocket server listening on {}",
        listener
            .local_addr()
            .map_or_else(|_| format!("port {}", port), |a| a.to_string())
    );

    let (mpv_cmd_tx, mpv_cmd_rx) = mpsc::channel::<String>(16);
    info!("Serving the page from {}", info.page_path.display());
    let state = SharedState::new(mpv_cmd_tx, info);
    let (subtitle_tx, _) = broadcast::channel::<SubtitleEvent>(64);
    let (playback_tx, _) = watch::channel(Playback::default());

    let mpv_state = state.clone();
    let mpv_tx = subtitle_tx.clone();
    let mpv_playback_tx = playback_tx.clone();
    tokio::spawn(async move {
        if let Err(e) = handle_mpv(mpv, mpv_state, mpv_tx, mpv_playback_tx, mpv_cmd_rx).await {
            error!("MPV handler error: {}", e);
        }
        info!("MPV connection closed, shutting down.");
        std::process::exit(0);
    });

    let mut client_id = 0u64;
    loop {
        let (stream, addr) = listener.accept().await?;
        client_id += 1;
        let id = client_id;

        let client_state = state.clone();
        let client_rx = subtitle_tx.subscribe();
        let client_playback_rx = playback_tx.subscribe();

        tokio::spawn(async move {
            // Plain HTTP requests (a browser opening http://127.0.0.1:<port>/) get the page;
            // WebSocket handshakes carry on to handle_client.
            match crate::http_page::peek_request_head(&stream).await {
                Ok(Some(head)) if !crate::http_page::is_websocket_upgrade(&head) => {
                    if let Err(e) =
                        crate::http_page::serve(stream, &head, &client_state.info.page_path).await
                    {
                        debug!("[http] {}: {}", addr, e);
                    }
                    return;
                }
                Ok(Some(_)) => {}
                Ok(None) => return,
                Err(e) => {
                    debug!("[http] {}: {}", addr, e);
                    return;
                }
            }
            info!("[client:{}] Connected from {}", id, addr);
            let local = addr.ip().is_loopback();
            if let Err(e) =
                handle_client(stream, id, local, client_state, client_rx, client_playback_rx).await
            {
                debug!("[client:{}] Disconnected: {}", id, e);
            } else {
                debug!("[client:{}] Disconnected", id);
            }
        });
    }
}

async fn handle_mpv(
    mut mpv: MpvStream,
    state: Arc<SharedState>,
    tx: broadcast::Sender<SubtitleEvent>,
    playback_tx: watch::Sender<Playback>,
    mut commands: mpsc::Receiver<String>,
) -> std::io::Result<()> {
    mpv.write_all(
        b"{\"command\":[\"observe_property\",1,\"sub-text/ass-full\"]}\n\
          {\"command\":[\"observe_property\",2,\"secondary-sub-text/ass-full\"]}\n\
          {\"command\":[\"observe_property\",3,\"path\"]}\n\
          {\"command\":[\"observe_property\",4,\"aid\"]}\n\
          {\"command\":[\"observe_property\",5,\"sub-delay\"]}\n\
          {\"command\":[\"observe_property\",6,\"secondary-sub-delay\"]}\n\
          {\"command\":[\"observe_property\",7,\"time-pos\"]}\n\
          {\"command\":[\"observe_property\",8,\"pause\"]}\n\
          {\"command\":[\"observe_property\",9,\"speed\"]}\n\
          {\"command\":[\"observe_property\",10,\"current-tracks/sub\"]}\n\
          {\"command\":[\"observe_property\",11,\"current-tracks/sub2\"]}\n",
    )
    .await?;
    info!("Connected to mpv, observing subtitle changes");

    // Forward client commands (seeks) to mpv. Replies come back on the read half below
    // and are ignored there, since they aren't property-change events.
    let (mut reader, mut writer) = mpv.into_split();
    tokio::spawn(async move {
        while let Some(cmd) = commands.recv().await {
            if let Err(e) = writer.write_all(cmd.as_bytes()).await {
                warn!("Failed to send command to mpv: {}", e);
                break;
            }
        }
    });

    let mut current_path: Option<String> = None;
    // Latest selected audio track id, kept current via the `aid` observe (id 4)
    // instead of being queried per subtitle. Defaults to track 1 until mpv sends
    // the initial property-change for the observe.
    let mut current_aid: i64 = 1;
    // Latest per-track subtitle delay, kept current via the sub-delay observes
    // (id 5 primary, id 6 secondary) and applied to timing at emit time.
    let mut current_sub_delay: f64 = 0.0;
    let mut current_secondary_sub_delay: f64 = 0.0;
    let mut next_subtitle_id = 1u64;
    let mut line = String::new();

    loop {
        line.clear();
        if reader.read_line(&mut line).await? == 0 {
            return Ok(()); // EOF
        }

        let Ok(json) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };

        if json.get("event") != Some(&serde_json::json!("property-change")) {
            continue;
        }

        let observer_id = json.get("id").and_then(|v| v.as_u64());

        // Playback position (7), pause state (8) and speed (9) for the page's playhead.
        if matches!(observer_id, Some(7..=9)) {
            let data = json.get("data");
            playback_tx.send_if_modified(|p| {
                let before = *p;
                match observer_id {
                    // null when no file is loaded
                    Some(7) => p.time = data.and_then(|d| d.as_f64()),
                    Some(8) => p.paused = data.and_then(|d| d.as_bool()).unwrap_or(true),
                    _ => p.speed = data.and_then(|d| d.as_f64()).unwrap_or(1.0),
                }
                *p != before
            });
            continue;
        }

        // Media file path changed (observer id 3)
        if observer_id == Some(3) {
            if let Some(path) = json.get("data").and_then(|d| d.as_str()) {
                let path = path.to_string();
                if current_path.as_deref() != Some(&path) {
                    current_path = Some(path.clone());
                    state.recent.lock().await.clear();
                    *state.current_media_path.write().await = Some(path.clone());
                    let _ = tx.send(SubtitleEvent::MediaChanged(path));
                }
            }
            continue;
        }

        // Selected primary (10) / secondary (11) subtitle track changed
        if observer_id == Some(10) || observer_id == Some(11) {
            let summary = track_summary(json.get("data"));
            let tracks = {
                let mut tracks = state.current_tracks.write().await;
                let slot = if observer_id == Some(10) {
                    &mut tracks.primary
                } else {
                    &mut tracks.secondary
                };
                if *slot == summary {
                    continue;
                }
                *slot = summary;
                tracks.clone()
            };
            let _ = tx.send(SubtitleEvent::Tracks(tracks));
            continue;
        }

        // Audio track changed (observer id 4)
        if observer_id == Some(4) {
            if let Some(aid) = json.get("data").and_then(|d| d.as_i64()) {
                current_aid = aid;
            }
            continue;
        }

        // Subtitle delay changed: primary (id 5) or secondary (id 6).
        if observer_id == Some(5) || observer_id == Some(6) {
            if let Some(delay) = json.get("data").and_then(|d| d.as_f64()) {
                if observer_id == Some(5) {
                    current_sub_delay = delay;
                } else {
                    current_secondary_sub_delay = delay;
                }
            }
            continue;
        }

        // Subtitle changed: primary (observer id 1) or secondary (observer id 2).
        // The payload is the `sub-text/ass-full` value: zero or more `Dialogue:`
        // lines (joined by newlines) describing every event currently on screen.
        let track = match observer_id {
            Some(1) => SubtitleTrack::Primary,
            Some(2) => SubtitleTrack::Secondary,
            _ => continue,
        };

        let Some(ass_full) = json.get("data").and_then(|d| d.as_str()) else {
            continue;
        };

        let delay = match track {
            SubtitleTrack::Primary => current_sub_delay,
            SubtitleTrack::Secondary => current_secondary_sub_delay,
        };
        let media_path = current_path.clone().unwrap_or_default();

        // Each Dialogue line carries its own absolute Start/End, so overlapping
        // events become independent rows with correct timing.
        for dialogue in ass_full.lines() {
            let Some((raw_start, raw_end, style, name, text)) = parse_ass_dialogue(dialogue)
            else {
                continue;
            };
            if text.is_empty() {
                continue;
            }

            // Bucket the raw (pre-delay) start so re-reports collapse but the
            // same text recurring later stays a distinct row.
            let bucket = (raw_start * 1000.0).round() as i64 / DEDUP_BUCKET_MS;
            let key = (track, bucket, style.to_string(), name.to_string(), text.clone());
            if !state.recent.lock().await.insert(key) {
                continue;
            }

            let subtitle_id = next_subtitle_id;
            next_subtitle_id += 1;

            let sub = Subtitle {
                id: subtitle_id,
                text,
                sub_start: raw_start + delay,
                sub_end: raw_end + delay,
                media_path: media_path.clone(),
                aid: current_aid,
                track,
                style: style.to_string(),
                name: name.to_string(),
            };
            debug!("[{}:{}] Broadcasting", track.as_str(), subtitle_id);
            info!("[{}:{}] {}", track.as_str(), subtitle_id, sub.text);
            state.subtitles.write().await.insert(subtitle_id, sub.clone());
            let _ = tx.send(SubtitleEvent::New(sub));
        }
        continue;
    }
}

async fn handle_client(
    stream: TcpStream,
    id: u64,
    // Connected from this computer; only those clients may update the server.
    local: bool,
    state: Arc<SharedState>,
    mut subtitle_rx: broadcast::Receiver<SubtitleEvent>,
    mut playback_rx: watch::Receiver<Playback>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let ws = accept_async(stream).await?;
    let (mut ws_tx, mut ws_rx) = ws.split();

    if let Some(path) = state.current_media_path.read().await.clone() {
        let msg = serde_json::json!({ "type": "media_changed", "path": path });
        ws_tx.send(Message::Text(msg.to_string().into())).await?;
    }
    let tracks = state.current_tracks.read().await.message();
    ws_tx.send(Message::Text(tracks.to_string().into())).await?;

    let server_info = serde_json::json!({
        "type": "server_info",
        "version": env!("CARGO_PKG_VERSION"),
        "ffmpeg": { "found": state.info.ffmpeg_version.is_some(), "version": state.info.ffmpeg_version },
        "can_update": local && state.info.install_dir.is_some(),
    });
    ws_tx.send(Message::Text(server_info.to_string().into())).await?;

    let initial_playback = *playback_rx.borrow_and_update();
    ws_tx.send(Message::Text(playback_message(&initial_playback).into())).await?;
    let mut update_rx = state.update_events.subscribe();
    let mut playback_tick = interval(PLAYBACK_SEND_INTERVAL);
    playback_tick.set_missed_tick_behavior(MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = playback_tick.tick() => {
                if playback_rx.has_changed().unwrap_or(false) {
                    let playback = *playback_rx.borrow_and_update();
                    ws_tx.send(Message::Text(playback_message(&playback).into())).await?;
                }
            }

            Ok(event) = subtitle_rx.recv() => {
                let msg = match event {
                    SubtitleEvent::New(sub) => serde_json::json!({
                        "type": "subtitle",
                        "id": sub.id,
                        "subtitle": sub.text,
                        "sub_start": sub.sub_start,
                        "sub_end": sub.sub_end,
                        "track": sub.track.as_str(),
                        "style": sub.style,
                        "name": sub.name,
                    }),
                    SubtitleEvent::MediaChanged(path) => serde_json::json!({
                        "type": "media_changed",
                        "path": path,
                    }),
                    SubtitleEvent::Tracks(tracks) => tracks.message(),
                };
                ws_tx.send(Message::Text(msg.to_string().into())).await?;
            }

            Ok(status) = update_rx.recv() => {
                ws_tx.send(Message::Text(status.into())).await?;
            }

            Some(msg) = ws_rx.next() => {
                let msg = msg?;
                if let Message::Text(text) = msg {
                    if let Some(response) = handle_request(&text, id, local, &state).await {
                        ws_tx.send(Message::Text(response.into())).await?;
                    }
                } else if msg.is_close() {
                    return Ok(());
                }
            }

            else => return Ok(()),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "request", rename_all = "snake_case")]
enum ProtocolRequest {
    Thumbnail {
        id: u64,
        end_id: Option<u64>,
        image_config: Option<crate::media::ImageConfig>,
    },
    Audio {
        id: u64,
        offset_start: Option<f64>,
        offset_end: Option<f64>,
        audio_config: Option<crate::media::AudioConfig>,
    },
    AudioRange {
        start_id: u64,
        end_id: u64,
        offset_start: Option<f64>,
        offset_end: Option<f64>,
        audio_config: Option<crate::media::AudioConfig>,
    },
    /// The UI "clear" button: reset the dedup set so already-seen subtitles can
    /// stream in again (e.g. after clearing the screen and seeking back).
    Clear,
    /// Scrubbing the playhead on the timeline's ruler. `exact` is false while dragging
    /// (keyframe seeks keep up with the pointer) and true on release.
    Seek { time: f64, exact: Option<bool> },
    /// The page's play/pause button and space-bar hotkey.
    TogglePause,
    /// After the page opens a card in Anki's browser: bring Anki's windows to the front,
    /// which the page can't do itself.
    FocusAnki,
    /// The page's "Update" button: install release `v<version>` over this installation,
    /// then have the mpv script restart the server. Progress goes out as `update_status`.
    Update { version: String },
}

fn update_status(state: &str, version: &str, message: Option<&str>) -> String {
    serde_json::json!({
        "type": "update_status",
        "state": state,
        "version": version,
        "message": message,
    })
    .to_string()
}

fn start_update(
    client_id: u64,
    local: bool,
    version: String,
    state: &Arc<SharedState>,
) -> Option<String> {
    let refuse = |why: &str| Some(update_status("error", &version, Some(why)));
    if !local {
        return refuse("updates can only be started from the computer running mpv");
    }
    let Some(dir) = state.info.install_dir.clone() else {
        return refuse("this server wasn't installed by the installer, so it can't update itself");
    };
    if !crate::self_update::is_valid_version(&version) {
        return refuse("not a release version");
    }
    if state.updating.swap(true, Ordering::SeqCst) {
        return refuse("an update is already running");
    }

    info!("[client:{}] Updating to v{} in {}", client_id, version, dir.display());
    let state = state.clone();
    tokio::spawn(async move {
        let _ = state.update_events.send(update_status("running", &version, None));
        match crate::self_update::install(&dir, &version).await {
            Ok(()) => {
                info!("[update] Installed v{}; asking the mpv script to restart the server", version);
                let _ = state.update_events.send(update_status("installed", &version, None));
                // Give the message a moment to reach the pages before the server goes away.
                tokio::time::sleep(Duration::from_millis(500)).await;
                let cmd = serde_json::json!({ "command": ["script-message", "restart-subtitleminer"] });
                let _ = state.mpv_commands.send(format!("{}\n", cmd)).await;
            }
            Err(e) => {
                warn!("[update] Failed: {}", e);
                let _ = state.update_events.send(update_status("error", &version, Some(&e)));
            }
        }
        state.updating.store(false, Ordering::SeqCst);
    });
    None
}

async fn handle_request(
    text: &str,
    client_id: u64,
    local: bool,
    state: &Arc<SharedState>,
) -> Option<String> {
    let request: ProtocolRequest = serde_json::from_str(text).ok()?;

    match request {
        ProtocolRequest::Update { version } => start_update(client_id, local, version, state),
        ProtocolRequest::Clear => {
            state.recent.lock().await.clear();
            info!("[client:{}] Cleared subtitle dedup set", client_id);
            None
        }
        ProtocolRequest::FocusAnki => {
            let raised = tokio::task::spawn_blocking(crate::anki_window::bring_anki_to_front)
                .await
                .unwrap_or(false);
            debug!("[client:{}] Focus Anki: {}", client_id, if raised { "raised" } else { "no window" });
            None
        }
        ProtocolRequest::TogglePause => {
            let cmd = serde_json::json!({ "command": ["cycle", "pause"] });
            debug!("[client:{}] Toggle pause", client_id);
            let _ = state.mpv_commands.try_send(format!("{}\n", cmd));
            None
        }
        ProtocolRequest::Seek { time, exact } => {
            if !time.is_finite() {
                return None;
            }
            let mode = if exact.unwrap_or(true) {
                "absolute+exact"
            } else {
                "absolute+keyframes"
            };
            let cmd = serde_json::json!({ "command": ["seek", time.max(0.0), mode] });
            debug!("[client:{}] Seek to {:.2}s ({})", client_id, time, mode);
            // Drop the seek rather than queue it if mpv is behind; a newer one will follow.
            let _ = state.mpv_commands.try_send(format!("{}\n", cmd));
            None
        }
        ProtocolRequest::AudioRange {
            start_id,
            end_id,
            offset_start,
            offset_end,
            audio_config,
        } => {
            let store = state.subtitles.read().await;
            let start = store.get(&start_id)?;
            let end = store.get(&end_id)?;
            let ffmpeg_req = FfmpegRequest::audio_range(
                start.sub_start,
                end.sub_end,
                &start.media_path,
                start.aid,
                offset_start,
                offset_end,
                audio_config,
            );
            drop(store);

            info!(
                "[client:{}] Requesting audio_range from subtitle {} to {}",
                client_id, start_id, end_id
            );

            let data = tokio::task::spawn_blocking(move || ffmpeg_req.execute())
                .await
                .ok()?;

            Some(
                serde_json::json!({
                    "type": "audio_range",
                    "start_id": start_id,
                    "end_id": end_id,
                    "data": data,
                })
                .to_string(),
            )
        }
        _ => {
            let (subtitle_id, media_type, ffmpeg_req) = match request {
                ProtocolRequest::Thumbnail { id, end_id, image_config } => {
                    let store = state.subtitles.read().await;
                    let mut sub = store.get(&id)?.clone();
                    if let Some(eid) = end_id
                        && let Some(end_sub) = store.get(&eid) {
                            sub.sub_end = end_sub.sub_end;
                        }
                    drop(store);
                    (
                        id,
                        "thumbnail",
                        FfmpegRequest::thumbnail(&sub, image_config),
                    )
                }
                ProtocolRequest::Audio {
                    id,
                    offset_start,
                    offset_end,
                    audio_config,
                } => {
                    let store = state.subtitles.read().await;
                    let sub = store.get(&id)?.clone();
                    drop(store);
                    (
                        id,
                        "audio",
                        FfmpegRequest::audio(&sub, offset_start, offset_end, audio_config),
                    )
                }
                _ => unreachable!(),
            };

            info!(
                "[client:{}] Requesting {} for subtitle {}",
                client_id, media_type, subtitle_id
            );

            let req_type = media_type.to_string();
            let data = tokio::task::spawn_blocking(move || ffmpeg_req.execute())
                .await
                .ok()?;

            if data.is_some() {
                debug!("[media] {} ready for subtitle {}", req_type, subtitle_id);
            } else {
                warn!(
                    "[media] Failed to generate {} for subtitle {}",
                    req_type, subtitle_id
                );
            }

            Some(
                serde_json::json!({
                    "type": req_type,
                    "id": subtitle_id,
                    "data": data,
                })
                .to_string(),
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ass_time_parses_h_mm_ss_cc() {
        assert_eq!(parse_ass_time("0:00:01.50"), Some(1.5));
        assert_eq!(parse_ass_time("0:00:00.00"), Some(0.0));
        assert_eq!(parse_ass_time("1:02:03.00"), Some(3723.0));
        assert_eq!(parse_ass_time(" 0:00:01.50 "), Some(1.5));
    }

    #[test]
    fn ass_time_rejects_malformed() {
        assert_eq!(parse_ass_time("00:01.50"), None); // missing hours field
        assert_eq!(parse_ass_time("0:00:01:50"), None); // too many fields
        assert_eq!(parse_ass_time("a:b:c"), None);
    }

    #[test]
    fn strip_ass_text_removes_overrides_and_breaks() {
        assert_eq!(strip_ass_text("{\\i1}Hello{\\i0}"), "Hello");
        assert_eq!(strip_ass_text("Line1\\NLine2"), "Line1\nLine2");
        assert_eq!(strip_ass_text("a\\hb"), "a b");
        assert_eq!(strip_ass_text("plain"), "plain");
        // backslash not introducing a known escape is kept verbatim
        assert_eq!(strip_ass_text("a\\xb"), "a\\xb");
    }

    #[test]
    fn strip_ass_text_drops_drawing_mode() {
        // A pure drawing event (typeset sign/mask) strips to nothing.
        assert_eq!(strip_ass_text("{\\p1}m -64 64 l -60 35 17 -32{\\p0}"), "");
        // Unterminated drawing mode drops the rest of the line.
        assert_eq!(strip_ass_text("{\\an7\\p1}m 0 0 l 100 0 100 100"), "");
        // Higher scales are still drawing mode; \p0 returns to text.
        assert_eq!(strip_ass_text("{\\p4}m 0 0 l 8 0{\\p0}after"), "after");
        // \pos and \pbo are not drawing toggles.
        assert_eq!(strip_ass_text("{\\pos(400,570)}Hello"), "Hello");
        assert_eq!(strip_ass_text("{\\pbo-4}Hello"), "Hello");
    }

    #[test]
    fn parse_dialogue_extracts_fields() {
        let line = "Dialogue: 0,0:00:01.00,0:00:03.50,Default,Alice,0,0,0,,{\\i1}Hi{\\i0} there";
        let (start, end, style, name, text) = parse_ass_dialogue(line).unwrap();
        assert_eq!(start, 1.0);
        assert_eq!(end, 3.5);
        assert_eq!(style, "Default");
        assert_eq!(name, "Alice");
        assert_eq!(text, "Hi there");
    }

    #[test]
    fn parse_dialogue_handles_srt_converted_and_commas_in_text() {
        // SRT converted by mpv: single Default style, empty Name, plain text.
        let line = "Dialogue: 0,0:00:05.00,0:00:07.00,Default,,0,0,0,,Wait, stop!";
        let (start, end, style, name, text) = parse_ass_dialogue(line).unwrap();
        assert_eq!((start, end), (5.0, 7.0));
        assert_eq!(style, "Default");
        assert_eq!(name, "");
        assert_eq!(text, "Wait, stop!"); // comma in the Text field is preserved
    }

    #[test]
    fn parse_dialogue_rejects_non_dialogue() {
        assert!(parse_ass_dialogue("Comment: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,x").is_none());
        assert!(parse_ass_dialogue("[Script Info]").is_none());
    }

    fn key(text: &str) -> SubtitleKey {
        (SubtitleTrack::Primary, 0, "Default".to_string(), String::new(), text.to_string())
    }

    #[test]
    fn recent_subtitles_dedups_repeats() {
        let mut recent = RecentSubtitles::new(4);
        assert!(recent.insert(key("a"))); // first sighting -> emit
        assert!(!recent.insert(key("a"))); // re-report -> drop
        assert!(recent.insert(key("b")));
        recent.clear();
        assert!(recent.insert(key("a"))); // cleared -> emit again
    }

    #[test]
    fn recent_subtitles_evicts_oldest_past_cap() {
        let mut recent = RecentSubtitles::new(2);
        recent.insert(key("a"));
        recent.insert(key("b"));
        recent.insert(key("c")); // evicts "a"
        assert!(recent.insert(key("a"))); // "a" no longer remembered -> emit
        assert!(!recent.insert(key("c"))); // "c" still within window -> drop
    }
}
