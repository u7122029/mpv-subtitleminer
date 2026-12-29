// The player's state as observed over mpv's IPC: the playing file, selected tracks,
// playback position, and the subtitle lines it shows.

use log::{debug, info, warn};
use serde::Deserialize;
use std::collections::VecDeque;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
use tokio::sync::{RwLock, broadcast, watch};
use tokio::time::{Duration, timeout};

use super::SharedState;
use super::ass::parse_ass_dialogue;
use super::history::{Subtitle, SubtitleTrack};
use super::transcript::IMAGE_CODECS;
use crate::mpv_commands::CommandQueue;
use crate::mpv_stream::MpvStream;

/// mpv's playback position, kept separate from `SubtitleEvent`: it changes every
/// frame, so it goes through a `watch` channel (latest value only) and is sent to
/// clients at most every `PLAYBACK_SEND_INTERVAL`, letting the page interpolate.
#[derive(Clone, Copy, PartialEq, Debug)]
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

pub(super) const PLAYBACK_SEND_INTERVAL: Duration = Duration::from_millis(100);

/// Changes broadcast to every connected page, in the order mpv reported them.
#[derive(Clone)]
pub(super) enum SubtitleEvent {
    New(Subtitle),
    MediaChanged(String),
    /// The selected primary/secondary subtitle tracks (see `track_summary`).
    Tracks(Tracks),
}

/// Summaries of the subtitle tracks, for the page's track menus.
#[derive(Clone, Default)]
pub(super) struct Tracks {
    /// Every subtitle track of the playing file, whether selected or not.
    pub(super) available: Vec<serde_json::Value>,
    pub(super) primary: serde_json::Value,
    pub(super) secondary: serde_json::Value,
}

/// The parts of an mpv `current-tracks/sub` entry the page shows; null when no track is
/// selected (mpv then sends the property change without `data`).
pub(super) fn track_summary(track: Option<&serde_json::Value>) -> serde_json::Value {
    let Some(t) = track.filter(|t| t.is_object()) else {
        return serde_json::Value::Null;
    };
    serde_json::json!({
        "id": t.get("id"),
        "title": t.get("title"),
        "lang": t.get("lang"),
        "codec": t.get("codec"),
        "forced": t.get("forced").and_then(|f| f.as_bool()).unwrap_or(false),
        // Pictures of text, so there are no lines to read.
        "image": t
            .get("codec")
            .and_then(|c| c.as_str())
            .is_some_and(|c| IMAGE_CODECS.contains(&c)),
        "external": t.get("external").and_then(|e| e.as_bool()).unwrap_or(false),
        "file": t.get("external-filename"),
    })
}

/// The subtitle tracks in an mpv `track-list`.
fn available_tracks(list: Option<&serde_json::Value>) -> Vec<serde_json::Value> {
    list.and_then(|l| l.as_array())
        .into_iter()
        .flatten()
        .filter(|t| t.get("type").is_some_and(|kind| kind == "sub"))
        .map(|t| track_summary(Some(t)))
        .collect()
}

/// Request ids for asking which track an on-screen line came from. Screenshots count up
/// from 100 (see `mpv_capture`).
const PRIMARY_TRACK_REQUEST: u64 = 20;
const SECONDARY_TRACK_REQUEST: u64 = 21;

/// Where a selected subtitle track is stored, for reading all of it (see `transcript`).
#[derive(Clone, PartialEq, Debug)]
pub(super) struct TrackSource {
    pub(super) codec: String,
    /// The stream's index in its file, as ffmpeg numbers them.
    pub(super) ff_index: Option<i64>,
    /// The track's own file; None when it's inside the video.
    pub(super) file: Option<String>,
}

impl TrackSource {
    fn new(track: Option<&serde_json::Value>) -> Option<Self> {
        let track = track.filter(|t| t.is_object())?;
        let text = |key: &str| track.get(key).and_then(|v| v.as_str()).map(String::from);
        Some(Self {
            codec: text("codec").unwrap_or_default(),
            ff_index: track.get("ff-index").and_then(|v| v.as_i64()),
            file: text("external-filename"),
        })
    }
}

/// The selected subtitle tracks with the timing and audio track that go with them.
#[derive(Clone, PartialEq, Debug)]
pub(super) struct Sources {
    pub(super) primary: Option<TrackSource>,
    pub(super) secondary: Option<TrackSource>,
    pub(super) sub_delay: f64,
    pub(super) secondary_sub_delay: f64,
    pub(super) aid: i64,
}

impl Default for Sources {
    fn default() -> Self {
        Self {
            primary: None,
            secondary: None,
            sub_delay: 0.0,
            secondary_sub_delay: 0.0,
            // Until mpv reports the selected audio track.
            aid: 1,
        }
    }
}

/// What the server knows about the player besides its subtitle history.
pub(super) struct PlayerState {
    pub(super) media_path: RwLock<Option<String>>,
    pub(super) tracks: RwLock<Tracks>,
    pub(super) sources: RwLock<Sources>,
    pub(super) playback: watch::Sender<Playback>,
}

impl PlayerState {
    pub(super) fn new() -> Self {
        Self {
            media_path: RwLock::new(None),
            tracks: RwLock::new(Tracks::default()),
            sources: RwLock::new(Sources::default()),
            playback: watch::channel(Playback::default()).0,
        }
    }

    /// The selected track of a slot, as last reported by mpv.
    async fn track_id(&self, track: SubtitleTrack) -> Option<i64> {
        let tracks = self.tracks.read().await;
        let selected = match track {
            SubtitleTrack::Primary => &tracks.primary,
            SubtitleTrack::Secondary => &tracks.secondary,
        };
        selected.get("id").and_then(|id| id.as_i64())
    }
}

// mpv reports time-pos on every frame. Borrow the envelope strings and skip
// unrelated fields. Only data varies in shape across observed properties.
#[derive(Deserialize)]
pub(super) struct MpvEvent<'a> {
    event: Option<&'a str>,
    id: Option<u64>,
    request_id: Option<u64>,
    error: Option<&'a str>,
    data: Option<serde_json::Value>,
    args: Option<Vec<String>>,
}

/// The script-message the mpv script waits for before it treats the server as started.
pub(super) fn ready_message(token: &str, port: u16) -> String {
    let cmd = serde_json::json!({
        "command": ["script-message", "subtitleminer-ready", token, port.to_string()]
    });
    format!("{}\n", cmd)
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

pub(super) async fn get_mpv_pid(mpv: &mut MpvStream) -> std::io::Result<u32> {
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

pub(super) async fn handle_mpv(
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
          {\"command\":[\"observe_property\",11,\"current-tracks/sub2\"]}\n\
          {\"command\":[\"observe_property\",12,\"track-list\"]}\n",
    )
    .await?;
    info!("Connected to mpv, observing subtitle changes");

    // Keep IPC writes independent of the property stream and capture acknowledgements.
    let (mut reader, mut writer) = mpv.into_split();
    let queue = commands.clone();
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
    // On-screen text waiting for mpv to say which track it's from, oldest first.
    let mut unplaced_primary: VecDeque<String> = VecDeque::new();
    let mut unplaced_secondary: VecDeque<String> = VecDeque::new();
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
        // Text to add to the history, with the slot and track it came from.
        let mut placed: Option<(SubtitleTrack, Option<i64>, String)> = None;
        if event.event.is_none()
            && let Some(id @ (PRIMARY_TRACK_REQUEST | SECONDARY_TRACK_REQUEST)) = event.request_id
        {
            let (track, unplaced) = if id == PRIMARY_TRACK_REQUEST {
                (SubtitleTrack::Primary, &mut unplaced_primary)
            } else {
                (SubtitleTrack::Secondary, &mut unplaced_secondary)
            };
            // Nothing is waiting if the file changed in the meantime.
            let Some(text) = unplaced.pop_front().filter(|text| !text.is_empty()) else {
                continue;
            };
            let track_id = match event.data.as_ref().and_then(|d| d.as_i64()) {
                Some(id) => Some(id),
                None => state.player.track_id(track).await,
            };
            placed = Some((track, track_id, text));
        } else if event.event != Some("property-change") {
            if let Some(id) = event.request_id
                && id >= 100
            {
                state
                    .media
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
            state.player.playback.send_if_modified(|p| {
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
                    // Text still waiting is from the previous file. Its replies are to come, so
                    // blank it rather than drop it. On connecting there was no previous file:
                    // mpv just reports the text on screen before the path.
                    if current_path.is_some() {
                        for text in unplaced_primary.iter_mut().chain(&mut unplaced_secondary) {
                            text.clear();
                        }
                    }
                    current_path = Some(path.clone());
                    state.history.reset_for_media().await;
                    *state.player.media_path.write().await = Some(path.clone());
                    let _ = tx.send(SubtitleEvent::MediaChanged(path));
                }
            }
            continue;
        }

        // Selected primary (10) / secondary (11) subtitle track changed
        if observer_id == Some(10) || observer_id == Some(11) {
            {
                let mut sources = state.player.sources.write().await;
                let source = TrackSource::new(data);
                if observer_id == Some(10) {
                    sources.primary = source;
                } else {
                    sources.secondary = source;
                }
            }
            let summary = track_summary(data);
            let tracks = {
                let mut tracks = state.player.tracks.write().await;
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

        // The file's tracks changed (observer id 12); also sent when a selection changes.
        if observer_id == Some(12) {
            let available = available_tracks(data);
            let tracks = {
                let mut tracks = state.player.tracks.write().await;
                if tracks.available == available {
                    continue;
                }
                tracks.available = available;
                tracks.clone()
            };
            let _ = tx.send(SubtitleEvent::Tracks(tracks));
            continue;
        }

        // Audio track changed (observer id 4)
        if observer_id == Some(4) {
            if let Some(aid) = data.and_then(|d| d.as_i64()) {
                current_aid = aid;
                state.player.sources.write().await.aid = aid;
            }
            continue;
        }

        // Subtitle delay changed: primary (id 5) or secondary (id 6).
        if observer_id == Some(5) || observer_id == Some(6) {
            if let Some(delay) = data.and_then(|d| d.as_f64()) {
                if observer_id == Some(5) {
                    current_sub_delay = delay;
                    state.player.sources.write().await.sub_delay = delay;
                } else {
                    current_secondary_sub_delay = delay;
                    state.player.sources.write().await.secondary_sub_delay = delay;
                }
            }
            continue;
        }

        // Subtitle changed: primary (observer id 1) or secondary (observer id 2).
        // The payload is the `sub-text/ass-full` value: zero or more `Dialogue:`
        // lines (joined by newlines) describing every event currently on screen.
        //
        // After a switch while paused, the new track's text arrives before the report that
        // the track changed. So ask mpv which track it is and add the lines on its reply.
        if placed.is_none() {
            let (track, unplaced, property, request_id) = match observer_id {
                Some(1) => (
                    SubtitleTrack::Primary,
                    &mut unplaced_primary,
                    "current-tracks/sub/id",
                    PRIMARY_TRACK_REQUEST,
                ),
                Some(2) => (
                    SubtitleTrack::Secondary,
                    &mut unplaced_secondary,
                    "current-tracks/sub2/id",
                    SECONDARY_TRACK_REQUEST,
                ),
                _ => continue,
            };
            let Some(text) = data.and_then(|d| d.as_str()).filter(|t| !t.is_empty()) else {
                continue;
            };
            let ask = serde_json::json!({
                "command": ["get_property", property], "request_id": request_id,
            });
            if queue.push(format!("{ask}\n")).is_ok() {
                unplaced.push_back(text.to_string());
                continue;
            }
            // mpv isn't taking commands; the last reported track is almost always right.
            placed = Some((track, state.player.track_id(track).await, text.to_string()));
        }
        let Some((track, track_id, ass_full)) = placed else {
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
            if !state.history.is_new(key).await {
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
                track_id,
                style: style.to_string(),
                name: name.to_string(),
            };
            debug!("[{}:{}] Broadcasting", track.as_str(), subtitle_id);
            info!("[{}:{}] {}", track.as_str(), subtitle_id, sub.text);
            state.history.record(sub, &tx).await;
        }
    }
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
    fn track_summaries_keep_what_the_page_shows() {
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../../protocol/messages.json")).unwrap();
        let mpv = serde_json::json!({
            "id": 3, "title": "Full", "lang": "ja", "codec": "ass", "external": true,
            "external-filename": "C:/Videos/film.ja.ass", "default": false,
        });
        let signs = serde_json::json!({
            "id": 4, "type": "sub", "title": "Signs", "lang": "en",
            "codec": "hdmv_pgs_subtitle", "forced": true, "external": false,
        });
        let mut listed = mpv.clone();
        listed["type"] = "sub".into();
        let list = serde_json::json!([{"id": 1, "type": "video"}, listed, signs]);
        let tracks = Tracks {
            available: available_tracks(Some(&list)),
            primary: track_summary(Some(&mpv)),
            secondary: track_summary(None),
        };
        assert_eq!(
            super::super::protocol::tracks(&tracks),
            fixtures["server"]["tracks"]
        );
    }
}
