use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use log::{debug, error, info, warn};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::sync::{Mutex, RwLock, broadcast, watch};
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::{Duration, MissedTickBehavior, interval, timeout};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{ErrorResponse, Request, Response},
    },
};

use crate::media::FfmpegRequest;
use crate::mpv_capture::{Captures, Frame};
use crate::mpv_commands::CommandQueue;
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

// mpv reports time-pos on every frame. Borrow the envelope strings and skip
// unrelated fields. Only data varies in shape across observed properties.
#[derive(Deserialize)]
struct MpvEvent<'a> {
    event: Option<&'a str>,
    id: Option<u64>,
    request_id: Option<u64>,
    error: Option<&'a str>,
    data: Option<serde_json::Value>,
    args: Option<Vec<String>>,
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
        Self {
            time: None,
            paused: true,
            speed: 1.0,
        }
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

// Raw ASS timestamps are in centiseconds, independent of playback delay.
type SubtitleKey = (SubtitleTrack, Option<i64>, i64, i64, String, String, String);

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

const HISTORY_LIMIT: usize = 5000;
const PAGE_WINDOW: usize = 200;

struct SharedState {
    session_id: String,
    subtitles: RwLock<BTreeMap<u64, Subtitle>>,
    media_slots: Semaphore,
    /// Prefetches (`"priority": "low"`) take this before a media slot, so at most one
    /// runs at a time and a slot is always left for requests someone is waiting on.
    prefetch_slots: Semaphore,
    media_queue: Arc<Semaphore>,
    current_media_path: RwLock<Option<String>>,
    current_tracks: RwLock<Tracks>,
    /// Dedup set for the duplicate Dialogue lines mpv re-reports around overlaps.
    /// Held here (not just in `handle_mpv`) so a client `clear` request can reset
    /// it; reset on media change.
    recent: Mutex<RecentSubtitles>,
    /// Raw IPC command lines for mpv (e.g. seeks from the page), written by `handle_mpv`.
    mpv_commands: Arc<CommandQueue>,
    playback: watch::Sender<Playback>,
    miners: std::sync::Mutex<HashMap<u64, tokio::sync::mpsc::Sender<Mine>>>,
    mining: Arc<Semaphore>,
    captures: Captures,
    /// Sent to each client on connect (`server_info`), for the page's setup checklist and
    /// update notice.
    info: ServerInfo,
    /// `update_status` messages for every connected page while an update runs.
    update_events: broadcast::Sender<String>,
    /// Set while an update runs, so a second click doesn't start another installer.
    updating: AtomicBool,
    /// The newest subtitle id when a page last pressed Clear. History replays (a page
    /// reloading or reconnecting) never go back past it, so cleared lines stay cleared.
    cleared_through: AtomicU64,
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
    fn new(mpv_commands: Arc<CommandQueue>, info: ServerInfo) -> Arc<Self> {
        Arc::new(Self {
            session_id: uuid::Uuid::new_v4().to_string(),
            subtitles: RwLock::new(BTreeMap::new()),
            media_slots: Semaphore::new(2),
            prefetch_slots: Semaphore::new(1),
            media_queue: Arc::new(Semaphore::new(16)),
            current_media_path: RwLock::new(None),
            current_tracks: RwLock::new(Tracks::default()),
            recent: Mutex::new(RecentSubtitles::new(512)),
            mpv_commands,
            playback: watch::channel(Playback::default()).0,
            miners: Default::default(),
            mining: Arc::new(Semaphore::new(1)),
            captures: Captures::default(),
            info,
            update_events: broadcast::channel(16).0,
            updating: AtomicBool::new(false),
            cleared_through: AtomicU64::new(0),
        })
    }

    fn osd(&self, message: &str) {
        let text: String = message.chars().take(180).collect();
        let cmd = serde_json::json!({"command":["show-text", text, 4000]});
        let _ = self.mpv_commands.push(format!("{cmd}\n"));
    }

    async fn mine(self: &Arc<Self>, path: &str, dialogue: &str, delay: f64) {
        let Ok(permit) = self.mining.clone().try_acquire_owned() else {
            self.osd("Anki send already in progress");
            return;
        };
        let page = {
            let mut pages = self.miners.lock().unwrap();
            pages.retain(|_, tx| !tx.is_closed());
            if pages.len() != 1 {
                self.osd(if pages.is_empty() {
                    "Open the mining page with Ctrl+o"
                } else {
                    "Select this video in only one mining page"
                });
                return;
            }
            pages.values().next().unwrap().clone()
        };
        // Match the actual on-screen ASS events, even after a seek or track switch.
        let rows = self.subtitles.read().await;
        let ids: Vec<_> = dialogue
            .lines()
            .filter_map(parse_ass_dialogue)
            .filter_map(|(start, end, style, name, text)| {
                rows.values()
                    .rev()
                    .find(|row| {
                        row.track == SubtitleTrack::Primary
                            && row.media_path == path
                            && row.sub_start == start + delay
                            && row.sub_end == end + delay
                            && row.style == style
                            && row.name == name
                            && row.text == text
                    })
                    .map(|row| row.id)
            })
            .collect();
        drop(rows);
        if ids.is_empty() {
            self.osd("Current subtitle unavailable. Check the timeline.");
            return;
        }
        let (reply, result) = tokio::sync::oneshot::channel();
        let request = Mine {
            started_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            token: uuid::Uuid::new_v4().to_string(),
            ids,
            reply,
        };
        if page.try_send(request).is_err() {
            self.osd("Mining page unavailable");
            return;
        }
        let state = self.clone();
        tokio::spawn(async move {
            let _permit = permit;
            match timeout(Duration::from_secs(300), result).await {
                Ok(Ok(message)) => state.osd(&message),
                _ => state.osd("No confirmation. Check Anki before retrying."),
            }
        });
    }
}

struct Mine {
    started_ms: u64,
    token: String,
    ids: Vec<u64>,
    reply: tokio::sync::oneshot::Sender<String>,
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
        return Err(std::io::Error::other(format!(
            "mpv returned error querying PID: {}",
            status
        )));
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
    ready_token: Option<&str>,
    info: ServerInfo,
) -> std::io::Result<()> {
    let mut mpv = MpvStream::connect(socket_path).await?;
    if let Some(expected) = expected_mpv_pid {
        let actual = get_mpv_pid(&mut mpv).await?;
        if actual != expected {
            return Err(std::io::Error::other(format!(
                "MPV_IPC_PID_MISMATCH expected={} actual={} socket={}",
                expected, actual, socket_path
            )));
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    let bound_port = listener.local_addr().map_or(port, |a| a.port());

    println!("WebSocket server listening on 127.0.0.1:{}", bound_port);
    // Tell the mpv script's launch attempt that the page can now be opened. This process's
    // stdout only reaches the script once it exits, so this goes over mpv's IPC instead.
    if let Some(token) = ready_token {
        mpv.write_all(ready_message(token, bound_port).as_bytes())
            .await?;
    }

    let mpv_commands = Arc::new(CommandQueue::new());
    info!("Serving the page from {}", info.page_path.display());
    let state = SharedState::new(mpv_commands.clone(), info);
    let (subtitle_tx, _) = broadcast::channel::<SubtitleEvent>(64);

    let mpv_state = state.clone();
    let mpv_tx = subtitle_tx.clone();
    tokio::spawn(async move {
        if let Err(e) = handle_mpv(mpv, mpv_state, mpv_tx, mpv_commands).await {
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
        // Subscribe and capture the replay boundary together so recovery never
        // revives lines from before this connection.
        let (client_rx, last_id) = {
            let history = state.subtitles.read().await;
            (
                subtitle_tx.subscribe(),
                history.keys().next_back().copied().unwrap_or(0),
            )
        };
        let client_playback_rx = state.playback.subscribe();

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
            if let Err(e) = handle_client(
                stream,
                id,
                local,
                client_state,
                client_rx,
                client_playback_rx,
                last_id,
            )
            .await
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
    commands: Arc<CommandQueue>,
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

    // Keep IPC writes independent of the property stream and capture acknowledgements.
    let (mut reader, mut writer) = mpv.into_split();
    tokio::spawn(async move {
        loop {
            let cmd = commands.next().await;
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

        let Ok(event) = serde_json::from_str::<MpvEvent>(&line) else {
            continue;
        };
        if event.event == Some("client-message")
            && let Some([name, path, dialogue]) = event.args.as_deref()
            && name == "subtitleminer-mine"
        {
            state.mine(path, dialogue, current_sub_delay).await;
            continue;
        }
        if event.event != Some("property-change") {
            if let Some(id) = event.request_id
                && id >= 100
            {
                state
                    .captures
                    .complete(id, event.error == Some("success"))
                    .await;
            }
            continue;
        }
        let observer_id = event.id;
        let data = event.data.as_ref();

        // Playback position (7), pause state (8) and speed (9) for the page's playhead.
        if matches!(observer_id, Some(7..=9)) {
            state.playback.send_if_modified(|p| {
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
            if let Some(path) = data.and_then(|d| d.as_str()) {
                let path = path.to_string();
                if current_path.as_deref() != Some(&path) {
                    current_path = Some(path.clone());
                    state.recent.lock().await.clear();
                    state.subtitles.write().await.clear();
                    *state.current_media_path.write().await = Some(path.clone());
                    let _ = tx.send(SubtitleEvent::MediaChanged(path));
                }
            }
            continue;
        }

        // Selected primary (10) / secondary (11) subtitle track changed
        if observer_id == Some(10) || observer_id == Some(11) {
            let summary = track_summary(data);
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
            if let Some(aid) = data.and_then(|d| d.as_i64()) {
                current_aid = aid;
            }
            continue;
        }

        // Subtitle delay changed: primary (id 5) or secondary (id 6).
        if observer_id == Some(5) || observer_id == Some(6) {
            if let Some(delay) = data.and_then(|d| d.as_f64()) {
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

        let Some(ass_full) = data.and_then(|d| d.as_str()) else {
            continue;
        };

        let delay = match track {
            SubtitleTrack::Primary => current_sub_delay,
            SubtitleTrack::Secondary => current_secondary_sub_delay,
        };
        let media_path = current_path.clone().unwrap_or_default();
        let track_id = {
            let tracks = state.current_tracks.read().await;
            match track {
                SubtitleTrack::Primary => &tracks.primary,
                SubtitleTrack::Secondary => &tracks.secondary,
            }
            .get("id")
            .and_then(|id| id.as_i64())
        };

        // Each Dialogue line carries its own absolute Start/End, so overlapping
        // events become independent rows with correct timing.
        for dialogue in ass_full.lines() {
            let Some((raw_start, raw_end, style, name, text)) = parse_ass_dialogue(dialogue) else {
                continue;
            };
            if text.is_empty() {
                continue;
            }

            let key = (
                track,
                track_id,
                (raw_start * 100.0).round() as i64,
                (raw_end * 100.0).round() as i64,
                style.to_string(),
                name.to_string(),
                text.clone(),
            );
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
            let mut history = state.subtitles.write().await;
            history.insert(subtitle_id, sub.clone());
            if history.len() > HISTORY_LIMIT {
                history.pop_first();
            }
            let _ = tx.send(SubtitleEvent::New(sub));
        }
        continue;
    }
}

/// The newest PAGE_WINDOW lines after `after`, oldest first, and whether older ones were
/// left out.
fn rows_after(history: &BTreeMap<u64, Subtitle>, after: u64) -> (Vec<Subtitle>, bool) {
    let mut rows: Vec<_> = history
        .range((after + 1)..)
        .rev()
        .take(PAGE_WINDOW + 1)
        .map(|(_, sub)| sub.clone())
        .collect();
    let truncated = rows.len() > PAGE_WINDOW;
    rows.truncate(PAGE_WINDOW);
    rows.reverse();
    (rows, truncated)
}

fn subtitle_message(sub: &Subtitle) -> serde_json::Value {
    serde_json::json!({
        "type": "subtitle", "id": sub.id, "subtitle": sub.text,
        "sub_start": sub.sub_start, "sub_end": sub.sub_end,
        "track": sub.track.as_str(), "style": sub.style, "name": sub.name,
    })
}

fn local_authority(value: &str) -> bool {
    let (host, port) = value.split_once(':').unwrap_or((value, "80"));
    matches!(host, "localhost" | "127.0.0.1") && port.parse::<u16>().is_ok()
}

// One page can control several local mpv ports. Native clients may omit Origin.
#[allow(clippy::result_large_err)]
fn check_origin(req: &Request, response: Response) -> Result<Response, ErrorResponse> {
    let headers = req.headers();
    let local_host = headers
        .get("host")
        .and_then(|h| h.to_str().ok())
        .is_some_and(local_authority);
    let local_origin = headers.get_all("origin").iter().all(|h| {
        h.to_str()
            .ok()
            .and_then(|s| s.strip_prefix("http://"))
            .is_some_and(local_authority)
    });
    if local_host && local_origin {
        Ok(response)
    } else {
        Err(Response::builder()
            .status(403)
            .body(Some("Local page required".into()))
            .unwrap())
    }
}

/// A client's queued and running media requests. Dropping it (the client disconnecting)
/// aborts them all.
#[derive(Default)]
struct ClientJobs {
    set: JoinSet<Message>,
    mining_tx: Option<tokio::sync::mpsc::Sender<Mine>>,
    pending_mine: Option<Mine>,
    /// By request_id, so the page can cancel a prefetch it no longer needs.
    by_request: HashMap<u64, AbortHandle>,
}

async fn handle_client(
    stream: TcpStream,
    id: u64,
    // Connected from this computer; only those clients may update the server.
    local: bool,
    state: Arc<SharedState>,
    mut subtitle_rx: broadcast::Receiver<SubtitleEvent>,
    mut playback_rx: watch::Receiver<Playback>,
    mut last_sent: u64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let ws = accept_hdr_async(stream, check_origin).await?;
    let (mut ws_tx, mut ws_rx) = ws.split();

    let server_info = serde_json::json!({
        "type": "server_info",
        "session_id": state.session_id,
        "version": env!("CARGO_PKG_VERSION"),
        "ffmpeg": { "found": state.info.ffmpeg_version.is_some(), "version": state.info.ffmpeg_version },
        "can_update": local && state.info.install_dir.is_some(),
    });
    ws_tx
        .send(Message::Text(server_info.to_string().into()))
        .await?;

    let initial_path = state.current_media_path.read().await.clone();
    if let Some(path) = initial_path {
        let msg = serde_json::json!({ "type": "media_changed", "path": path });
        ws_tx.send(Message::Text(msg.to_string().into())).await?;
    }
    // Dropping the set on EOF or send failure aborts this client's queued and running work.
    let (tx, mut mining_rx) = tokio::sync::mpsc::channel(1);
    let mut jobs = ClientJobs {
        mining_tx: Some(tx),
        ..Default::default()
    };
    let tracks = state.current_tracks.read().await.message();
    ws_tx.send(Message::Text(tracks.to_string().into())).await?;

    let initial_playback = *playback_rx.borrow_and_update();
    ws_tx
        .send(Message::Text(playback_message(&initial_playback).into()))
        .await?;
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

            result = subtitle_rx.recv() => {
                let event = match result {
                    Ok(event) => event,
                    Err(broadcast::error::RecvError::Closed) => return Ok(()),
                    Err(broadcast::error::RecvError::Lagged(count)) => {
                        warn!("[client:{id}] Missed {count} events, replaying recent subtitles");
                        // The producer holds this lock through the broadcast. Resubscribe
                        // under it so the snapshot and live stream meet without a gap.
                        let history = state.subtitles.read().await;
                        subtitle_rx = subtitle_rx.resubscribe();
                        let path = state.current_media_path.read().await.clone();
                        let tracks = state.current_tracks.read().await.message();
                        let (rows, truncated) = rows_after(&history, last_sent);
                        drop(history);
                        let notice = serde_json::json!({"type":"lagged","count":count,"truncated":truncated});
                        ws_tx.send(Message::Text(notice.to_string().into())).await?;
                        if let Some(path) = path {
                            let media = serde_json::json!({"type":"media_changed","path":path});
                            ws_tx.send(Message::Text(media.to_string().into())).await?;
                        }
                        ws_tx.send(Message::Text(tracks.to_string().into())).await?;
                        for sub in rows {
                            last_sent = sub.id;
                            ws_tx.send(Message::Text(subtitle_message(&sub).to_string().into())).await?;
                        }
                        continue;
                    }
                };
                let msg = match event {
                    SubtitleEvent::New(sub) => {
                        if sub.id <= last_sent {
                            continue;
                        }
                        last_sent = sub.id;
                        subtitle_message(&sub)
                    }
                    SubtitleEvent::MediaChanged(path) => serde_json::json!({
                        "type": "media_changed",
                        "path": path,
                    }),
                    SubtitleEvent::Tracks(tracks) => tracks.message(),
                };
                ws_tx.send(Message::Text(msg.to_string().into())).await?;
            }

            Some(mine) = mining_rx.recv() => {
                if mine.reply.is_closed() { continue; }
                let msg = serde_json::json!({"type":"mine", "ids":mine.ids, "token":mine.token, "started_ms":mine.started_ms});
                jobs.pending_mine = Some(mine);
                ws_tx.send(Message::Text(msg.to_string().into())).await?;
            }

            Ok(status) = update_rx.recv() => {
                ws_tx.send(Message::Text(status.into())).await?;
            }

            Some(result) = jobs.set.join_next(), if !jobs.set.is_empty() => {
                match result {
                    Ok(response) => ws_tx.send(response).await?,
                    // Cancelled by the page; it has already given up on the reply.
                    Err(e) if e.is_cancelled() => {}
                    Err(e) => return Err(e.into()),
                }
            }

            incoming = ws_rx.next() => {
                let Some(msg) = incoming else { return Ok(()) };
                let msg = msg?;
                if let Message::Text(text) = msg {
                    if let Some(response) =
                        handle_request(&text, id, local, &state, &mut jobs, &mut last_sent).await
                    {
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
    MiningPage {
        active: bool,
    },
    MiningResult {
        token: String,
        message: String,
    },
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
    /// Sent by the page once connected: the current file's lines newer than `after_id`
    /// (the newest it already has from this server session, 0 after a reload), so a
    /// reloaded or reconnected page doesn't start with an empty timeline.
    History {
        after_id: Option<u64>,
    },
    /// Scrubbing the playhead on the timeline's ruler. `exact` is false while dragging
    /// (keyframe seeks keep up with the pointer) and true on release.
    Seek {
        time: f64,
        exact: Option<bool>,
    },
    /// The page's play/pause button and space-bar hotkey.
    TogglePause,
    /// Abandon a media request (by its request_id), e.g. a prefetch for a selection that
    /// has since changed. No reply is sent for the cancelled request.
    Cancel {
        cancel_id: u64,
    },
    /// After the page opens a card in Anki's browser: bring Anki's windows to the front,
    /// which the page can't do itself.
    FocusAnki,
    /// The page's "Update" button: install release `v<version>` over this installation,
    /// then have the mpv script restart the server. Progress goes out as `update_status`.
    Update {
        version: String,
    },
}

/// The script-message the mpv script waits for before it treats the server as started.
fn ready_message(token: &str, port: u16) -> String {
    let cmd = serde_json::json!({
        "command": ["script-message", "subtitleminer-ready", token, port.to_string()]
    });
    format!("{}\n", cmd)
}

/// Sent when a playback command couldn't be queued for mpv.
fn command_error(request: &str) -> String {
    serde_json::json!({
        "type": "command_error",
        "request": request,
        "error": "mpv isn't accepting commands",
    })
    .to_string()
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

    info!(
        "[client:{}] Updating to v{} in {}",
        client_id,
        version,
        dir.display()
    );
    let state = state.clone();
    tokio::spawn(async move {
        let _ = state
            .update_events
            .send(update_status("running", &version, None));
        match crate::self_update::install(&dir, &version).await {
            Ok(()) => {
                info!(
                    "[update] Installed v{}; asking the mpv script to restart the server",
                    version
                );
                let _ = state
                    .update_events
                    .send(update_status("installed", &version, None));
                // Give the message a moment to reach the pages before the server goes away.
                tokio::time::sleep(Duration::from_millis(500)).await;
                let cmd =
                    serde_json::json!({ "command": ["script-message", "restart-subtitleminer"] });
                if state.mpv_commands.push(format!("{}\n", cmd)).is_err() {
                    warn!("[update] mpv isn't taking commands; restart mpv to finish the update");
                }
            }
            Err(e) => {
                warn!("[update] Failed: {}", e);
                let _ = state
                    .update_events
                    .send(update_status("error", &version, Some(&e)));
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
    jobs: &mut ClientJobs,
    // The newest subtitle id sent to this client; a history reply moves it on so the
    // same lines aren't sent again live.
    last_sent: &mut u64,
) -> Option<String> {
    let payload: serde_json::Value = serde_json::from_str(text).ok()?;
    let request_id = payload["request_id"].clone();
    let error = |reason: &str| {
        serde_json::json!({
            "type":"media_error", "request_id":request_id, "error":reason
        })
        .to_string()
    };
    if let Some(session) = payload.get("session_id")
        && session != &state.session_id
    {
        return Some(error("server session changed"));
    }
    let binary = payload["binary"] == true;
    let low_priority = payload.get("priority").and_then(|p| p.as_str()) == Some("low");
    let Ok(request) = serde_json::from_value::<ProtocolRequest>(payload) else {
        return Some(error("invalid request"));
    };

    match request {
        ProtocolRequest::MiningPage { active } => {
            let mut pages = state.miners.lock().unwrap();
            pages.retain(|id, tx| *id != client_id && !tx.is_closed());
            if active && let Some(tx) = &jobs.mining_tx {
                pages.insert(client_id, tx.clone());
            }
            None
        }
        ProtocolRequest::MiningResult { token, message } => {
            if jobs.pending_mine.as_ref().is_some_and(|m| m.token == token)
                && let Some(mine) = jobs.pending_mine.take()
            {
                let _ = mine.reply.send(message);
            }
            None
        }
        ProtocolRequest::Update { version } => start_update(client_id, local, version, state),
        ProtocolRequest::Clear => {
            state.recent.lock().await.clear();
            let newest = state.subtitles.read().await.keys().next_back().copied();
            state
                .cleared_through
                .fetch_max(newest.unwrap_or(0), Ordering::SeqCst);
            info!("[client:{}] Cleared subtitle dedup set", client_id);
            None
        }
        ProtocolRequest::History { after_id } => {
            let after = after_id
                .unwrap_or(0)
                .max(state.cleared_through.load(Ordering::SeqCst));
            let history = state.subtitles.read().await;
            let (rows, truncated) = rows_after(&history, after);
            drop(history);
            if let Some(newest) = rows.last() {
                *last_sent = (*last_sent).max(newest.id);
            }
            debug!(
                "[client:{}] Replaying {} subtitles after #{}",
                client_id,
                rows.len(),
                after
            );
            let rows: Vec<_> = rows.iter().map(subtitle_message).collect();
            Some(
                serde_json::json!({"type":"history","rows":rows,"truncated":truncated}).to_string(),
            )
        }
        ProtocolRequest::FocusAnki => {
            let raised = tokio::task::spawn_blocking(crate::anki_window::bring_anki_to_front)
                .await
                .unwrap_or(false);
            debug!(
                "[client:{}] Focus Anki: {}",
                client_id,
                if raised { "raised" } else { "no window" }
            );
            None
        }
        ProtocolRequest::TogglePause => {
            let cmd = serde_json::json!({ "command": ["cycle", "pause"] });
            debug!("[client:{}] Toggle pause", client_id);
            match state.mpv_commands.push(format!("{}\n", cmd)) {
                Ok(()) => None,
                Err(_) => Some(command_error("toggle_pause")),
            }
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
            // Replaces older seeks mpv hasn't been sent yet, so a drag can't flood the queue
            // and the final exact seek is never dropped.
            match state.mpv_commands.push_seek(format!("{}\n", cmd)) {
                Ok(()) => None,
                Err(_) => Some(command_error("seek")),
            }
        }
        ProtocolRequest::Cancel { cancel_id } => {
            if let Some(job) = jobs.by_request.remove(&cancel_id) {
                job.abort();
                debug!("[client:{}] Cancelled request {}", client_id, cancel_id);
            }
            None
        }
        media => {
            let Ok(queue_slot) = state.media_queue.clone().try_acquire_owned() else {
                return Some(error("media queue full, try again"));
            };
            if jobs.set.len() >= 16 {
                return Some(error("too many pending requests"));
            }
            let id = request_id.as_u64();
            let binary_id = id.filter(|_| binary);
            let state = state.clone();
            let job = jobs.set.spawn(async move {
                let _queue_slot = queue_slot;
                let result = media_reply(media, &state, low_priority, binary_id).await;
                encode_reply(result, request_id, binary_id.is_some()).await
            });
            if let Some(id) = id {
                jobs.by_request.retain(|_, job| !job.is_finished());
                jobs.by_request.insert(id, job);
            }
            None
        }
    }
}

type MediaResult = Result<(serde_json::Value, Vec<u8>), &'static str>;

async fn encode_reply(result: MediaResult, request_id: serde_json::Value, binary: bool) -> Message {
    let mut reply = match result {
        Ok((_, bytes)) if binary => return Message::Binary(bytes.into()),
        Ok((mut reply, bytes)) => {
            // A page from before binary transport can still use an updated server.
            match tokio::task::spawn_blocking(move || {
                base64::engine::general_purpose::STANDARD.encode(bytes)
            })
            .await
            {
                Ok(encoded) => reply["data"] = encoded.into(),
                Err(_) => reply["error"] = "could not encode media".into(),
            }
            reply
        }
        Err(reason) => serde_json::json!({"type":"media_error","error":reason}),
    };
    reply["request_id"] = request_id;
    Message::Text(reply.to_string().into())
}

async fn current_frame(state: &SharedState, frame: &Frame) -> bool {
    let history = state.subtitles.read().await;
    history.contains_key(&frame.id) && frame.contains(state.playback.borrow().time)
}

async fn media_reply(
    request: ProtocolRequest,
    state: &SharedState,
    low_priority: bool,
    binary_id: Option<u64>,
) -> MediaResult {
    let (reply, job) = {
        let history = state.subtitles.read().await;
        prepare_media(request, &history)?
    };
    let _prefetch = if low_priority {
        match timeout(Duration::from_secs(60), state.prefetch_slots.acquire()).await {
            Ok(Ok(permit)) => Some(permit),
            _ => return Err("prefetch queue timed out"),
        }
    } else {
        None
    };
    let _slot = timeout(Duration::from_secs(30), state.media_slots.acquire())
        .await
        .map_err(|_| "media queue timed out")?
        .map_err(|_| "media queue closed")?;
    if let Some(frame) = &job.frame
        && current_frame(state, frame).await
        && let Some(bytes) = state
            .captures
            .capture(&state.mpv_commands, frame.mode, binary_id)
            .await
        && current_frame(state, frame).await
    {
        debug!("Captured current frame from mpv");
        return Ok((reply, bytes));
    }
    Ok((reply, job.execute(binary_id).await?))
}

fn prepare_media(
    request: ProtocolRequest,
    history: &BTreeMap<u64, Subtitle>,
) -> Result<(serde_json::Value, FfmpegRequest), &'static str> {
    let invalid = "subtitle unavailable or invalid range";
    let span = |id, end_id| {
        let mut start = history.get(&id).ok_or(invalid)?.clone();
        let end = history.get(&end_id).ok_or(invalid)?;
        if start.media_path != end.media_path || end.sub_end <= start.sub_start {
            return Err(invalid);
        }
        start.sub_end = end.sub_end;
        Ok(start)
    };
    Ok(match request {
        ProtocolRequest::Thumbnail {
            id,
            end_id,
            image_config,
        } => {
            let sub = span(id, end_id.unwrap_or(id))?;
            (
                serde_json::json!({"type":"thumbnail","id":id,"end_id":end_id}),
                FfmpegRequest::thumbnail(&sub, image_config)?,
            )
        }
        ProtocolRequest::Audio {
            id,
            offset_start,
            offset_end,
            audio_config,
        } => (
            serde_json::json!({"type":"audio","id":id}),
            FfmpegRequest::audio(
                history.get(&id).ok_or(invalid)?,
                offset_start,
                offset_end,
                audio_config,
            )?,
        ),
        ProtocolRequest::AudioRange {
            start_id,
            end_id,
            offset_start,
            offset_end,
            audio_config,
        } => {
            let sub = span(start_id, end_id)?;
            (
                serde_json::json!({"type":"audio_range","start_id":start_id,"end_id":end_id}),
                FfmpegRequest::audio(&sub, offset_start, offset_end, audio_config)?,
            )
        }
        _ => return Err(invalid),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mpv_event_preserves_property_types_and_command_replies() {
        for (id, data) in [
            (7, serde_json::json!(1.25)),
            (7, serde_json::Value::Null),
            (8, serde_json::json!(true)),
            (9, serde_json::json!(2)),
            (1, serde_json::json!("line\nwith \"quotes\"")),
            (10, serde_json::json!({"id":2,"lang":"ja"})),
        ] {
            let line =
                serde_json::json!({"event":"property-change","id":id,"data":data,"name":"unused"})
                    .to_string();
            let event: MpvEvent = serde_json::from_str(&line).unwrap();
            assert_eq!(event.id, Some(id));
            assert_eq!(event.event, Some("property-change"));
            assert_eq!(event.data.unwrap_or_default(), data);
        }
        let reply: MpvEvent =
            serde_json::from_str(r#"{"request_id":105,"error":"success"}"#).unwrap();
        assert_eq!(reply.request_id, Some(105));
        assert_eq!(reply.error, Some("success"));
        assert_eq!(reply.event, None);
    }

    #[test]
    #[ignore = "manual release-mode comparison"]
    fn measure_playhead_parsing() {
        use std::{hint::black_box, time::Instant};
        let line = r#"{"event":"property-change","id":7,"name":"time-pos","data":320.333333}"#;
        for _ in 0..3 {
            let start = Instant::now();
            for _ in 0..500_000 {
                let json: serde_json::Value = serde_json::from_str(black_box(line)).unwrap();
                black_box((
                    json.get("event").and_then(|s| s.as_str()),
                    json.get("id").and_then(|n| n.as_u64()),
                    json.get("data").and_then(|n| n.as_f64()),
                ));
            }
            let generic = start.elapsed();
            let start = Instant::now();
            for _ in 0..500_000 {
                let event: MpvEvent = serde_json::from_str(black_box(line)).unwrap();
                black_box((
                    event.event,
                    event.id,
                    event.data.as_ref().and_then(|n| n.as_f64()),
                ));
            }
            eprintln!(
                "500k time-pos messages: generic {generic:?}, typed {:?}",
                start.elapsed()
            );
        }
    }

    fn line(id: u64) -> Subtitle {
        Subtitle {
            id,
            text: format!("line {id}"),
            sub_start: id as f64,
            sub_end: id as f64 + 1.0,
            track: SubtitleTrack::Primary,
            media_path: "test.mkv".into(),
            aid: 1,
            style: String::new(),
            name: String::new(),
        }
    }

    #[test]
    fn range_thumbnail_requires_both_endpoints_and_echoes_them() {
        let request = || ProtocolRequest::Thumbnail {
            id: 1,
            end_id: Some(3),
            image_config: None,
        };
        let mut history = BTreeMap::from([(1, line(1))]);
        assert!(prepare_media(request(), &history).is_err());
        history.insert(3, line(3));
        let (reply, _) = prepare_media(request(), &history).unwrap();
        assert_eq!(
            reply,
            serde_json::json!({"type":"thumbnail","id":1,"end_id":3})
        );
    }

    #[tokio::test]
    async fn mine_routes_once_and_only_accepts_the_matching_result() {
        let commands = Arc::new(CommandQueue::new());
        let state = SharedState::new(
            commands.clone(),
            ServerInfo {
                page_path: PathBuf::new(),
                ffmpeg_version: None,
                install_dir: None,
            },
        );
        state.subtitles.write().await.insert(1, line(1));
        let dialogue = "Dialogue: 0,0:00:00.50,0:00:01.50,,,0,0,0,,line 1";
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let mut jobs = ClientJobs {
            mining_tx: Some(tx),
            ..Default::default()
        };
        let mut last = 0;
        let register = r#"{"request":"mining_page","active":true}"#;
        handle_request(register, 1, true, &state, &mut jobs, &mut last).await;
        let (other, other_rx) = tokio::sync::mpsc::channel(1);
        state.miners.lock().unwrap().insert(2, other);
        state.mine("test.mkv", dialogue, 0.5).await;
        assert!(commands.next().await.contains("only one"));
        assert!(rx.try_recv().is_err());
        drop(other_rx);
        state.mine("other.mkv", dialogue, 0.5).await;
        assert!(commands.next().await.contains("unavailable"));
        state.mine("test.mkv", dialogue, 0.5).await;
        let mine = rx.try_recv().unwrap();
        assert_eq!(mine.ids, vec![1]);
        let token = mine.token.clone();
        jobs.pending_mine = Some(mine);
        state.mine("test.mkv", dialogue, 0.5).await;
        assert!(commands.next().await.contains("already in progress"));
        for key in ["wrong", token.as_str()] {
            let reply =
                serde_json::json!({"request":"mining_result","message":"Saved","token":key});
            handle_request(&reply.to_string(), 1, true, &state, &mut jobs, &mut last).await;
            assert_eq!(jobs.pending_mine.is_some(), key == "wrong");
        }
        assert!(
            timeout(Duration::from_secs(1), commands.next())
                .await
                .unwrap()
                .contains("Saved")
        );
    }

    #[tokio::test]
    async fn native_frame_in_selected_range_returns_binary_with_request_id() {
        let commands = Arc::new(CommandQueue::new());
        let state = SharedState::new(
            commands.clone(),
            ServerInfo {
                page_path: PathBuf::new(),
                ffmpeg_version: None,
                install_dir: None,
            },
        );
        let history = BTreeMap::from([(1, line(1)), (3, line(3))]);
        let request = |config: &str| {
            serde_json::from_value::<ProtocolRequest>(serde_json::json!({
                "request":"thumbnail","id":1,"end_id":3,
                "image_config":serde_json::from_str::<serde_json::Value>(config).unwrap(),
            }))
            .unwrap()
        };
        for config in [
            r#"{}"#,
            r#"{"mpv":"video","is_animated":true}"#,
            r#"{"mpv":"video","format":"webp"}"#,
            r#"{"mpv":"video","advanced_args":"-q:v 3"}"#,
        ] {
            assert!(
                prepare_media(request(config), &history)
                    .unwrap()
                    .1
                    .frame
                    .is_none()
            );
        }
        *state.subtitles.write().await = history;
        state.playback.send_modify(|p| p.time = Some(3.5));
        let mut jobs = ClientJobs::default();
        let msg = r#"{"request":"thumbnail","id":1,"end_id":3,"request_id":513,"binary":true,"image_config":{"mpv":"subtitles"}}"#;
        assert!(
            handle_request(msg, 1, true, &state, &mut jobs, &mut 0)
                .await
                .is_none()
        );
        let line = timeout(Duration::from_secs(2), commands.next())
            .await
            .unwrap();
        let ipc: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(ipc["command"][0], "screenshot-to-file");
        assert_eq!(ipc["command"][2], "subtitles");
        let path = ipc["command"][1].as_str().unwrap();
        std::fs::write(path, [255, 216, 0, 255, 217]).unwrap();
        state
            .captures
            .complete(ipc["request_id"].as_u64().unwrap(), true)
            .await;
        let Message::Binary(bytes) = jobs.set.join_next().await.unwrap().unwrap() else {
            panic!("expected binary")
        };
        assert_eq!(&bytes[..8], &513u64.to_be_bytes());
        assert_eq!(&bytes[8..], &[255, 216, 0, 255, 217]);
        assert!(!std::path::Path::new(path).exists());
    }

    #[tokio::test]
    async fn media_errors_stay_json_and_legacy_clients_get_base64() {
        let id = serde_json::json!(42);
        let failure = encode_reply(Err("failed"), id.clone(), true).await;
        let success = encode_reply(
            Ok((serde_json::json!({"type":"audio"}), vec![0, 1, 2])),
            id.clone(),
            false,
        )
        .await;
        for (result, key, expected) in [(failure, "error", "failed"), (success, "data", "AAEC")] {
            let reply: serde_json::Value = serde_json::from_str(result.to_text().unwrap()).unwrap();
            assert_eq!(reply["request_id"], id);
            assert_eq!(reply[key], expected);
        }
    }

    #[tokio::test]
    async fn blocked_media_allows_controls_replay_and_disconnect() {
        timeout(Duration::from_secs(5), async {
            let commands = Arc::new(CommandQueue::new());
            let state = SharedState::new(
                commands.clone(),
                ServerInfo {
                    page_path: PathBuf::new(),
                    ffmpeg_version: None,
                    install_dir: None,
                },
            );
            let _hold = state.media_slots.acquire_many(2).await.unwrap();
            state.subtitles.write().await.insert(1, line(1));
            let (events, rx) = broadcast::channel(2);
            let (playback, playback_rx) = watch::channel(Playback::default());
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let client = TcpStream::connect(listener.local_addr().unwrap())
                .await
                .unwrap();
            let (stream, _) = listener.accept().await.unwrap();
            let task = tokio::spawn(handle_client(
                stream,
                1,
                true,
                state.clone(),
                rx,
                playback_rx,
                1,
            ));
            let (mut ws, _) = tokio_tungstenite::client_async("ws://localhost/", client)
                .await
                .unwrap();
            let info: serde_json::Value =
                serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(info["session_id"], state.session_id);
            for _ in 0..2 {
                ws.next().await.unwrap().unwrap();
            }
            ws.send(Message::Text(
                r#"{"request":"audio","id":1,"request_id":6,"session_id":"previous"}"#.into(),
            ))
            .await
            .unwrap();
            let stale: serde_json::Value =
                serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(stale["request_id"], 6);
            assert_eq!(stale["error"], "server session changed");
            for request in [
                r#"{"request":"audio","id":1,"request_id":7}"#,
                r#"{"request":"toggle_pause"}"#,
                r#"{"request":"thumbnail","id":99,"request_id":8}"#,
            ] {
                ws.send(Message::Text(request.into())).await.unwrap();
            }
            assert!(commands.next().await.contains("pause"));
            let error: serde_json::Value =
                serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(error["request_id"], 8);
            assert!(error["error"].is_string());
            // A cancelled prefetch sends nothing and leaves the connection working (the
            // rest of this test still talks to it).
            for request in [
                r#"{"request":"audio","id":1,"request_id":9,"priority":"low"}"#,
                r#"{"request":"cancel","cancel_id":9}"#,
            ] {
                ws.send(Message::Text(request.into())).await.unwrap();
            }

            // No yield during the burst, so the two-entry broadcast buffer must overflow.
            let mut history = state.subtitles.write().await;
            for id in 2..=6 {
                history.insert(id, line(id));
                assert!(events.send(SubtitleEvent::New(line(id))).is_ok());
            }
            drop(history);
            playback.send_modify(|p| p.time = Some(6.0));
            let mut ids = Vec::new();
            let mut lagged = false;
            let mut moved = false;
            while ids.last() != Some(&6) || !moved {
                let msg = ws.next().await.unwrap().unwrap();
                let data: serde_json::Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
                match data["type"].as_str().unwrap() {
                    "lagged" => lagged = true,
                    "subtitle" => ids.push(data["id"].as_u64().unwrap()),
                    "playback" => moved = data["time"] == 6.0,
                    "tracks" => (),
                    other => panic!("unexpected {other}"),
                }
            }
            assert!(lagged);
            assert_eq!(ids, vec![2, 3, 4, 5, 6]);
            drop(ws);
            let _ = task.await.unwrap();
            let _all = state.media_queue.acquire_many(16).await.unwrap();
        })
        .await
        .expect("client loop stalled");
    }

    #[tokio::test]
    async fn stalled_mpv_keeps_the_final_seek_and_reports_a_full_queue() {
        let commands = Arc::new(CommandQueue::new());
        let state = SharedState::new(
            commands.clone(),
            ServerInfo {
                page_path: PathBuf::new(),
                ffmpeg_version: None,
                install_dir: None,
            },
        );
        let mut jobs = ClientJobs::default();
        // Nothing reads the queue, as if mpv stopped taking commands mid-drag.
        for i in 0..100 {
            let drag = format!(r#"{{"request":"seek","time":{i},"exact":false}}"#);
            assert!(
                handle_request(&drag, 1, true, &state, &mut jobs, &mut 0)
                    .await
                    .is_none()
            );
        }
        let exact = r#"{"request":"seek","time":42.5,"exact":true}"#;
        assert!(
            handle_request(exact, 1, true, &state, &mut jobs, &mut 0)
                .await
                .is_none()
        );
        let pause = r#"{"request":"toggle_pause"}"#;
        for _ in 0..15 {
            assert!(
                handle_request(pause, 1, true, &state, &mut jobs, &mut 0)
                    .await
                    .is_none()
            );
        }
        let refused = handle_request(pause, 1, true, &state, &mut jobs, &mut 0)
            .await
            .unwrap();
        let refused: serde_json::Value = serde_json::from_str(&refused).unwrap();
        assert_eq!(refused["type"], "command_error");
        assert_eq!(refused["request"], "toggle_pause");

        let sent = commands.drain();
        assert_eq!(sent.len(), 16);
        assert!(sent[0].contains("42.5") && sent[0].contains("absolute+exact"));
        assert!(sent[1..].iter().all(|c| c.contains("pause")));
    }

    #[tokio::test]
    async fn history_replays_missed_lines_but_not_cleared_ones() {
        let state = SharedState::new(
            Arc::new(CommandQueue::new()),
            ServerInfo {
                page_path: PathBuf::new(),
                ffmpeg_version: None,
                install_dir: None,
            },
        );
        let mut jobs = ClientJobs::default();
        state
            .subtitles
            .write()
            .await
            .extend((1..=3).map(|id| (id, line(id))));
        let replay = |after: u64, last_sent: u64| {
            let state = state.clone();
            async move {
                let mut jobs = ClientJobs::default();
                let mut last_sent = last_sent;
                let request = format!(r#"{{"request":"history","after_id":{after}}}"#);
                let reply = handle_request(&request, 1, true, &state, &mut jobs, &mut last_sent)
                    .await
                    .unwrap();
                let reply: serde_json::Value = serde_json::from_str(&reply).unwrap();
                assert_eq!(reply["type"], "history");
                let ids: Vec<u64> = reply["rows"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|r| r["id"].as_u64().unwrap())
                    .collect();
                (ids, last_sent)
            }
        };

        // A reloaded page gets everything; one that reconnects only what it missed. Either
        // way, lines already queued live (up to last_sent) aren't sent twice.
        assert_eq!(replay(0, 3).await, (vec![1, 2, 3], 3));
        assert_eq!(replay(2, 2).await, (vec![3], 3));

        // After Clear, a reload doesn't bring the cleared lines back, only newer ones.
        handle_request(r#"{"request":"clear"}"#, 1, true, &state, &mut jobs, &mut 0).await;
        assert_eq!(replay(0, 3).await, (vec![], 3));
        state.subtitles.write().await.insert(4, line(4));
        assert_eq!(replay(0, 3).await, (vec![4], 4));
    }

    #[tokio::test]
    async fn prefetches_run_one_at_a_time_and_can_be_cancelled() {
        let state = SharedState::new(
            Arc::new(CommandQueue::new()),
            ServerInfo {
                page_path: PathBuf::new(),
                ffmpeg_version: None,
                install_dir: None,
            },
        );
        state.subtitles.write().await.insert(1, line(1));
        // Keep every job waiting, as if ffmpeg were busy.
        let _busy = state.media_slots.acquire_many(2).await.unwrap();
        let mut jobs = ClientJobs::default();
        for id in [1, 2] {
            let prefetch =
                format!(r#"{{"request":"audio","id":1,"request_id":{id},"priority":"low"}}"#);
            assert!(
                handle_request(&prefetch, 1, true, &state, &mut jobs, &mut 0)
                    .await
                    .is_none()
            );
        }
        let explicit = r#"{"request":"audio","id":1,"request_id":3}"#;
        assert!(
            handle_request(explicit, 1, true, &state, &mut jobs, &mut 0)
                .await
                .is_none()
        );
        tokio::task::yield_now().await;
        // One prefetch holds the prefetch slot; the other waits for it.
        assert_eq!(state.prefetch_slots.available_permits(), 0);

        for id in [1, 2] {
            let cancel = format!(r#"{{"request":"cancel","cancel_id":{id}}}"#);
            assert!(
                handle_request(&cancel, 1, true, &state, &mut jobs, &mut 0)
                    .await
                    .is_none()
            );
        }
        for _ in 0..2 {
            let cancelled = jobs.set.join_next().await.unwrap().unwrap_err();
            assert!(cancelled.is_cancelled());
        }
        assert_eq!(state.prefetch_slots.available_permits(), 1);
        // The explicit request is untouched.
        assert_eq!(jobs.set.len(), 1);
    }

    #[test]
    fn rows_after_keeps_the_newest_page_window() {
        let history: BTreeMap<_, _> = (1..=250).map(|id| (id, line(id))).collect();
        let (rows, truncated) = rows_after(&history, 0);
        assert!(truncated);
        assert_eq!(rows.len(), PAGE_WINDOW);
        assert_eq!((rows[0].id, rows[PAGE_WINDOW - 1].id), (51, 250));
        let (rows, truncated) = rows_after(&history, 240);
        assert!(!truncated);
        assert_eq!(rows.len(), 10);
    }

    #[test]
    fn ready_message_is_a_script_message_with_token_and_port() {
        let msg: serde_json::Value =
            serde_json::from_str(ready_message("abc-1", 61778).trim_end()).unwrap();
        assert_eq!(
            msg,
            serde_json::json!({"command":["script-message","subtitleminer-ready","abc-1","61778"]})
        );
    }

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
        (
            SubtitleTrack::Primary,
            Some(1),
            0,
            100,
            "Default".to_string(),
            String::new(),
            text.to_string(),
        )
    }

    #[test]
    fn local_browser_origins_only() {
        for (origin, allowed) in [
            ("http://127.0.0.1:61777", true),
            ("http://localhost:5173", true),
            ("null", false),
            ("http://example.org", false),
        ] {
            let req = Request::builder()
                .header("host", "127.0.0.1:61778")
                .header("origin", origin)
                .body(())
                .unwrap();
            assert_eq!(check_origin(&req, Response::new(())).is_ok(), allowed);
        }
    }

    #[test]
    fn recent_subtitles_dedups_repeats() {
        let mut recent = RecentSubtitles::new(4);
        assert!(recent.insert(key("a"))); // first sighting -> emit
        assert!(!recent.insert(key("a"))); // re-report -> drop
        assert!(recent.insert(key("b")));
        let mut repeated = key("a");
        repeated.2 = 50;
        assert!(recent.insert(repeated.clone()));
        repeated.1 = Some(2);
        assert!(recent.insert(repeated));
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
