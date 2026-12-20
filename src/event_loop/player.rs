// The player's state as observed over mpv's IPC: the playing file, selected tracks,
// playback position, and the subtitle lines it shows.

use log::{debug, info, warn};
use serde::Deserialize;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
use tokio::sync::{RwLock, broadcast, watch};
use tokio::time::{Duration, timeout};

use super::SharedState;
use super::ass::parse_ass_dialogue;
use super::history::{Subtitle, SubtitleTrack};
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

/// Summaries of the selected subtitle tracks, for the page's "now playing" line.
#[derive(Clone, Default)]
pub(super) struct Tracks {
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
        "external": t.get("external").and_then(|e| e.as_bool()).unwrap_or(false),
        "file": t.get("external-filename"),
    })
}

/// What the server knows about the player besides its subtitle history.
pub(super) struct PlayerState {
    pub(super) media_path: RwLock<Option<String>>,
    pub(super) tracks: RwLock<Tracks>,
    pub(super) playback: watch::Sender<Playback>,
}

impl PlayerState {
    pub(super) fn new() -> Self {
        Self {
            media_path: RwLock::new(None),
            tracks: RwLock::new(Tracks::default()),
            playback: watch::channel(Playback::default()).0,
        }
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
            let tracks = state.player.tracks.read().await;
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
        let tracks = Tracks {
            primary: track_summary(Some(&mpv)),
            secondary: track_summary(None),
        };
        assert_eq!(
            super::super::protocol::tracks(&tracks),
            fixtures["server"]["tracks"]
        );
    }
}
