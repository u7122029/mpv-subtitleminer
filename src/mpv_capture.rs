//! Native JPEG capture through the existing mpv IPC connection.
use crate::{
    media::{read_media, temp_path},
    mpv_commands::CommandQueue,
};
use serde::Deserialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio::sync::{Mutex, oneshot};

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Video,
    Subtitles,
}

#[derive(Clone, Debug)]
pub struct Frame {
    pub id: u64,
    pub start: f64,
    pub end: f64,
    pub mode: Mode,
}

impl Frame {
    pub fn contains(&self, time: Option<f64>) -> bool {
        time.is_some_and(|t| self.start <= t && t < self.end)
    }
}

struct Screenshot(PathBuf);
impl Drop for Screenshot {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

struct Pending {
    file: Screenshot,
    done: oneshot::Sender<Screenshot>,
}

#[derive(Default)]
pub struct Captures {
    sequence: AtomicU64,
    pending: Mutex<HashMap<u64, Pending>>,
}

impl Captures {
    pub async fn capture(
        &self,
        commands: &CommandQueue,
        mode: Mode,
        binary_id: Option<u64>,
    ) -> Option<Vec<u8>> {
        let id = self.sequence.fetch_add(1, Ordering::Relaxed) + 100;
        let file = Screenshot(temp_path("mpv-frame", "jpg"));
        let flags = match mode {
            Mode::Video => "video",
            Mode::Subtitles => "subtitles",
        };
        let command = serde_json::json!({"command":["screenshot-to-file",file.0.to_str()?,flags],"request_id":id});
        let (done, rx) = oneshot::channel();
        {
            let mut pending = self.pending.lock().await;
            // A timed out/cancelled capture may still be writing. Keep ownership
            // until its late acknowledgement and fall back if mpv stops replying.
            if pending.len() >= 2 {
                return None;
            }
            commands.push(format!("{command}\n")).ok()?;
            pending.insert(id, Pending { file, done });
        }
        let file = tokio::time::timeout(Duration::from_secs(2), rx)
            .await
            .ok()?
            .ok()?;
        let bytes = read_media(&file.0, binary_id).await.ok()?;
        // A local mpv configuration may have selected another screenshot codec.
        bytes
            .get(if binary_id.is_some() { 8.. } else { 0.. })?
            .starts_with(&[0xff, 0xd8])
            .then_some(bytes)
    }

    pub async fn complete(&self, id: u64, success: bool) {
        if let Some(job) = self.pending.lock().await.remove(&id)
            && success
        {
            let _ = job.done.send(job.file);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playhead_must_be_inside_the_requested_span() {
        let frame = Frame {
            id: 1,
            start: 1.5,
            end: 4.0,
            mode: Mode::Video,
        };
        assert!(!frame.contains(None));
        assert!(!frame.contains(Some(1.49)));
        assert!(frame.contains(Some(1.5)));
        assert!(frame.contains(Some(3.99)));
        assert!(!frame.contains(Some(4.0)));
    }

    #[tokio::test]
    async fn failure_and_late_replies_release_temp_files() {
        let captures = Captures::default();
        let queue = CommandQueue::new();
        for cancel in [true, false] {
            let command = {
                let capture = captures.capture(&queue, Mode::Video, None);
                tokio::pin!(capture);
                let line = tokio::select! {
                    result=&mut capture=>panic!("early result {result:?}"),
                    line=queue.next()=>line,
                };
                let command: serde_json::Value = serde_json::from_str(&line).unwrap();
                if !cancel {
                    captures
                        .complete(command["request_id"].as_u64().unwrap(), false)
                        .await;
                    assert!(capture.await.is_none());
                }
                command
            };
            if cancel {
                // mpv can finish writing after a prefetch was abandoned.
                let path = command["command"][1].as_str().unwrap();
                std::fs::write(path, b"late").unwrap();
                captures
                    .complete(command["request_id"].as_u64().unwrap(), true)
                    .await;
                assert!(!std::path::Path::new(path).exists());
            }
            assert!(captures.pending.lock().await.is_empty());
        }
    }
}
