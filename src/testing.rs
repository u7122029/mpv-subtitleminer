//! Test doubles shared by the server's tests. Each is deterministic and runs without a
//! player, an encoder or the network:
//! - `line` and `dialogue` build subtitles, as stored and as mpv reports them.
//! - `FakeMpv` answers on the far end of an in-memory mpv IPC connection.
//! - `fake_encoder` stands in for ffmpeg as a real child process.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, WriteHalf};

use crate::event_loop::{Subtitle, SubtitleTrack};
use crate::media::Encoder;
use crate::mpv_stream::MpvStream;

/// A stored primary line `id`, shown from `id` to `id + 1` seconds.
pub(crate) fn line(id: u64) -> Subtitle {
    Subtitle {
        id,
        text: format!("line {id}"),
        sub_start: id as f64,
        sub_end: id as f64 + 1.0,
        track: SubtitleTrack::Primary,
        track_id: None,
        media_path: "test.mkv".into(),
        aid: 1,
        style: String::new(),
        name: String::new(),
    }
}

/// An ASS Dialogue line as mpv reports it in `sub-text/ass-full`.
pub(crate) fn dialogue(start: f64, end: f64, text: &str) -> String {
    let time = |seconds: f64| {
        let cs = (seconds * 100.0).round() as u64;
        format!(
            "{}:{:02}:{:02}.{:02}",
            cs / 360_000,
            cs / 6000 % 60,
            cs / 100 % 60,
            cs % 100
        )
    };
    format!(
        "Dialogue: 0,{},{},Default,,0,0,0,,{text}",
        time(start),
        time(end)
    )
}

/// The smallest JPEG `Captures` accepts: start and end of image markers.
pub(crate) const FRAME: &[u8] = &[0xff, 0xd8, 0xff, 0xd9];

/// The player end of an mpv IPC connection. It records the commands the server sends and
/// answers screenshots by writing `FRAME` to the requested file.
pub(crate) struct FakeMpv {
    writer: Arc<tokio::sync::Mutex<WriteHalf<DuplexStream>>>,
    commands: Arc<Mutex<Vec<Value>>>,
    fail_screenshots: Arc<AtomicBool>,
    /// The track ids mpv gives when asked, by property.
    track_ids: Arc<Mutex<HashMap<String, i64>>>,
}

impl FakeMpv {
    /// The server's end of the connection, and the player.
    pub(crate) fn connect() -> (MpvStream, Self) {
        let (server, player) = tokio::io::duplex(64 * 1024);
        let (reader, writer) = tokio::io::split(player);
        let mpv = Self {
            writer: Arc::new(tokio::sync::Mutex::new(writer)),
            commands: Arc::default(),
            fail_screenshots: Arc::default(),
            track_ids: Arc::default(),
        };
        let track_ids = mpv.track_ids.clone();
        let (writer, commands, fail) = (
            mpv.writer.clone(),
            mpv.commands.clone(),
            mpv.fail_screenshots.clone(),
        );
        tokio::spawn(async move {
            let mut lines = BufReader::new(reader).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(command) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if command["command"][0] == "screenshot-to-file" {
                    let failed = fail.load(Ordering::SeqCst);
                    if !failed {
                        fs::write(command["command"][1].as_str().unwrap(), FRAME).unwrap();
                    }
                    let error = if failed {
                        "error running command"
                    } else {
                        "success"
                    };
                    let reply = json!({"request_id": command["request_id"], "error": error});
                    let mut writer = writer.lock().await;
                    let _ = writer.write_all(format!("{reply}\n").as_bytes()).await;
                }
                if command["command"][0] == "get_property" {
                    let property = command["command"][1].as_str().unwrap();
                    let id = track_ids.lock().unwrap().get(property).copied();
                    let error = if id.is_some() {
                        "success"
                    } else {
                        "property unavailable"
                    };
                    let reply =
                        json!({"request_id": command["request_id"], "error": error, "data": id});
                    let mut writer = writer.lock().await;
                    let _ = writer.write_all(format!("{reply}\n").as_bytes()).await;
                }
                commands.lock().unwrap().push(command);
            }
        });
        (MpvStream::from_io(server), mpv)
    }

    /// Reports an observed property, as `observe_property` id `id`.
    pub(crate) async fn property(&self, id: u64, data: Value) {
        let event = json!({"event": "property-change", "id": id, "name": "", "data": data});
        self.writer
            .lock()
            .await
            .write_all(format!("{event}\n").as_bytes())
            .await
            .unwrap();
    }

    /// The track id mpv gives when asked for `property`.
    pub(crate) fn set_track_id(&self, property: &str, id: i64) {
        self.track_ids.lock().unwrap().insert(property.into(), id);
    }

    /// Shows these primary subtitle events, replacing the ones on screen.
    pub(crate) async fn show(&self, dialogues: &[String]) {
        self.property(1, json!(dialogues.join("\n"))).await;
    }

    pub(crate) fn fail_screenshots(&self, fail: bool) {
        self.fail_screenshots.store(fail, Ordering::SeqCst);
    }

    /// Waits for the server to send a command named `name`.
    pub(crate) async fn command(&self, name: &str) -> Value {
        for _ in 0..200 {
            let found = self
                .commands
                .lock()
                .unwrap()
                .iter()
                .find(|c| c["command"][0] == name)
                .cloned();
            if let Some(command) = found {
                return command;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("mpv never received {name}");
    }

    pub(crate) fn commands(&self) -> Vec<Value> {
        self.commands.lock().unwrap().clone()
    }
}

/// An encoder that fails to start, as if ffmpeg were missing.
pub(crate) fn missing_encoder() -> Encoder {
    Encoder::new("definitely-not-ffmpeg-subtitleminer", Vec::new())
}

/// An encoder that runs this test binary as `fake_encoder_process` instead of ffmpeg. Each
/// run waits `delay`, appends its start time (`-ss`) to `log` if given, then writes
/// `fake <start>` as the output file, or two dialogue lines if that's an `.ass` file.
pub(crate) fn fake_encoder(delay: Duration, log: Option<&Path>) -> Encoder {
    let exe = std::env::current_exe().unwrap();
    let mut leading: Vec<String> = [
        "--ignored",
        "--exact",
        "testing::fake_encoder_process",
        // Everything after this is a test name filter, so ffmpeg's arguments pass through.
        "--",
    ]
    .map(String::from)
    .into();
    leading.push(format!("delay-ms={}", delay.as_millis()));
    if let Some(log) = log {
        leading.push(format!("log={}", log.display()));
    }
    Encoder::new(exe.to_str().unwrap(), leading)
}

#[test]
#[ignore = "run as a child process by fake_encoder"]
fn fake_encoder_process() {
    let args: Vec<String> = std::env::args().collect();
    // Run by hand with --ignored, there are no encoder arguments.
    let Some(split) = args.iter().position(|a| a == "--") else {
        return;
    };
    let args = &args[split + 1..];
    let setting = |key: &str| args.iter().find_map(|a| a.strip_prefix(key));
    let start = args
        .iter()
        .position(|a| a == "-ss")
        .map_or("", |i| args[i + 1].as_str());
    if let Some(log) = setting("log=") {
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(log)
            .unwrap();
        writeln!(file, "{start}").unwrap();
    }
    let delay = setting("delay-ms=").map_or(0, |ms| ms.parse().unwrap());
    std::thread::sleep(Duration::from_millis(delay));
    let output = args.last().unwrap();
    if output.ends_with(".ass") {
        let stream = args.iter().position(|a| a == "-map").unwrap() + 1;
        let lines = [
            dialogue(1.0, 2.0, &format!("line from {}", args[stream])),
            dialogue(3.0, 4.0, "last line"),
        ];
        fs::write(output, lines.join("\n")).unwrap();
        return;
    }
    fs::write(output, format!("fake {start}")).unwrap();
}

#[test]
fn dialogue_uses_mpv_timestamps() {
    assert_eq!(
        dialogue(3725.5, 3727.25, "Hi"),
        "Dialogue: 0,1:02:05.50,1:02:07.25,Default,,0,0,0,,Hi"
    );
}
