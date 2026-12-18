//! IPC command lines waiting to be written to mpv (seeks and pause from the page, the
//! restart after an update).
//!
//! A plain bounded channel drops whatever arrives while it's full, which can lose the
//! final exact seek at the end of a drag, or a pause. Instead, seeks are coalesced: a new
//! seek replaces any seeks still waiting at the back of the queue, since mpv would only
//! pass through those positions on its way to the new one. Other commands are kept in
//! order, so a pause between two seeks still happens between them.

use std::collections::VecDeque;
use std::sync::Mutex;
use tokio::sync::Notify;

/// Non-seek commands that may wait at once. With seeks coalesced, the queue only fills
/// if mpv stops reading commands altogether.
const CAPACITY: usize = 16;

#[derive(Debug, PartialEq, Eq)]
pub struct QueueFull;

struct Entry {
    line: String,
    seek: bool,
}

pub struct CommandQueue {
    entries: Mutex<VecDeque<Entry>>,
    ready: Notify,
}

impl CommandQueue {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(VecDeque::new()),
            ready: Notify::new(),
        }
    }

    /// Queues a command, kept in order with the others.
    pub fn push(&self, line: String) -> Result<(), QueueFull> {
        self.enqueue(Entry { line, seek: false })
    }

    /// Queues a seek, replacing any seeks still waiting at the back of the queue.
    pub fn push_seek(&self, line: String) -> Result<(), QueueFull> {
        self.enqueue(Entry { line, seek: true })
    }

    fn enqueue(&self, entry: Entry) -> Result<(), QueueFull> {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if entry.seek {
            while entries.back().is_some_and(|e| e.seek) {
                entries.pop_back();
            }
        }
        if entries.len() >= CAPACITY {
            return Err(QueueFull);
        }
        entries.push_back(entry);
        drop(entries);
        self.ready.notify_one();
        Ok(())
    }

    /// Waits for the next command to write. Only one task should call this.
    pub async fn next(&self) -> String {
        loop {
            if let Some(entry) = self
                .entries
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .pop_front()
            {
                return entry.line;
            }
            // notify_one stores a permit when nobody is waiting, so a push between the
            // check above and this await isn't missed.
            self.ready.notified().await;
        }
    }

    #[cfg(test)]
    pub fn drain(&self) -> Vec<String> {
        let mut entries = self.entries.lock().unwrap();
        entries.drain(..).map(|e| e.line).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stalled_reader_keeps_the_final_seek_and_the_pause_in_order() {
        let queue = CommandQueue::new();
        for i in 0..100 {
            queue.push_seek(format!("drag {i}")).unwrap();
        }
        queue.push("pause".into()).unwrap();
        for i in 100..200 {
            queue.push_seek(format!("drag {i}")).unwrap();
        }
        queue.push_seek("exact".into()).unwrap();
        assert_eq!(queue.drain(), ["drag 99", "pause", "exact"]);
    }

    #[test]
    fn other_commands_are_bounded_and_refused_when_full() {
        let queue = CommandQueue::new();
        for _ in 0..CAPACITY {
            queue.push("pause".into()).unwrap();
        }
        assert_eq!(queue.push("pause".into()), Err(QueueFull));
        assert_eq!(queue.push_seek("seek".into()), Err(QueueFull));
        assert_eq!(queue.drain().len(), CAPACITY);
        queue.push_seek("seek".into()).unwrap();
    }

    #[tokio::test]
    async fn next_waits_for_a_command() {
        let queue = std::sync::Arc::new(CommandQueue::new());
        let reader = tokio::spawn({
            let queue = queue.clone();
            async move { queue.next().await }
        });
        tokio::task::yield_now().await;
        queue.push("pause".into()).unwrap();
        assert_eq!(reader.await.unwrap(), "pause");
    }
}
