// Which media job runs next. Jobs share a few encoding slots; a free slot goes to the
// waiting job with the highest priority (mining, then previews, then prefetches), oldest
// first. Prefetches are also limited to one running at a time, so a slot is always left
// for work someone is waiting on. A job's priority can rise while it waits, e.g. when a
// send needs a clip that is still queued as a prefetch.

use serde::Deserialize;
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use tokio::sync::oneshot;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Priority {
    /// A prefetch nobody is waiting on yet.
    Low,
    /// A preview someone is looking at.
    #[default]
    Normal,
    /// Media for a card being sent.
    High,
}

impl Priority {
    fn from_u8(value: u8) -> Self {
        match value {
            0 => Self::Low,
            1 => Self::Normal,
            _ => Self::High,
        }
    }
}

/// A job's priority, shared with whoever may raise it while it waits.
#[derive(Clone, Debug)]
pub(super) struct SharedPriority(Arc<AtomicU8>);

impl SharedPriority {
    pub(super) fn new(priority: Priority) -> Self {
        Self(Arc::new(AtomicU8::new(priority as u8)))
    }

    pub(super) fn get(&self) -> Priority {
        Priority::from_u8(self.0.load(Ordering::Relaxed))
    }

    /// Raises (never lowers) the priority.
    pub(super) fn raise(&self, priority: Priority) {
        self.0.fetch_max(priority as u8, Ordering::Relaxed);
    }
}

struct Waiter {
    seq: u64,
    priority: SharedPriority,
    /// Told whether the slot it gets counts as a prefetch.
    grant: oneshot::Sender<bool>,
}

struct State {
    free: usize,
    prefetches: usize,
    next_seq: u64,
    waiters: Vec<Waiter>,
}

pub(super) struct Scheduler {
    state: std::sync::Mutex<State>,
    prefetch_limit: usize,
}

impl Scheduler {
    pub(super) fn new(slots: usize, prefetch_limit: usize) -> Self {
        Self {
            state: std::sync::Mutex::new(State {
                free: slots,
                prefetches: 0,
                next_seq: 0,
                waiters: Vec::new(),
            }),
            prefetch_limit,
        }
    }

    /// Waits for a slot. Dropping the future gives up the place in the queue (or the slot,
    /// if it was granted meanwhile).
    pub(super) async fn acquire(&self, priority: &SharedPriority) -> Slot<'_> {
        let (grant, rx) = oneshot::channel();
        let seq = {
            let mut state = self.state.lock().unwrap();
            let seq = state.next_seq;
            state.next_seq += 1;
            state.waiters.push(Waiter {
                seq,
                priority: priority.clone(),
                grant,
            });
            self.dispatch(&mut state);
            seq
        };
        let mut waiting = Waiting {
            scheduler: self,
            seq,
            rx: Some(rx),
        };
        let prefetch = waiting
            .rx
            .as_mut()
            .unwrap()
            .await
            .expect("the scheduler outlives its waiters");
        waiting.rx = None;
        Slot {
            scheduler: self,
            prefetch,
        }
    }

    /// Hands free slots to waiters, best first.
    fn dispatch(&self, state: &mut State) {
        while state.free > 0 {
            let prefetch_allowed = state.prefetches < self.prefetch_limit;
            let next = state
                .waiters
                .iter()
                .enumerate()
                .map(|(i, w)| (i, w.priority.get(), w.seq))
                .filter(|&(_, priority, _)| prefetch_allowed || priority > Priority::Low)
                .max_by(|a, b| a.1.cmp(&b.1).then(b.2.cmp(&a.2)));
            let Some((index, priority, _)) = next else {
                return;
            };
            let waiter = state.waiters.swap_remove(index);
            let prefetch = priority == Priority::Low;
            if waiter.grant.send(prefetch).is_ok() {
                state.free -= 1;
                state.prefetches += usize::from(prefetch);
            }
        }
    }

    fn release(&self, prefetch: bool) {
        let mut state = self.state.lock().unwrap();
        state.free += 1;
        state.prefetches -= usize::from(prefetch);
        self.dispatch(&mut state);
    }

    /// A waiting job's priority changed: it may now be the one to run next.
    pub(super) fn reconsider(&self) {
        self.dispatch(&mut self.state.lock().unwrap());
    }

    #[cfg(test)]
    pub(super) fn counts(&self) -> (usize, usize, usize) {
        let state = self.state.lock().unwrap();
        (state.free, state.prefetches, state.waiters.len())
    }
}

struct Waiting<'a> {
    scheduler: &'a Scheduler,
    seq: u64,
    rx: Option<oneshot::Receiver<bool>>,
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        let Some(mut rx) = self.rx.take() else {
            return;
        };
        rx.close();
        match rx.try_recv() {
            // Granted just as the wait was abandoned: pass the slot on.
            Ok(prefetch) => self.scheduler.release(prefetch),
            Err(_) => {
                let mut state = self.scheduler.state.lock().unwrap();
                state.waiters.retain(|w| w.seq != self.seq);
            }
        }
    }
}

/// A running job's slot, freed on drop.
pub(super) struct Slot<'a> {
    scheduler: &'a Scheduler,
    prefetch: bool,
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.scheduler.release(self.prefetch);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::Future;
    use std::pin::Pin;
    use std::task::{Context, Poll, Waker};

    type Pending<'a> = Pin<Box<dyn Future<Output = Slot<'a>> + 'a>>;

    fn wait<'a>(scheduler: &'a Scheduler, priority: &SharedPriority) -> Pending<'a> {
        let priority = priority.clone();
        let mut future: Pending<'a> = Box::pin(async move { scheduler.acquire(&priority).await });
        assert!(poll(&mut future).is_none(), "should be queued");
        future
    }

    fn poll<'a>(future: &mut Pending<'a>) -> Option<Slot<'a>> {
        match future
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
        {
            Poll::Ready(slot) => Some(slot),
            Poll::Pending => None,
        }
    }

    fn ready<'a>(scheduler: &'a Scheduler, priority: Priority) -> Slot<'a> {
        let priority = SharedPriority::new(priority);
        let mut future: Pending<'a> = Box::pin(async move { scheduler.acquire(&priority).await });
        poll(&mut future).expect("a free slot")
    }

    #[test]
    fn mining_then_previews_then_prefetches_oldest_first() {
        let scheduler = Scheduler::new(1, 1);
        let running = ready(&scheduler, Priority::Normal);
        let mut low = wait(&scheduler, &SharedPriority::new(Priority::Low));
        let mut normal_a = wait(&scheduler, &SharedPriority::new(Priority::Normal));
        let mut normal_b = wait(&scheduler, &SharedPriority::new(Priority::Normal));
        let mut high = wait(&scheduler, &SharedPriority::new(Priority::High));

        drop(running);
        let slot = poll(&mut high).expect("mining first");
        assert!(poll(&mut normal_a).is_none() && poll(&mut low).is_none());
        drop(slot);
        let slot = poll(&mut normal_a).expect("then the older preview");
        assert!(poll(&mut normal_b).is_none());
        drop(slot);
        drop(poll(&mut normal_b).expect("then the newer one"));
        drop(poll(&mut low).expect("prefetch last"));
        assert_eq!(scheduler.counts(), (1, 0, 0));
    }

    #[test]
    fn one_prefetch_at_a_time_leaves_a_slot_for_previews() {
        let scheduler = Scheduler::new(2, 1);
        let prefetch = ready(&scheduler, Priority::Low);
        let mut second = wait(&scheduler, &SharedPriority::new(Priority::Low));
        assert_eq!(scheduler.counts(), (1, 1, 1));
        let preview = ready(&scheduler, Priority::Normal);
        drop(prefetch);
        let _second = poll(&mut second).expect("the next prefetch");
        drop(preview);
        assert_eq!(scheduler.counts(), (1, 1, 0));
    }

    #[test]
    fn a_raised_prefetch_overtakes_waiting_previews() {
        let scheduler = Scheduler::new(2, 1);
        let _a = ready(&scheduler, Priority::Normal);
        let _b = ready(&scheduler, Priority::Normal);
        let raised = SharedPriority::new(Priority::Low);
        let mut prefetch = wait(&scheduler, &raised);
        let mut preview = wait(&scheduler, &SharedPriority::new(Priority::Normal));
        raised.raise(Priority::High);
        raised.raise(Priority::Low);
        assert_eq!(raised.get(), Priority::High, "priorities never drop");
        scheduler.reconsider();
        drop(_a);
        let _raised = poll(&mut prefetch).expect("the raised prefetch");
        assert!(poll(&mut preview).is_none());
    }

    #[test]
    fn a_raised_prefetch_is_not_held_back_by_the_prefetch_limit() {
        let scheduler = Scheduler::new(2, 1);
        let _running_prefetch = ready(&scheduler, Priority::Low);
        let raised = SharedPriority::new(Priority::Low);
        let mut queued = wait(&scheduler, &raised);
        raised.raise(Priority::High);
        scheduler.reconsider();
        let _queued = poll(&mut queued).expect("no longer a prefetch");
    }

    #[test]
    fn abandoned_waits_release_their_place_and_their_slot() {
        let scheduler = Scheduler::new(1, 1);
        let running = ready(&scheduler, Priority::Normal);
        let abandoned = wait(&scheduler, &SharedPriority::new(Priority::High));
        drop(abandoned);
        assert_eq!(scheduler.counts(), (0, 0, 0));

        // Granted but never polled again: the slot must go back, not leak.
        let granted = wait(&scheduler, &SharedPriority::new(Priority::Normal));
        drop(running);
        assert_eq!(scheduler.counts(), (0, 0, 0));
        drop(granted);
        assert_eq!(scheduler.counts(), (1, 0, 0));
    }
}
