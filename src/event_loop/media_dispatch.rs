// Media requests (thumbnails and audio clips): admission, prefetch priority, native mpv
// frame captures, ffmpeg encoding and the reply frame.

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
use crate::media::FfmpegRequest;
use crate::mpv_capture::{Captures, Frame};

/// Media requests a page may have queued or running at once.
pub(super) const CLIENT_PENDING_LIMIT: usize = 16;

pub(super) struct MediaDispatch {
    /// ffmpeg runs (or mpv captures) at once.
    slots: Semaphore,
    /// Prefetches (`"priority": "low"`) take this before a media slot, so at most one
    /// runs at a time and a slot is always left for requests someone is waiting on.
    pub(super) prefetch_slots: Semaphore,
    /// Media requests queued or running across all pages.
    queue: Arc<Semaphore>,
    pub(super) captures: Captures,
}

impl MediaDispatch {
    pub(super) fn new() -> Self {
        Self {
            slots: Semaphore::new(2),
            prefetch_slots: Semaphore::new(1),
            queue: Arc::new(Semaphore::new(16)),
            captures: Captures::default(),
        }
    }

    /// A place in the server-wide queue, or None when it's full.
    pub(super) fn try_queue(&self) -> Option<OwnedSemaphorePermit> {
        self.queue.clone().try_acquire_owned().ok()
    }

    #[cfg(test)]
    pub(super) fn slots(&self) -> &Semaphore {
        &self.slots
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

pub(super) async fn media_reply(
    request: ProtocolRequest,
    state: &SharedState,
    low_priority: bool,
    binary_id: Option<u64>,
) -> MediaResult {
    let (reply, job) = {
        let history = state.history.read().await;
        prepare_media(request, &history)?
    };
    let media = &state.media;
    let _prefetch = if low_priority {
        match timeout(Duration::from_secs(60), media.prefetch_slots.acquire()).await {
            Ok(Ok(permit)) => Some(permit),
            _ => return Err("prefetch queue timed out"),
        }
    } else {
        None
    };
    let _slot = timeout(Duration::from_secs(30), media.slots.acquire())
        .await
        .map_err(|_| "media queue timed out")?
        .map_err(|_| "media queue closed")?;
    if let Some(frame) = &job.frame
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
    Ok((reply, job.execute(binary_id).await?))
}

/// Looks up the lines a media request names and plans the ffmpeg job, with the JSON
/// reply fields that identify it.
pub(super) fn prepare_media(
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
    use super::super::client::{ClientJobs, handle_request};
    use super::super::history::line;
    use super::super::test_state;
    use super::*;
    use crate::mpv_commands::CommandQueue;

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

    #[tokio::test]
    async fn prefetches_run_one_at_a_time_and_can_be_cancelled() {
        let state = test_state(Arc::new(CommandQueue::new()));
        state.history.insert_for_test(line(1)).await;
        // Keep every job waiting, as if ffmpeg were busy.
        let _busy = state.media.slots().acquire_many(2).await.unwrap();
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
        assert_eq!(state.media.prefetch_slots.available_permits(), 0);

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
        assert_eq!(state.media.prefetch_slots.available_permits(), 1);
        // The explicit request is untouched.
        assert_eq!(jobs.set.len(), 1);
    }
}
