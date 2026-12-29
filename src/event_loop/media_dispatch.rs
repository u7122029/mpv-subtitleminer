// Media requests (thumbnails and audio clips): admission, scheduling, native mpv frame
// captures, ffmpeg encoding and the reply frame.

use base64::Engine;
use log::debug;
use std::collections::BTreeMap;
use std::sync::Arc;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::{Duration, timeout};
use tokio_tungstenite::tungstenite::Message;

use super::SharedState;
use super::history::Subtitle;
use super::protocol::ProtocolRequest;
use super::scheduler::{Priority, Scheduler, SharedPriority};
use super::transcript::TRANSCRIPT_BASE;
use crate::media::{Encoder, MediaPlan};
use crate::mpv_capture::{Captures, Frame};

/// Media requests a page may have queued or running at once.
pub(super) const CLIENT_PENDING_LIMIT: usize = 16;
/// Media requests queued or running across all pages.
const SERVER_PENDING_LIMIT: usize = 16;
/// ffmpeg runs (or mpv captures) at once.
const SLOTS: usize = 2;
/// Prefetches running at once; the rest of the slots stay free for work someone is
/// waiting on.
const PREFETCH_SLOTS: usize = 1;

pub(super) struct MediaDispatch {
    pub(super) scheduler: Scheduler,
    queue: Arc<Semaphore>,
    pub(super) captures: Captures,
    encoder: Encoder,
}

impl MediaDispatch {
    pub(super) fn new(encoder: Encoder) -> Self {
        Self {
            scheduler: Scheduler::new(SLOTS, PREFETCH_SLOTS),
            queue: Arc::new(Semaphore::new(SERVER_PENDING_LIMIT)),
            captures: Captures::default(),
            encoder,
        }
    }

    pub(super) fn encoder(&self) -> &Encoder {
        &self.encoder
    }

    /// A place in the server-wide queue, or None when it's full.
    pub(super) fn try_queue(&self) -> Option<OwnedSemaphorePermit> {
        self.queue.clone().try_acquire_owned().ok()
    }

    #[cfg(test)]
    pub(super) fn queue(&self) -> &Semaphore {
        &self.queue
    }
}

pub(super) type MediaResult = Result<(serde_json::Value, Vec<u8>), &'static str>;

/// The reply for a finished media request: a binary frame, base64 in JSON for pages
/// from before binary transport, or a JSON error.
pub(super) async fn encode_reply(
    result: MediaResult,
    request_id: serde_json::Value,
    binary: bool,
) -> Message {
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
    let history = state.history.read().await;
    history.contains_key(&frame.id) && frame.contains(state.player.playback.borrow().time)
}

/// Plans the request, waits for a slot at its (possibly raised) priority, then captures
/// the frame from mpv if it's on screen or runs ffmpeg.
pub(super) async fn media_reply(
    request: ProtocolRequest,
    state: &SharedState,
    priority: SharedPriority,
    binary_id: Option<u64>,
) -> MediaResult {
    let (reply, plan) = {
        if names_transcript(&request) {
            prepare_media(request, &*state.transcripts.rows().read().await)?
        } else {
            prepare_media(request, &*state.history.read().await)?
        }
    };
    let media = &state.media;
    // A prefetch may wait behind everything else; it isn't holding anyone up.
    let wait = if priority.get() == Priority::Low {
        Duration::from_secs(90)
    } else {
        Duration::from_secs(30)
    };
    let _slot = timeout(wait, media.scheduler.acquire(&priority))
        .await
        .map_err(|_| "media queue timed out")?;
    if let Some(frame) = plan.capture()
        && current_frame(state, frame).await
        && let Some(bytes) = media
            .captures
            .capture(&state.mpv_commands, frame.mode, binary_id)
            .await
        && current_frame(state, frame).await
    {
        debug!("Captured current frame from mpv");
        return Ok((reply, bytes));
    }
    Ok((reply, plan.execute(&media.encoder, binary_id).await?))
}

/// Whether a media request is for lines of a transcript rather than ones seen in playback.
fn names_transcript(request: &ProtocolRequest) -> bool {
    match request {
        ProtocolRequest::Thumbnail { id, .. } | ProtocolRequest::Audio { id, .. } => {
            *id >= TRANSCRIPT_BASE
        }
        ProtocolRequest::AudioRange { start_id, .. } => *start_id >= TRANSCRIPT_BASE,
        _ => false,
    }
}

/// Looks up the lines a media request names and plans the job, with the JSON reply fields
/// that identify it. Touches neither the disk nor the player.
pub(super) fn prepare_media(
    request: ProtocolRequest,
    history: &BTreeMap<u64, Subtitle>,
) -> Result<(serde_json::Value, MediaPlan), &'static str> {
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
                MediaPlan::thumbnail(&sub, image_config)?,
            )
        }
        ProtocolRequest::Audio {
            id,
            offset_start,
            offset_end,
            audio_config,
        } => (
            serde_json::json!({"type":"audio","id":id}),
            MediaPlan::audio(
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
                MediaPlan::audio(&sub, offset_start, offset_end, audio_config)?,
            )
        }
        _ => return Err(invalid),
    })
}

#[cfg(test)]
mod tests {
    use super::super::client::{ClientJobs, handle_request};
    use super::super::test_state;
    use super::*;
    use crate::mpv_commands::CommandQueue;
    use crate::testing::line;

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
    async fn native_frame_in_selected_range_returns_binary_with_request_id() {
        let commands = Arc::new(CommandQueue::new());
        let state = test_state(commands.clone());
        let history = BTreeMap::from([(1, line(1)), (3, line(3))]);
        for sub in history.into_values() {
            state.history.insert_for_test(sub).await;
        }
        state.player.playback.send_modify(|p| p.time = Some(3.5));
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
            .media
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

    /// The JSON replies of finished jobs, in the order they finished.
    async fn finished(jobs: &mut ClientJobs, count: usize) -> Vec<serde_json::Value> {
        let mut replies = Vec::new();
        while replies.len() < count {
            let reply = timeout(Duration::from_secs(2), jobs.set.join_next())
                .await
                .expect("a job to finish")
                .unwrap();
            if let Ok(Message::Text(text)) = reply {
                replies.push(serde_json::from_str(&text).unwrap());
            }
        }
        replies
    }

    async fn send(state: &Arc<SharedState>, jobs: &mut ClientJobs, request: &str) {
        assert!(
            handle_request(request, 1, true, state, jobs, &mut 0)
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn sends_overtake_previews_and_cancelled_prefetches_never_run() {
        let state = test_state(Arc::new(CommandQueue::new()));
        state.history.insert_for_test(line(1)).await;
        // Keep every job waiting, as if ffmpeg were busy.
        let busy = SharedPriority::new(Priority::Normal);
        let first = state.media.scheduler.acquire(&busy).await;
        let second = state.media.scheduler.acquire(&busy).await;
        let mut jobs = ClientJobs::default();
        for id in [1, 2] {
            let prefetch =
                format!(r#"{{"request":"audio","id":1,"request_id":{id},"priority":"low"}}"#);
            send(&state, &mut jobs, &prefetch).await;
        }
        send(
            &state,
            &mut jobs,
            r#"{"request":"audio","id":1,"request_id":3}"#,
        )
        .await;
        // A send needs prefetch 2's clip, and prefetch 1 is no longer wanted.
        send(
            &state,
            &mut jobs,
            r#"{"request":"prioritize","prioritize_id":2,"priority":"high"}"#,
        )
        .await;
        send(&state, &mut jobs, r#"{"request":"cancel","cancel_id":1}"#).await;
        tokio::task::yield_now().await;
        assert_eq!(state.media.scheduler.counts(), (0, 0, 2));

        drop(first);
        let replies = finished(&mut jobs, 1).await;
        assert_eq!(
            replies[0]["request_id"], 2,
            "the raised prefetch runs first"
        );
        // No player and no ffmpeg in tests: the job got as far as running the encoder.
        assert_eq!(replies[0]["error"], "could not run ffmpeg");
        drop(second);
        let replies = finished(&mut jobs, 1).await;
        assert_eq!(replies[0]["request_id"], 3);
        assert!(jobs.set.is_empty(), "the cancelled prefetch never ran");
        assert_eq!(state.media.scheduler.counts(), (2, 0, 0));
    }

    #[tokio::test]
    async fn off_screen_or_failed_captures_fall_back_to_ffmpeg() {
        let commands = Arc::new(CommandQueue::new());
        let state = test_state(commands.clone());
        state.history.insert_for_test(line(1)).await;
        let mut jobs = ClientJobs::default();
        let capture = |id: u64| {
            format!(
                r#"{{"request":"thumbnail","id":1,"request_id":{id},"image_config":{{"mpv":"video"}}}}"#
            )
        };
        // The playhead is past the line: mpv isn't asked at all.
        state.player.playback.send_modify(|p| p.time = Some(9.0));
        send(&state, &mut jobs, &capture(1)).await;
        let replies = finished(&mut jobs, 1).await;
        assert_eq!(replies[0]["error"], "could not run ffmpeg");
        assert!(commands.drain().is_empty());

        // On screen, but mpv's screenshot fails.
        state.player.playback.send_modify(|p| p.time = Some(1.5));
        send(&state, &mut jobs, &capture(2)).await;
        let line = timeout(Duration::from_secs(2), commands.next())
            .await
            .unwrap();
        let ipc: serde_json::Value = serde_json::from_str(&line).unwrap();
        state
            .media
            .captures
            .complete(ipc["request_id"].as_u64().unwrap(), false)
            .await;
        let replies = finished(&mut jobs, 1).await;
        assert_eq!(replies[0]["request_id"], 2);
        assert_eq!(replies[0]["error"], "could not run ffmpeg");
    }
}
