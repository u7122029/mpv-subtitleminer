// The WebSocket protocol between the page and this server: the requests a page sends and
// the JSON messages the server sends back. Media replies may instead be binary frames:
// the request id as 8 big-endian bytes, then the encoded file (see `media::read_media`).
// Examples of both live in `protocol/messages.json`, which the page's tests check too.

use serde::Deserialize;
use serde_json::{Value, json};

use super::history::{Subtitle, SubtitleTrack};
use super::player::{Playback, Tracks};
use super::scheduler::Priority;
use super::transcript::Transcript;

#[derive(Deserialize, Debug)]
#[serde(tag = "request", rename_all = "snake_case")]
pub(super) enum ProtocolRequest {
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
    /// Every line of the selected subtitle tracks, read from the file rather than as they
    /// play. The lines can then be used in media requests like any others.
    Transcript,
    /// Scrubbing the playhead on the timeline's ruler. `exact` is false while dragging
    /// (keyframe seeks keep up with the pointer) and true on release.
    Seek {
        time: f64,
        exact: Option<bool>,
    },
    /// The page's play/pause button and space-bar hotkey.
    TogglePause,
    /// Select a subtitle track, or none if `id` is null. Choosing the other slot's track
    /// swaps the two. The mpv script does it, and the change comes back as `tracks`.
    SetTrack {
        slot: SubtitleTrack,
        #[serde(deserialize_with = "Option::deserialize")]
        id: Option<i64>,
    },
    /// Abandon a media request (by its request_id), e.g. a prefetch for a selection that
    /// has since changed. No reply is sent for the cancelled request.
    Cancel {
        cancel_id: u64,
    },
    /// Raise a queued media request's priority (by its request_id), e.g. when a send needs
    /// a clip that was requested as a prefetch. Priorities never drop.
    Prioritize {
        prioritize_id: u64,
        priority: Priority,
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

impl ProtocolRequest {
    /// The `request` value this was parsed from.
    pub(super) fn name(&self) -> &'static str {
        match self {
            Self::MiningPage { .. } => "mining_page",
            Self::MiningResult { .. } => "mining_result",
            Self::Thumbnail { .. } => "thumbnail",
            Self::Audio { .. } => "audio",
            Self::AudioRange { .. } => "audio_range",
            Self::Clear => "clear",
            Self::History { .. } => "history",
            Self::Transcript => "transcript",
            Self::Seek { .. } => "seek",
            Self::TogglePause => "toggle_pause",
            Self::SetTrack { .. } => "set_track",
            Self::Cancel { .. } => "cancel",
            Self::Prioritize { .. } => "prioritize",
            Self::FocusAnki => "focus_anki",
            Self::Update { .. } => "update",
        }
    }
}

/// Fields every request may carry besides its own.
#[derive(Debug)]
pub(super) struct Envelope {
    /// Echoed in the reply, so the page can match media replies to requests.
    pub request_id: Value,
    /// The server session the page thinks it's talking to.
    pub session_id: Option<Value>,
    /// Media as a binary frame rather than base64 in JSON.
    pub binary: bool,
    /// `"priority"` for media: `"high"` for a card being sent, `"low"` for a prefetch, or
    /// absent for a preview. See `scheduler`.
    pub priority: Priority,
}

/// Splits a request into its envelope and body. `Err` holds the envelope of a request
/// that isn't valid JSON for any known request, or None if it isn't JSON at all.
pub(super) fn parse_request(text: &str) -> Result<(Envelope, ProtocolRequest), Option<Envelope>> {
    let payload: Value = serde_json::from_str(text).map_err(|_| None)?;
    let envelope = Envelope {
        request_id: payload["request_id"].clone(),
        session_id: payload.get("session_id").cloned(),
        binary: payload["binary"] == true,
        priority: Priority::deserialize(&payload["priority"]).unwrap_or_default(),
    };
    match serde_json::from_value::<ProtocolRequest>(payload) {
        Ok(request) => Ok((envelope, request)),
        Err(_) => Err(Some(envelope)),
    }
}

pub(super) fn server_info(
    session_id: &str,
    ffmpeg_version: Option<&str>,
    can_update: bool,
    restart_mpv: bool,
) -> Value {
    json!({
        "type": "server_info",
        "session_id": session_id,
        "version": env!("CARGO_PKG_VERSION"),
        "ffmpeg": { "found": ffmpeg_version.is_some(), "version": ffmpeg_version },
        "can_update": can_update,
        "restart_mpv": restart_mpv,
    })
}

pub(super) fn subtitle(sub: &Subtitle) -> Value {
    json!({
        "type": "subtitle", "id": sub.id, "subtitle": sub.text,
        "sub_start": sub.sub_start, "sub_end": sub.sub_end,
        "track": sub.track.as_str(), "track_id": sub.track_id, "style": sub.style, "name": sub.name,
    })
}

pub(super) fn history(rows: &[Subtitle], truncated: bool) -> Value {
    let rows: Vec<_> = rows.iter().map(subtitle).collect();
    json!({"type": "history", "rows": rows, "truncated": truncated})
}

pub(super) fn transcript(request_id: &Value, transcript: &Transcript) -> Value {
    let rows: Vec<_> = transcript.rows.iter().map(subtitle).collect();
    json!({
        "type": "transcript", "request_id": request_id,
        "rows": rows, "warning": transcript.warning,
    })
}

pub(super) fn media_changed(path: &str) -> Value {
    json!({"type": "media_changed", "path": path})
}

pub(super) fn tracks(tracks: &Tracks) -> Value {
    json!({
        "type": "tracks", "available": tracks.available,
        "primary": tracks.primary, "secondary": tracks.secondary,
    })
}

pub(super) fn playback(p: &Playback) -> Value {
    json!({"type": "playback", "time": p.time, "paused": p.paused, "speed": p.speed})
}

pub(super) fn lagged(count: u64, truncated: bool) -> Value {
    json!({"type": "lagged", "count": count, "truncated": truncated})
}

pub(super) fn mine(ids: &[u64], token: &str, started_ms: u64) -> Value {
    json!({"type": "mine", "ids": ids, "token": token, "started_ms": started_ms})
}

pub(super) fn media_error(request_id: &Value, reason: &str) -> Value {
    json!({"type": "media_error", "request_id": request_id, "error": reason})
}

/// Sent when a playback command couldn't be queued for mpv.
pub(super) fn command_error(request: &str) -> Value {
    json!({
        "type": "command_error",
        "request": request,
        "error": "mpv isn't accepting commands",
    })
}

pub(super) fn update_status(state: &str, version: &str, message: Option<&str>) -> Value {
    json!({"type": "update_status", "state": state, "version": version, "message": message})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::line;

    const FIXTURES: &str = include_str!("../../protocol/messages.json");

    fn fixtures() -> Value {
        serde_json::from_str(FIXTURES).unwrap()
    }

    #[test]
    fn requests_from_the_page_parse_as_documented() {
        for case in fixtures()["requests"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let text = case["message"].to_string();
            match (parse_request(&text), case["valid"].as_bool().unwrap()) {
                (Ok((envelope, request)), true) => {
                    assert_eq!(request.name(), case["message"]["request"], "{name}");
                    assert_eq!(envelope.request_id, case["message"]["request_id"], "{name}");
                    assert_eq!(envelope.binary, case["message"]["binary"] == true, "{name}");
                }
                (Err(Some(envelope)), false) => {
                    assert_eq!(envelope.request_id, case["message"]["request_id"], "{name}");
                }
                (result, valid) => panic!(
                    "{name}: expected valid={valid}, got {:?}",
                    result.map(|(_, r)| r).map_err(|e| e.is_some())
                ),
            }
        }
        assert!(parse_request("not json").unwrap_err().is_none());
    }

    #[test]
    fn server_messages_match_the_fixtures() {
        let fixtures = fixtures();
        let expect = |name: &str| fixtures["server"][name].clone();
        let mut sub = line(7);
        sub.text = "こんにちは".into();
        sub.style = "Default".into();
        sub.name = "Alice".into();
        sub.track_id = Some(3);
        assert_eq!(subtitle(&sub), expect("subtitle"));
        let read = Transcript {
            rows: vec![sub.clone()],
            warning: None,
        };
        assert_eq!(transcript(&json!(20), &read), expect("transcript"));
        assert_eq!(history(&[sub], true), expect("history"));
        assert_eq!(media_changed("C:/Videos/film.mkv"), expect("media_changed"));
        assert_eq!(lagged(3, false), expect("lagged"));
        assert_eq!(mine(&[7], "token-1", 1700000000000), expect("mine"));
        assert_eq!(
            media_error(&json!(12), "subtitle unavailable or invalid range"),
            expect("media_error")
        );
        assert_eq!(command_error("seek"), expect("command_error"));
        assert_eq!(
            playback(&Playback {
                time: Some(12.5),
                paused: false,
                speed: 1.0
            }),
            expect("playback")
        );
        assert_eq!(
            update_status("error", "1.2.3", Some("not a release version")),
            expect("update_status")
        );
        let mut info = server_info("session-1", Some("7.1"), true, false);
        assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));
        info["version"] = expect("server_info")["version"].clone();
        assert_eq!(info, expect("server_info"));
    }
}
