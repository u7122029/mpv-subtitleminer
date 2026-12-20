// The subtitle history: lines received from mpv, their de-duplication, eviction and
// replay to pages that reload, reconnect or fall behind.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::{Mutex, RwLock, RwLockReadGuard, broadcast};

use super::player::SubtitleEvent;

/// Lines kept for media requests and replays.
pub(super) const HISTORY_LIMIT: usize = 5000;
/// Lines replayed to a page at most: the size of its timeline.
pub(super) const PAGE_WINDOW: usize = 200;
/// Recently seen line identities remembered for de-duplication.
const RECENT_LIMIT: usize = 512;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum SubtitleTrack {
    Primary,
    Secondary,
}

impl SubtitleTrack {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            SubtitleTrack::Primary => "primary",
            SubtitleTrack::Secondary => "secondary",
        }
    }
}

#[derive(Clone, Debug)]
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

// Raw ASS timestamps are in centiseconds, independent of playback delay.
pub(super) type SubtitleKey = (SubtitleTrack, Option<i64>, i64, i64, String, String, String);

/// Bounded set of recently emitted subtitle identities. mpv re-reports the same
/// `Dialogue` line whenever an overlapping neighbor enters or leaves the screen,
/// so without this every overlap spawns duplicate rows. FIFO eviction keeps
/// memory flat; the cap bounds how far a backward seek can re-enter watched
/// territory before lines re-emit.
pub(super) struct RecentSubtitles {
    seen: HashSet<SubtitleKey>,
    order: VecDeque<SubtitleKey>,
    cap: usize,
}

impl RecentSubtitles {
    pub(super) fn new(cap: usize) -> Self {
        Self {
            seen: HashSet::new(),
            order: VecDeque::new(),
            cap,
        }
    }

    /// Records `key`; returns `true` if it was newly seen (caller should emit),
    /// `false` if it's a duplicate to drop.
    pub(super) fn insert(&mut self, key: SubtitleKey) -> bool {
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

    pub(super) fn clear(&mut self) {
        self.seen.clear();
        self.order.clear();
    }
}

/// The newest PAGE_WINDOW lines after `after`, oldest first, and whether older ones were
/// left out.
pub(super) fn rows_after(history: &BTreeMap<u64, Subtitle>, after: u64) -> (Vec<Subtitle>, bool) {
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

pub(super) struct History {
    rows: RwLock<BTreeMap<u64, Subtitle>>,
    /// Dedup set for the duplicate Dialogue lines mpv re-reports around overlaps. Reset
    /// on media change and by a page's Clear.
    recent: Mutex<RecentSubtitles>,
    /// The newest subtitle id when a page last pressed Clear. History replays (a page
    /// reloading or reconnecting) never go back past it, so cleared lines stay cleared.
    cleared_through: AtomicU64,
}

impl History {
    pub(super) fn new() -> Self {
        Self {
            rows: RwLock::new(BTreeMap::new()),
            recent: Mutex::new(RecentSubtitles::new(RECENT_LIMIT)),
            cleared_through: AtomicU64::new(0),
        }
    }

    /// The lines, for lookups. Holding this blocks new lines from being recorded, so a
    /// reader can resubscribe to the broadcast without missing or repeating any.
    pub(super) async fn read(&self) -> RwLockReadGuard<'_, BTreeMap<u64, Subtitle>> {
        self.rows.read().await
    }

    pub(super) async fn newest(&self) -> u64 {
        self.rows
            .read()
            .await
            .keys()
            .next_back()
            .copied()
            .unwrap_or(0)
    }

    /// Whether a line with this identity is new, recording it if so.
    pub(super) async fn is_new(&self, key: SubtitleKey) -> bool {
        self.recent.lock().await.insert(key)
    }

    /// Stores a line and broadcasts it. The broadcast happens under the write lock (see
    /// `read`), and the oldest line is dropped past HISTORY_LIMIT.
    pub(super) async fn record(&self, sub: Subtitle, tx: &broadcast::Sender<SubtitleEvent>) {
        let mut rows = self.rows.write().await;
        rows.insert(sub.id, sub.clone());
        if rows.len() > HISTORY_LIMIT {
            rows.pop_first();
        }
        let _ = tx.send(SubtitleEvent::New(sub));
    }

    /// A new file starts with no lines and nothing seen.
    pub(super) async fn reset_for_media(&self) {
        self.recent.lock().await.clear();
        self.rows.write().await.clear();
    }

    /// A page's Clear: lines seen so far may stream in again (after seeking back), but
    /// replays no longer include them.
    pub(super) async fn clear_view(&self) {
        self.recent.lock().await.clear();
        let newest = self.newest().await;
        self.cleared_through.fetch_max(newest, Ordering::SeqCst);
    }

    /// Lines for a page that has seen those up to `after_id`, never before the last Clear.
    pub(super) async fn replay(&self, after_id: u64) -> (u64, Vec<Subtitle>, bool) {
        let after = after_id.max(self.cleared_through.load(Ordering::SeqCst));
        let (rows, truncated) = rows_after(&*self.rows.read().await, after);
        (after, rows, truncated)
    }

    #[cfg(test)]
    pub(super) async fn insert_for_test(&self, sub: Subtitle) {
        self.rows.write().await.insert(sub.id, sub);
    }
}

#[cfg(test)]
pub(super) fn line(id: u64) -> Subtitle {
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

#[cfg(test)]
mod tests {
    use super::*;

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

    #[tokio::test]
    async fn record_evicts_past_the_limit_and_broadcasts_in_order() {
        let history = History::new();
        let (tx, mut rx) = broadcast::channel(HISTORY_LIMIT + 8);
        for id in 1..=(HISTORY_LIMIT as u64 + 2) {
            history.record(line(id), &tx).await;
        }
        let rows = history.read().await;
        assert_eq!(rows.len(), HISTORY_LIMIT);
        assert_eq!(rows.keys().next().copied(), Some(3));
        drop(rows);
        let mut last = 0;
        while let Ok(SubtitleEvent::New(sub)) = rx.try_recv() {
            assert_eq!(sub.id, last + 1);
            last = sub.id;
        }
        assert_eq!(last, HISTORY_LIMIT as u64 + 2);
    }

    #[tokio::test]
    async fn clear_hides_lines_from_replays_and_lets_them_stream_again() {
        let history = History::new();
        let (tx, _rx) = broadcast::channel(8);
        for id in 1..=3 {
            history.record(line(id), &tx).await;
        }
        assert!(history.is_new(key("a")).await);
        assert!(!history.is_new(key("a")).await);
        history.clear_view().await;
        assert!(history.is_new(key("a")).await);
        let (after, rows, _) = history.replay(0).await;
        assert_eq!((after, rows.len()), (3, 0));
        history.record(line(4), &tx).await;
        let (_, rows, _) = history.replay(1).await;
        assert_eq!(rows.iter().map(|r| r.id).collect::<Vec<_>>(), vec![4]);
        history.reset_for_media().await;
        assert_eq!(history.newest().await, 0);
    }
}
