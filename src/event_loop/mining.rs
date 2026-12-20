// Mining from mpv's hotkey: find the on-screen lines in the history, hand them to the one
// page registered for mining, and show its result in mpv.

use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::{Semaphore, mpsc, oneshot};
use tokio::time::{Duration, timeout};

use super::SharedState;
use super::ass::parse_ass_dialogue;
use super::history::SubtitleTrack;

/// A mining request on its way to a page, answered with the message to show in mpv.
pub(super) struct Mine {
    pub(super) started_ms: u64,
    pub(super) token: String,
    pub(super) ids: Vec<u64>,
    pub(super) reply: oneshot::Sender<String>,
}

pub(super) struct Mining {
    /// Pages that have this server's video selected for mining, by client id.
    pages: std::sync::Mutex<HashMap<u64, mpsc::Sender<Mine>>>,
    /// Held while a page works on a request, so a second hotkey press waits its turn.
    busy: Arc<Semaphore>,
}

impl Mining {
    pub(super) fn new() -> Self {
        Self {
            pages: Default::default(),
            busy: Arc::new(Semaphore::new(1)),
        }
    }

    /// Registers a page for mining (`Some`) or withdraws it (`None`).
    pub(super) fn set_page(&self, client_id: u64, page: Option<&mpsc::Sender<Mine>>) {
        let mut pages = self.pages.lock().unwrap();
        pages.retain(|id, tx| *id != client_id && !tx.is_closed());
        if let Some(tx) = page {
            pages.insert(client_id, tx.clone());
        }
    }
}

impl SharedState {
    pub(super) fn osd(&self, message: &str) {
        let text: String = message.chars().take(180).collect();
        let cmd = serde_json::json!({"command":["show-text", text, 4000]});
        let _ = self.mpv_commands.push(format!("{cmd}\n"));
    }

    pub(super) async fn mine(self: &Arc<Self>, path: &str, dialogue: &str, delay: f64) {
        let Ok(permit) = self.mining.busy.clone().try_acquire_owned() else {
            self.osd("Anki send already in progress");
            return;
        };
        let page = {
            let mut pages = self.mining.pages.lock().unwrap();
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
        let rows = self.history.read().await;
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
        let (reply, result) = oneshot::channel();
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

#[cfg(test)]
mod tests {
    use super::super::client::{ClientJobs, handle_request};
    use super::super::history::line;
    use super::super::test_state;
    use super::*;
    use crate::mpv_commands::CommandQueue;

    #[tokio::test]
    async fn mine_routes_once_and_only_accepts_the_matching_result() {
        let commands = Arc::new(CommandQueue::new());
        let state = test_state(commands.clone());
        state.history.insert_for_test(line(1)).await;
        let dialogue = "Dialogue: 0,0:00:00.50,0:00:01.50,,,0,0,0,,line 1";
        let (tx, mut rx) = mpsc::channel(1);
        let mut jobs = ClientJobs {
            mining_tx: Some(tx),
            ..Default::default()
        };
        let mut last = 0;
        let register = r#"{"request":"mining_page","active":true}"#;
        handle_request(register, 1, true, &state, &mut jobs, &mut last).await;
        let (other, other_rx) = mpsc::channel(1);
        state.mining.pages.lock().unwrap().insert(2, other);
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
}
