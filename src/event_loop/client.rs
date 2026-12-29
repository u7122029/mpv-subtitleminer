// One connected page: the WebSocket handshake, the messages it is sent, and the
// requests it makes.

use futures_util::{SinkExt, StreamExt};
use log::{debug, info, warn};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::net::TcpStream;
use tokio::sync::{broadcast, mpsc, watch};
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::{MissedTickBehavior, interval};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{ErrorResponse, Request, Response},
    },
};

use super::SharedState;
use super::history::rows_after;
use super::media_dispatch::{CLIENT_PENDING_LIMIT, encode_reply, media_reply};
use super::mining::Mine;
use super::player::{PLAYBACK_SEND_INTERVAL, Playback, SubtitleEvent};
use super::protocol::{self, Envelope, ProtocolRequest};
use super::scheduler::SharedPriority;
use super::transcript::read_transcript;
use super::updates::start_update;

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
pub(super) struct ClientJobs {
    pub(super) set: JoinSet<Message>,
    pub(super) mining_tx: Option<mpsc::Sender<Mine>>,
    pub(super) pending_mine: Option<Mine>,
    /// By request_id, so the page can cancel a prefetch it no longer needs or raise its
    /// priority when it needs it after all.
    pub(super) by_request: HashMap<u64, (AbortHandle, SharedPriority)>,
}

fn text(value: serde_json::Value) -> Message {
    Message::Text(value.to_string().into())
}

async fn transcript_reply(state: &SharedState, request_id: &serde_json::Value) -> Message {
    text(match read_transcript(state).await {
        Ok(read) => protocol::transcript(request_id, &read),
        Err(reason) => protocol::media_error(request_id, reason),
    })
}

pub(super) async fn handle_client(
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

    let info = &state.info;
    let can_update = local && info.install_dir.is_some();
    let server_info = protocol::server_info(
        &state.session_id,
        info.ffmpeg_version.as_deref(),
        can_update,
        info.script_outdated,
    );
    ws_tx.send(text(server_info)).await?;

    let initial_path = state.player.media_path.read().await.clone();
    if let Some(path) = initial_path {
        ws_tx.send(text(protocol::media_changed(&path))).await?;
    }
    // Dropping the set on EOF or send failure aborts this client's queued and running work.
    let (tx, mut mining_rx) = mpsc::channel(1);
    let mut jobs = ClientJobs {
        mining_tx: Some(tx),
        ..Default::default()
    };
    let tracks = protocol::tracks(&*state.player.tracks.read().await);
    ws_tx.send(text(tracks)).await?;

    let initial_playback = *playback_rx.borrow_and_update();
    ws_tx
        .send(text(protocol::playback(&initial_playback)))
        .await?;
    let mut update_rx = state.updates.events.subscribe();
    let mut playback_tick = interval(PLAYBACK_SEND_INTERVAL);
    playback_tick.set_missed_tick_behavior(MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = playback_tick.tick() => {
                if playback_rx.has_changed().unwrap_or(false) {
                    let playback = *playback_rx.borrow_and_update();
                    ws_tx.send(text(protocol::playback(&playback))).await?;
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
                        let history = state.history.read().await;
                        subtitle_rx = subtitle_rx.resubscribe();
                        let path = state.player.media_path.read().await.clone();
                        let tracks = protocol::tracks(&*state.player.tracks.read().await);
                        let (rows, truncated) = rows_after(&history, last_sent);
                        drop(history);
                        ws_tx.send(text(protocol::lagged(count, truncated))).await?;
                        if let Some(path) = path {
                            ws_tx.send(text(protocol::media_changed(&path))).await?;
                        }
                        ws_tx.send(text(tracks)).await?;
                        for sub in rows {
                            last_sent = sub.id;
                            ws_tx.send(text(protocol::subtitle(&sub))).await?;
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
                        protocol::subtitle(&sub)
                    }
                    SubtitleEvent::MediaChanged(path) => protocol::media_changed(&path),
                    SubtitleEvent::Tracks(tracks) => protocol::tracks(&tracks),
                };
                ws_tx.send(text(msg)).await?;
            }

            Some(mine) = mining_rx.recv() => {
                if mine.reply.is_closed() { continue; }
                let msg = protocol::mine(&mine.ids, &mine.token, mine.started_ms);
                jobs.pending_mine = Some(mine);
                ws_tx.send(text(msg)).await?;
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

/// Handles one request, returning the reply to send now, if any. Media replies are sent
/// later from `ClientJobs::set`.
pub(super) async fn handle_request(
    text: &str,
    client_id: u64,
    local: bool,
    state: &Arc<SharedState>,
    jobs: &mut ClientJobs,
    // The newest subtitle id sent to this client; a history reply moves it on so the
    // same lines aren't sent again live.
    last_sent: &mut u64,
) -> Option<String> {
    let stale = |envelope: &Envelope| {
        envelope
            .session_id
            .as_ref()
            .is_some_and(|session| session != &state.session_id)
    };
    let error = |envelope: &Envelope, reason: &str| {
        Some(protocol::media_error(&envelope.request_id, reason).to_string())
    };
    let (envelope, request) = match protocol::parse_request(text) {
        Ok(parsed) => parsed,
        Err(envelope) => {
            let envelope = envelope?;
            return if stale(&envelope) {
                error(&envelope, "server session changed")
            } else {
                error(&envelope, "invalid request")
            };
        }
    };
    if stale(&envelope) {
        return error(&envelope, "server session changed");
    }

    let command = |request: &ProtocolRequest, queued: Result<(), _>| match queued {
        Ok(()) => None,
        Err(()) => Some(protocol::command_error(request.name()).to_string()),
    };

    match request {
        ProtocolRequest::MiningPage { active } => {
            let page = jobs.mining_tx.as_ref().filter(|_| active);
            state.mining.set_page(client_id, page);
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
            state.history.clear_view().await;
            info!("[client:{}] Cleared subtitle dedup set", client_id);
            None
        }
        ProtocolRequest::History { after_id } => {
            let (after, rows, truncated) = state.history.replay(after_id.unwrap_or(0)).await;
            if let Some(newest) = rows.last() {
                *last_sent = (*last_sent).max(newest.id);
            }
            debug!(
                "[client:{}] Replaying {} subtitles after #{}",
                client_id,
                rows.len(),
                after
            );
            Some(protocol::history(&rows, truncated).to_string())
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
            let queued = state
                .mpv_commands
                .push(format!("{}\n", cmd))
                .map_err(|_| ());
            command(&request, queued)
        }
        ProtocolRequest::SetTrack { slot, id } => {
            let id = id.map_or("no".to_string(), |id| id.to_string());
            debug!("[client:{client_id}] {} track: {id}", slot.as_str());
            let cmd = serde_json::json!({
                "command": ["script-message", "subtitleminer-set-track", slot.as_str(), id]
            });
            let queued = state
                .mpv_commands
                .push(format!("{}\n", cmd))
                .map_err(|_| ());
            command(&request, queued)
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
            let queued = state
                .mpv_commands
                .push_seek(format!("{}\n", cmd))
                .map_err(|_| ());
            command(&request, queued)
        }
        ProtocolRequest::Cancel { cancel_id } => {
            if let Some((job, _)) = jobs.by_request.remove(&cancel_id) {
                job.abort();
                debug!("[client:{}] Cancelled request {}", client_id, cancel_id);
            }
            None
        }
        ProtocolRequest::Prioritize {
            prioritize_id,
            priority,
        } => {
            if let Some((_, current)) = jobs.by_request.get(&prioritize_id) {
                current.raise(priority);
                state.media.scheduler.reconsider();
                debug!("[client:{client_id}] Request {prioritize_id} now {priority:?}");
            }
            None
        }
        media => {
            let Some(queue_slot) = state.media.try_queue() else {
                return error(&envelope, "media queue full, try again");
            };
            if jobs.set.len() >= CLIENT_PENDING_LIMIT {
                return error(&envelope, "too many pending requests");
            }
            let Envelope {
                request_id,
                binary,
                priority,
                ..
            } = envelope;
            let priority = SharedPriority::new(priority);
            let id = request_id.as_u64();
            let binary_id = id.filter(|_| binary);
            let state = state.clone();
            let job_priority = priority.clone();
            let job = jobs.set.spawn(async move {
                let _queue_slot = queue_slot;
                if matches!(media, ProtocolRequest::Transcript) {
                    return transcript_reply(&state, &request_id).await;
                }
                let result = media_reply(media, &state, job_priority, binary_id).await;
                encode_reply(result, request_id, binary_id.is_some()).await
            });
            if let Some(id) = id {
                jobs.by_request.retain(|_, (job, _)| !job.is_finished());
                jobs.by_request.insert(id, (job, priority));
            }
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_state;
    use super::*;
    use crate::mpv_commands::CommandQueue;
    use crate::testing::line;
    use tokio::net::TcpListener;
    use tokio::time::{Duration, timeout};

    #[tokio::test]
    async fn blocked_media_allows_controls_replay_and_disconnect() {
        timeout(Duration::from_secs(5), async {
            let commands = Arc::new(CommandQueue::new());
            let state = test_state(commands.clone());
            let busy = super::super::scheduler::SharedPriority::new(Default::default());
            let _hold = (
                state.media.scheduler.acquire(&busy).await,
                state.media.scheduler.acquire(&busy).await,
            );
            state.history.insert_for_test(line(1)).await;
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
            for id in 2..=6 {
                state.history.record(line(id), &events).await;
            }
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
            let _all = state.media.queue().acquire_many(16).await.unwrap();
        })
        .await
        .expect("client loop stalled");
    }

    #[tokio::test]
    async fn stalled_mpv_keeps_the_final_seek_and_reports_a_full_queue() {
        let commands = Arc::new(CommandQueue::new());
        let state = test_state(commands.clone());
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
    async fn malformed_and_stale_requests_get_errors_with_their_ids() {
        let state = test_state(Arc::new(CommandQueue::new()));
        let mut jobs = ClientJobs::default();
        let mut reply = async |request: &str| -> Option<serde_json::Value> {
            let reply = handle_request(request, 1, true, &state, &mut jobs, &mut 0).await?;
            Some(serde_json::from_str(&reply).unwrap())
        };
        assert_eq!(reply("not json").await, None);
        let invalid = reply(r#"{"request":"thumbnail","request_id":4}"#)
            .await
            .unwrap();
        assert_eq!(
            (&invalid["request_id"], &invalid["error"]),
            (&4.into(), &"invalid request".into())
        );
        // A page from an earlier server session learns that before anything else.
        let stale = reply(r#"{"request":"nope","request_id":5,"session_id":"old"}"#)
            .await
            .unwrap();
        assert_eq!(stale["error"], "server session changed");
        let missing = reply(r#"{"request":"audio","id":99,"request_id":6}"#).await;
        assert_eq!(
            missing, None,
            "media errors arrive from the job, not inline"
        );
    }

    #[tokio::test]
    async fn history_replays_missed_lines_but_not_cleared_ones() {
        let state = test_state(Arc::new(CommandQueue::new()));
        let mut jobs = ClientJobs::default();
        for id in 1..=3 {
            state.history.insert_for_test(line(id)).await;
        }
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
        state.history.insert_for_test(line(4)).await;
        assert_eq!(replay(0, 3).await, (vec![4], 4));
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
}
