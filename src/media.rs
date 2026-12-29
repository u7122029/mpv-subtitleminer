use crate::mpv_capture::{Frame, Mode};
use log::{debug, info, warn};
use serde::Deserialize;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;
use std::{env, fs, path::PathBuf};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use uuid::Uuid;

use crate::event_loop::Subtitle;

const DEFAULT_AUDIO_OFFSET: f64 = 0.25;

static FFMPEG_PATH: OnceLock<String> = OnceLock::new();

pub fn init_ffmpeg_path(path: &str) {
    let resolved = resolve_ffmpeg_path(path);
    if resolved != path {
        debug!("[media] Resolved ffmpeg '{}' -> '{}'", path, resolved);
    }
    FFMPEG_PATH.set(resolved).ok();
}

/// Runs `ffmpeg -version` and returns its version string, or None if ffmpeg can't be run.
/// Reported to the page so its setup checklist can say whether screenshots/audio will work.
pub async fn probe_ffmpeg_version() -> Option<String> {
    let out = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new(ffmpeg())
            .kill_on_drop(true)
            .arg("-version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let first = text.lines().next()?;
    // "ffmpeg version 7.1-essentials_build-www.gyan.dev Copyright ..." -> "7.1-essentials_build-www.gyan.dev"
    Some(
        first
            .strip_prefix("ffmpeg version ")
            .and_then(|rest| rest.split_whitespace().next())
            .unwrap_or(first)
            .to_string(),
    )
}

pub(crate) fn ffmpeg() -> &'static str {
    FFMPEG_PATH.get().map(|s| s.as_str()).unwrap_or("ffmpeg")
}

/// The program that encodes media: the configured ffmpeg, or a stand-in in tests.
pub struct Encoder {
    program: String,
    /// Arguments placed before each plan's own.
    leading: Vec<String>,
}

impl Encoder {
    /// The configured ffmpeg (see `init_ffmpeg_path`).
    pub fn ffmpeg() -> Self {
        Self::new(ffmpeg(), Vec::new())
    }

    pub fn new(program: &str, leading: Vec<String>) -> Self {
        Self {
            program: program.into(),
            leading,
        }
    }
}

fn resolve_ffmpeg_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return "ffmpeg".to_string();
    }

    #[cfg(target_os = "macos")]
    {
        if trimmed == "ffmpeg" {
            for candidate in [
                "/opt/homebrew/bin/ffmpeg",
                "/usr/local/bin/ffmpeg",
                "/usr/bin/ffmpeg",
            ] {
                if fs::metadata(candidate).is_ok() {
                    return candidate.to_string();
                }
            }
        }
    }

    trimmed.to_string()
}

pub(crate) fn temp_path(prefix: &str, ext: &str) -> PathBuf {
    env::temp_dir().join(format!("{}_{}.{}", prefix, Uuid::new_v4(), ext))
}

// Prefix the bytes as they are read so even a large animation needs no
// second buffer for WebSocket framing. Legacy clients still get raw bytes
// here for the JSON encoder.
pub async fn read_media(
    path: &std::path::Path,
    binary_id: Option<u64>,
) -> Result<Vec<u8>, &'static str> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|_| "missing media output")?;
    let len = file
        .metadata()
        .await
        .map_err(|_| "cannot inspect media output")?
        .len();
    // One spare byte lets read_to_end check EOF without growing the buffer.
    let capacity = usize::try_from(len)
        .ok()
        .and_then(|n| n.checked_add(9))
        .ok_or("media too large")?;
    let mut data = Vec::new();
    data.try_reserve_exact(capacity)
        .map_err(|_| "media too large")?;
    if let Some(id) = binary_id {
        data.extend_from_slice(&id.to_be_bytes());
    }
    let read = file
        .read_to_end(&mut data)
        .await
        .map_err(|_| "cannot read media output")?;
    if read == 0 {
        return Err("empty media output");
    }
    Ok(data)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct ImageConfig {
    pub format: String,
    pub quality: i32,
    pub is_animated: bool,
    pub size: Option<String>,
    pub advanced_args: Option<String>,
    pub mpv: Option<Mode>,
}

impl Default for ImageConfig {
    fn default() -> Self {
        Self {
            format: "jpeg".to_string(),
            quality: 5,
            is_animated: false,
            size: None,
            advanced_args: None,
            mpv: None,
        }
    }
}

// Quotes group arguments. Preserve path separators and ffmpeg filter escapes.
fn advanced_args(input: &str) -> Result<Vec<String>, &'static str> {
    let mut args = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    let mut started = false;
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if quote.is_none() && c.is_whitespace() {
            if started {
                args.push(std::mem::take(&mut word));
                started = false;
            }
            continue;
        }
        started = true;
        if quote == Some(c) {
            quote = None;
        } else if quote.is_none() && matches!(c, '"' | '\'') {
            quote = Some(c);
        } else if c == '\\' && quote != Some('\'') && chars.peek() == Some(&'"') {
            word.push(chars.next().unwrap());
        } else {
            word.push(c);
        }
    }
    if quote.is_some() {
        return Err("unclosed quote in advanced ffmpeg arguments");
    }
    if started {
        args.push(word);
    }
    Ok(args)
}

impl ImageConfig {
    pub fn get_extension(&self) -> &str {
        let fmt = self.format.trim_start_matches('.');
        if fmt.is_empty() {
            return "jpg";
        }
        match fmt {
            "jpeg" | "jpg" => "jpg",
            "avif" | "avif_animated" => "avif",
            "webp" | "webp_animated" => "webp",
            other => other,
        }
    }

    pub fn apply_to_args(
        &self,
        args: &mut Vec<String>,
        sub: &Subtitle,
    ) -> Result<(), &'static str> {
        if let Some(advanced) = &self.advanced_args {
            if self.is_animated {
                args.extend(["-t".into(), format!("{:.3}", sub.sub_end - sub.sub_start)]);
            } else {
                args.extend(["-vframes".into(), "1".into()]);
            }
            args.extend(advanced_args(advanced)?);
            return Ok(());
        }

        if self.is_animated {
            args.extend(["-t".into(), format!("{:.3}", sub.sub_end - sub.sub_start)]);
        } else {
            args.extend(["-vframes".into(), "1".into()]);
        }

        if let Some(size) = &self.size
            && !size.trim().is_empty()
        {
            args.extend(["-vf".into(), format!("scale={}", size)]);
        }

        match self.format.as_str() {
            "jpeg" | "jpg" => {
                args.extend([
                    "-c:v".into(),
                    "mjpeg".into(),
                    "-q:v".into(),
                    format!("{}", self.quality.clamp(1, 31)),
                ]);
            }
            "avif" => {
                args.extend([
                    "-c:v".into(),
                    "libaom-av1".into(),
                    "-crf".into(),
                    format!("{}", self.quality.clamp(0, 63)),
                    "-cpu-used".into(),
                    "8".into(),
                    "-pix_fmt".into(),
                    "yuv420p".into(),
                ]);
                if !self.is_animated {
                    args.extend(["-still-picture".into(), "1".into()]);
                }
            }
            _ => {
                args.extend([
                    "-c:v".into(),
                    "libwebp".into(),
                    "-quality".into(),
                    format!("{}", self.quality.clamp(0, 100)),
                ]);
                if self.is_animated {
                    args.extend(["-loop".into(), "0".into()]);
                }
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct AudioConfig {
    pub format: String,
    pub quality: i32,
    pub filters: Option<String>,
    pub normalize: bool,
    pub fade_in_ms: u32,
    pub fade_out_ms: u32,
    pub advanced_args: Option<String>,
}

impl Default for AudioConfig {
    fn default() -> Self {
        Self {
            format: "mp3".to_string(),
            quality: 128,
            filters: None,
            normalize: false,
            fade_in_ms: 5,
            fade_out_ms: 0,
            advanced_args: None,
        }
    }
}

impl AudioConfig {
    pub fn get_extension(&self) -> &str {
        let fmt = self.format.trim_start_matches('.');
        if fmt.is_empty() {
            return "mp3";
        }
        match fmt {
            "mp3" => "mp3",
            "opus" => "opus",
            other => other,
        }
    }

    pub fn apply_to_args(&self, args: &mut Vec<String>, duration: f64) -> Result<(), &'static str> {
        if let Some(advanced) = &self.advanced_args {
            args.extend(advanced_args(advanced)?);
            return Ok(());
        }

        if self.format == "mp3" {
            args.extend([
                "-c:a".into(),
                "libmp3lame".into(),
                "-b:a".into(),
                format!("{}k", self.quality.clamp(8, 320)),
            ]);
        } else {
            args.extend([
                "-c:a".into(),
                "libopus".into(),
                "-b:a".into(),
                format!("{}k", self.quality.clamp(8, 512)),
            ]);
        }

        let mut filters = Vec::new();
        if self.normalize {
            // Limit the input to this clip before loudnorm buffers samples.
            filters.push(format!("atrim=duration={duration:.6}"));
            filters.push("loudnorm=I=-16:TP=-1.5:LRA=11".into());
            filters.push("aresample=48000".into());
        }
        let fade = |ms: u32| (ms.min(5000) as f64 / 1000.0).min(duration / 2.0);
        if self.fade_in_ms > 0 {
            filters.push(format!("afade=t=in:d={:.6}", fade(self.fade_in_ms)));
        }
        if self.fade_out_ms > 0 {
            let len = fade(self.fade_out_ms);
            filters.push(format!("afade=t=out:st={:.6}:d={len:.6}", duration - len));
        }
        if let Some(f) = &self.filters
            && !f.trim().is_empty()
        {
            filters.push(f.clone());
        }
        if !filters.is_empty() {
            args.extend(["-af".into(), filters.join(",")]);
        }
        Ok(())
    }
}

/// A temporary output file, removed when dropped: after it's read, or when the job that
/// would write it is abandoned.
pub(crate) struct TempFile(pub(crate) PathBuf);

impl TempFile {
    pub(crate) fn new(prefix: &str, ext: &str) -> Self {
        Self(temp_path(prefix, ext))
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// What a media request will produce, worked out without touching the disk or a player:
/// the ffmpeg arguments (all but the output file), the output's extension, and the frame
/// mpv could capture instead (see `capture`).
#[derive(Debug, Clone)]
pub struct MediaPlan {
    args: Vec<String>,
    extension: String,
    prefix: &'static str,
    frame: Option<Frame>,
}

impl MediaPlan {
    pub fn thumbnail(sub: &Subtitle, config: Option<ImageConfig>) -> Result<Self, &'static str> {
        let config = config.unwrap_or_default();
        let is_animated = config.is_animated;

        let ext = config.get_extension();
        let mid_time = (sub.sub_start + sub.sub_end) / 2.0;

        debug!(
            "[media] Thumbnail ({}) at {:.3} from {}",
            config.format, mid_time, sub.media_path
        );

        let ss = if is_animated { sub.sub_start } else { mid_time };

        let mut args = vec![
            "-ss".into(),
            format!("{:.3}", ss),
            "-i".into(),
            sub.media_path.clone(),
        ];

        config.apply_to_args(&mut args, sub)?;

        let frame = config
            .mpv
            .filter(|_| !is_animated && ext == "jpg" && config.advanced_args.is_none())
            .map(|mode| Frame {
                id: sub.id,
                start: sub.sub_start,
                end: sub.sub_end,
                mode,
            });
        Ok(Self {
            args,
            extension: ext.to_string(),
            prefix: "thumb",
            frame,
        })
    }

    pub fn audio(
        sub: &Subtitle,
        offset_start: Option<f64>,
        offset_end: Option<f64>,
        config: Option<AudioConfig>,
    ) -> Result<Self, &'static str> {
        Self::audio_range(
            sub.sub_start,
            sub.sub_end,
            &sub.media_path,
            sub.aid,
            offset_start,
            offset_end,
            config,
        )
    }

    pub fn audio_range(
        sub_start: f64,
        sub_end: f64,
        media_path: &str,
        aid: i64,
        offset_start: Option<f64>,
        offset_end: Option<f64>,
        config: Option<AudioConfig>,
    ) -> Result<Self, &'static str> {
        let config = config.unwrap_or_default();
        let ext = config.get_extension();
        let start_offset = offset_start.unwrap_or(DEFAULT_AUDIO_OFFSET);
        let end_offset = offset_end.unwrap_or(DEFAULT_AUDIO_OFFSET);
        let start = (sub_start - start_offset).max(0.0);
        let duration = sub_end + end_offset - start;
        if !start.is_finite() || sub_end <= sub_start || !(0.001..=600.0).contains(&duration) {
            return Err("audio length must be between 1 ms and 10 minutes after padding");
        }

        debug!(
            "[media] Audio ({}) {:.3}-{:.3} from {}",
            config.format,
            start,
            start + duration,
            media_path
        );

        let mut args = vec![
            "-ss".into(),
            format!("{:.3}", start),
            "-i".into(),
            media_path.to_string(),
            "-t".into(),
            format!("{:.3}", duration),
            "-map".into(),
            format!("0:a:{}", (aid - 1).max(0)),
            "-vn".into(),
        ];

        config.apply_to_args(&mut args, duration)?;

        Ok(Self {
            args,
            extension: ext.to_string(),
            prefix: "audio",
            frame: None,
        })
    }

    /// One subtitle stream of `input` (such as `0:2`), converted to ASS.
    pub fn subtitles(input: &str, stream: &str) -> Self {
        Self {
            args: ["-i", input, "-map", stream, "-c:s", "ass"]
                .map(String::from)
                .into(),
            extension: "ass".into(),
            prefix: "subs",
            frame: None,
        }
    }

    /// The frame mpv can capture instead of running ffmpeg, if the page asked for that and
    /// the output is a plain still JPEG (which is what mpv's screenshots are). The caller
    /// still checks the frame is on screen, and falls back to `execute` if capturing fails.
    pub fn capture(&self) -> Option<&Frame> {
        self.frame.as_ref()
    }

    /// Runs the encoder, returning the file, prefixed with `binary_id` if given.
    pub async fn execute(
        &self,
        encoder: &Encoder,
        binary_id: Option<u64>,
    ) -> Result<Vec<u8>, &'static str> {
        let output = TempFile::new(self.prefix, &self.extension);
        self.run(encoder, Duration::from_secs(180), &output, binary_id)
            .await
    }

    async fn run(
        &self,
        encoder: &Encoder,
        limit: Duration,
        output: &TempFile,
        binary_id: Option<u64>,
    ) -> Result<Vec<u8>, &'static str> {
        let mut args = self.args.clone();
        args.extend(["-y".into(), output.0.display().to_string()]);
        info!("[media] Running: {} {}", encoder.program, args.join(" "));
        let result = tokio::time::timeout(
            limit,
            Command::new(&encoder.program)
                .args(&encoder.leading)
                .args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| "ffmpeg timed out")?
        .map_err(|e| {
            warn!("[media] ffmpeg failed to start: {}", e);
            "could not run ffmpeg"
        })?;
        if !result.status.success() {
            let stderr = String::from_utf8_lossy(&result.stderr);
            warn!(
                "[media] ffmpeg failed ({}): {}",
                result.status,
                stderr.lines().last().unwrap_or("")
            );
            return Err("ffmpeg failed to encode the clip");
        }
        read_media(&output.0, binary_id).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoted_filters_and_paths() {
        assert_eq!(
            advanced_args(r#"-af "volume=2, aresample=48000" -i 'C:\My Music\a.wav' """#).unwrap(),
            [
                "-af",
                "volume=2, aresample=48000",
                "-i",
                r"C:\My Music\a.wav",
                ""
            ]
        );
        assert!(advanced_args("-vf 'broken").is_err());
    }

    #[test]
    fn audio_filters_follow_padded_duration_and_fit_short_clips() {
        let config = AudioConfig {
            normalize: true,
            fade_in_ms: 100,
            fade_out_ms: 200,
            ..Default::default()
        };
        let plan =
            MediaPlan::audio_range(0.05, 0.2, "file", 1, Some(0.25), Some(0.1), Some(config))
                .unwrap();
        let filters = plan
            .args
            .iter()
            .find(|arg| arg.contains("loudnorm"))
            .unwrap();
        assert!(filters.contains("atrim=duration=0.300000"));
        assert!(filters.ends_with("afade=t=in:d=0.100000,afade=t=out:st=0.150000:d=0.150000"));
        let mut args = vec![];
        AudioConfig {
            fade_in_ms: 0,
            ..Default::default()
        }
        .apply_to_args(&mut args, 1.0)
        .unwrap();
        assert!(!args.iter().any(|arg| arg == "-af"));
    }

    #[test]
    fn audio_padding_is_clamped_at_zero() {
        let clip = |start, end, left, right| {
            MediaPlan::audio_range(start, end, "file", 1, Some(left), Some(right), None)
        };
        let plan = clip(0.1, 2.0, 0.5, 0.25).unwrap();
        assert_eq!(plan.args[1], "0.000");
        assert_eq!(plan.args[5], "2.250");
        assert_eq!(clip(0.0, 2.0, -0.25, -0.5).unwrap().args[5], "1.250");
        assert!(clip(0.0, 1.0, -1.0, 0.0).is_err());
        assert!(clip(0.0, 601.0, 0.0, 0.0).is_err());
    }

    #[test]
    fn audio_picks_the_selected_track_and_never_captures() {
        let plan = MediaPlan::audio_range(1.0, 2.0, "film.mkv", 3, None, None, None).unwrap();
        assert_eq!(plan.args[7], "0:a:2");
        assert_eq!(plan.extension, "mp3");
        assert!(plan.capture().is_none());
    }

    #[test]
    fn only_plain_still_jpegs_can_be_captured_by_mpv() {
        let sub = Subtitle {
            sub_start: 10.0,
            sub_end: 12.0,
            ..crate::testing::line(4)
        };
        let plan = |config: &str| {
            MediaPlan::thumbnail(&sub, Some(serde_json::from_str(config).unwrap())).unwrap()
        };
        let still = plan(r#"{"mpv":"video"}"#);
        let frame = still.capture().unwrap();
        assert_eq!((frame.id, frame.start, frame.end), (4, 10.0, 12.0));
        // ffmpeg's fallback seeks to the middle of the line.
        assert_eq!(still.args[1], "11.000");
        for config in [
            r#"{}"#,
            r#"{"mpv":"video","is_animated":true}"#,
            r#"{"mpv":"video","format":"webp"}"#,
            r#"{"mpv":"video","advanced_args":"-q:v 3"}"#,
        ] {
            assert!(plan(config).capture().is_none(), "{config}");
        }
        assert_eq!(plan(r#"{"is_animated":true}"#).args[1], "10.000");
    }

    #[tokio::test]
    async fn timed_out_encoder_removes_partial_file() {
        let output = TempFile::new("partial", "mp3");
        let path = output.0.clone();
        fs::write(&path, b"partial").unwrap();
        let plan = MediaPlan::audio_range(1.0, 2.0, "film.mkv", 1, None, None, None).unwrap();
        let encoder = crate::testing::fake_encoder(Duration::from_secs(10), None);
        let result = plan
            .run(&encoder, Duration::from_millis(150), &output, None)
            .await;
        assert_eq!(result, Err("ffmpeg timed out"));
        drop(output);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn a_missing_encoder_is_an_error_not_a_hang() {
        let plan = MediaPlan::audio_range(1.0, 2.0, "film.mkv", 1, None, None, None).unwrap();
        assert_eq!(
            plan.execute(&crate::testing::missing_encoder(), None).await,
            Err("could not run ffmpeg")
        );
    }
}
