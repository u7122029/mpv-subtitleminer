// Whole paths through the server with stand-ins at the edges: subtitles from a fake mpv
// become lines, and media requests are captured by that mpv or encoded by a fake ffmpeg
// child process.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tokio::sync::broadcast;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;

use super::client::{ClientJobs, handle_request};
use super::scheduler::{Priority, SharedPriority};
use super::{SharedState, player, test_state_with};
use crate::mpv_commands::CommandQueue;
use crate::testing::{FRAME, FakeMpv, dialogue, fake_encoder, line};

async fn request(state: &Arc<SharedState>, jobs: &mut ClientJobs, text: &str) {
    assert!(
        handle_request(text, 1, true, state, jobs, &mut 0)
            .await
            .is_none()
    );
}

/// The bytes of each finished binary reply, by request id.
async fn replies(jobs: &mut ClientJobs, count: usize) -> HashMap<u64, Vec<u8>> {
    let mut replies = HashMap::new();
    while replies.len() < count {
        let reply = timeout(Duration::from_secs(10), jobs.set.join_next())
            .await
            .expect("a job to finish")
            .unwrap()
            .unwrap();
        match reply {
            Message::Binary(bytes) => {
                let id = u64::from_be_bytes(bytes[..8].try_into().unwrap());
                replies.insert(id, bytes[8..].to_vec());
            }
            other => panic!("expected a binary reply, got {other:?}"),
        }
    }
    replies
}

async fn until(mut done: impl AsyncFnMut() -> bool) {
    for _ in 0..200 {
        if done().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting");
}

#[tokio::test]
async fn subtitles_from_mpv_become_lines_and_frames_come_from_the_player() {
    let commands = Arc::new(CommandQueue::new());
    let state = test_state_with(commands.clone(), fake_encoder(Duration::ZERO, None));
    let (stream, mpv) = FakeMpv::connect();
    let (tx, _rx) = broadcast::channel(64);
    tokio::spawn(player::handle_mpv(stream, state.clone(), tx, commands));

    let observed = mpv.command("observe_property").await;
    assert_eq!(observed["command"][2], "sub-text/ass-full");
    mpv.property(3, json!("film.mkv")).await;
    mpv.property(4, json!(2)).await;
    mpv.property(7, json!(1.5)).await;
    mpv.show(&[dialogue(1.0, 2.5, r"{\i1}Hello\Nthere")]).await;
    until(async || !state.history.read().await.is_empty()).await;
    let sub = state.history.read().await[&1].clone();
    assert_eq!(sub.text, "Hello\nthere");
    assert_eq!((sub.sub_start, sub.sub_end), (1.0, 2.5));
    assert_eq!((sub.media_path.as_str(), sub.aid), ("film.mkv", 2));

    // The line is on screen, so mpv captures the frame.
    let mut jobs = ClientJobs::default();
    let capture = |id: u64| {
        format!(
            r#"{{"request":"thumbnail","id":1,"request_id":{id},"binary":true,"image_config":{{"mpv":"video"}}}}"#
        )
    };
    request(&state, &mut jobs, &capture(7)).await;
    assert_eq!(replies(&mut jobs, 1).await[&7], FRAME);
    assert_eq!(
        mpv.command("screenshot-to-file").await["command"][2],
        "video"
    );

    // A failed capture falls back to the encoder, which seeks to the middle of the line.
    mpv.fail_screenshots(true);
    request(&state, &mut jobs, &capture(8)).await;
    assert_eq!(replies(&mut jobs, 1).await[&8], b"fake 1.750");
    let screenshots = mpv
        .commands()
        .iter()
        .filter(|c| c["command"][0] == "screenshot-to-file")
        .count();
    assert_eq!(screenshots, 2);
}

#[tokio::test]
async fn sends_start_before_queued_prefetches_with_a_real_encoder_process() {
    let log = crate::media::TempFile::new("encoder-log", "txt");
    let state = test_state_with(
        Arc::new(CommandQueue::new()),
        fake_encoder(Duration::from_millis(300), Some(&log.0)),
    );
    for id in 1..=3 {
        state.history.insert_for_test(line(id)).await;
    }
    // Another page's job keeps one of the two slots busy throughout.
    let _other = state
        .media
        .scheduler
        .acquire(&SharedPriority::new(Priority::Normal))
        .await;
    let audio = |id: u64, priority: &str| {
        format!(
            r#"{{"request":"audio","id":{id},"offset_start":0,"request_id":{id},"binary":true{priority}}}"#
        )
    };
    let mut jobs = ClientJobs::default();
    request(&state, &mut jobs, &audio(1, "")).await;
    until(async || state.media.scheduler.counts().0 == 0).await;
    // While the preview encodes, a prefetch queues and then a send.
    request(&state, &mut jobs, &audio(2, r#","priority":"low""#)).await;
    request(&state, &mut jobs, &audio(3, r#","priority":"high""#)).await;

    let replies = replies(&mut jobs, 3).await;
    for (id, start) in [(1, "1.000"), (2, "2.000"), (3, "3.000")] {
        assert_eq!(replies[&id], format!("fake {start}").as_bytes());
    }
    let order = std::fs::read_to_string(&log.0).unwrap();
    assert_eq!(
        order.lines().collect::<Vec<_>>(),
        ["1.000", "3.000", "2.000"]
    );
}
