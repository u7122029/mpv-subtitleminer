// The whole subtitle track of the playing file, read with ffmpeg rather than line by line
// as mpv shows it, so a page can mine an episode without playing it.

use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::{Mutex, RwLock};
use tokio::time::{Duration, timeout};

use log::info;

use super::SharedState;
use super::ass::parse_ass_dialogue;
use super::history::{Subtitle, SubtitleTrack};
use super::player::{Sources, TrackSource};
use super::scheduler::SharedPriority;
use crate::media::{Encoder, MediaPlan};

/// Transcript line ids start here, so they never meet the ids of lines seen in playback.
/// Still exact as a JavaScript number.
pub(super) const TRANSCRIPT_BASE: u64 = 1 << 40;

/// Subtitle formats that are pictures, with no text to read.
pub(super) const IMAGE_CODECS: [&str; 4] =
    ["hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub"];

/// What a transcript was read from. The same request again reuses it.
#[derive(Clone, PartialEq)]
struct Origin {
    path: String,
    sources: Sources,
}

struct Read {
    origin: Origin,
    /// Why the translation track is missing, if it was selected but couldn't be read.
    warning: Option<String>,
}

/// The latest transcript. It outlives a change of file, so cards still being made from it
/// can finish, and is replaced by the next one.
pub(super) struct Transcripts {
    rows: RwLock<BTreeMap<u64, Subtitle>>,
    /// Held while reading, so two pages asking at once share the work.
    latest: Mutex<Option<Read>>,
    next_id: AtomicU64,
}

impl Transcripts {
    pub(super) fn new() -> Self {
        Self {
            rows: RwLock::new(BTreeMap::new()),
            latest: Mutex::new(None),
            next_id: AtomicU64::new(TRANSCRIPT_BASE),
        }
    }

    pub(super) fn rows(&self) -> &RwLock<BTreeMap<u64, Subtitle>> {
        &self.rows
    }
}

pub(super) struct Transcript {
    pub(super) rows: Vec<Subtitle>,
    pub(super) warning: Option<String>,
}

/// The file and stream to read `source` from.
fn locate(source: &TrackSource, media_path: &str) -> Result<(String, String), &'static str> {
    if IMAGE_CODECS.contains(&source.codec.as_str()) {
        return Err("this subtitle track is made of pictures, so it has no text to read");
    }
    match (&source.file, source.ff_index) {
        (Some(file), index) => Ok((file.clone(), format!("0:{}", index.unwrap_or(0)))),
        (None, Some(index)) => Ok((media_path.to_string(), format!("0:{index}"))),
        (None, None) => Err("mpv didn't say where this subtitle track is stored"),
    }
}

async fn read_track(
    encoder: &Encoder,
    source: &TrackSource,
    media_path: &str,
) -> Result<String, &'static str> {
    let (input, stream) = locate(source, media_path)?;
    let bytes = MediaPlan::subtitles(&input, &stream)
        .execute(encoder, None)
        .await
        .map_err(|reason| match reason {
            "ffmpeg failed to encode the clip" | "empty media output" => {
                "ffmpeg couldn't read this subtitle track"
            }
            other => other,
        })?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The Dialogue lines of an ASS file, with their columns in the order mpv uses. A file can
/// declare its own order, and old versions of ffmpeg leave columns out.
fn dialogue_lines(ass: &str) -> Vec<String> {
    const COLUMNS: [&str; 10] = [
        "Layer", "Start", "End", "Style", "Name", "MarginL", "MarginR", "MarginV", "Effect", "Text",
    ];
    let mut declared: Vec<&str> = COLUMNS.into();
    let mut in_events = false;
    let mut lines = Vec::new();
    for line in ass.lines() {
        if line.starts_with('[') {
            in_events = line.trim() == "[Events]";
        } else if let Some(format) = line.strip_prefix("Format:").filter(|_| in_events) {
            declared = format.split(',').map(str::trim).collect();
        } else if let Some(event) = line.strip_prefix("Dialogue:") {
            // Text comes last and may hold commas itself.
            let values: Vec<_> = event.trim_start().splitn(declared.len(), ',').collect();
            let columns = COLUMNS.map(|name| {
                let at = declared.iter().position(|d| d.eq_ignore_ascii_case(name));
                let missing = if name == "Layer" { "0" } else { "" };
                at.and_then(|i| values.get(i)).copied().unwrap_or(missing)
            });
            lines.push(columns.join(","));
        }
    }
    lines
}

/// The lines of an ASS file in time order. Styled subtitles repeat an event once per
/// layer, so exact repeats are dropped.
fn parse_track(
    ass: &str,
    track: SubtitleTrack,
    delay: f64,
    media_path: &str,
    aid: i64,
) -> Vec<Subtitle> {
    let mut seen = HashSet::new();
    let lines = dialogue_lines(ass);
    let mut rows: Vec<_> = lines
        .iter()
        .filter_map(|line| parse_ass_dialogue(line))
        .filter(|(start, end, _, _, text)| end > start && !text.trim().is_empty())
        .filter(|(start, end, style, name, text)| {
            seen.insert((
                (start * 100.0).round() as i64,
                (end * 100.0).round() as i64,
                style.to_string(),
                name.to_string(),
                text.clone(),
            ))
        })
        .map(|(start, end, style, name, text)| Subtitle {
            id: 0,
            text,
            sub_start: start + delay,
            sub_end: end + delay,
            media_path: media_path.to_string(),
            aid,
            track,
            track_id: None,
            style: style.to_string(),
            name: name.to_string(),
        })
        .collect();
    rows.sort_by(|a, b| a.sub_start.total_cmp(&b.sub_start));
    rows
}

/// Reads the selected primary and secondary tracks in full.
pub(super) async fn read_transcript(state: &SharedState) -> Result<Transcript, &'static str> {
    let transcripts = &state.transcripts;
    let mut latest = transcripts.latest.lock().await;
    let path = state
        .player
        .media_path
        .read()
        .await
        .clone()
        .ok_or("no video is loaded")?;
    let sources = state.player.sources.read().await.clone();
    let origin = Origin { path, sources };

    if let Some(read) = latest.as_ref().filter(|read| read.origin == origin) {
        return Ok(Transcript {
            rows: transcripts.rows.read().await.values().cloned().collect(),
            warning: read.warning.clone(),
        });
    }

    let Origin { path, sources } = &origin;
    let primary = sources
        .primary
        .as_ref()
        .ok_or("select a subtitle track in mpv first")?;
    // Finding a track inside a video reads the whole file, so take one of the media slots.
    let _slot = timeout(
        Duration::from_secs(30),
        state
            .media
            .scheduler
            .acquire(&SharedPriority::new(Default::default())),
    )
    .await
    .map_err(|_| "media queue timed out")?;
    let encoder = state.media.encoder();
    let (first, second) = tokio::join!(read_track(encoder, primary, path), async {
        match &sources.secondary {
            Some(source) => read_track(encoder, source, path).await.map(Some),
            None => Ok(None),
        }
    });

    let mut rows = parse_track(
        &first?,
        SubtitleTrack::Primary,
        sources.sub_delay,
        path,
        sources.aid,
    );
    if rows.is_empty() {
        return Err("this subtitle track has no text lines");
    }
    let warning = match second {
        Ok(Some(ass)) => {
            rows.extend(parse_track(
                &ass,
                SubtitleTrack::Secondary,
                sources.secondary_sub_delay,
                path,
                sources.aid,
            ));
            None
        }
        Ok(None) => None,
        Err(reason) => Some(reason.to_string()),
    };
    let first_id = transcripts
        .next_id
        .fetch_add(rows.len() as u64, Ordering::SeqCst);
    for (id, row) in (first_id..).zip(&mut rows) {
        row.id = id;
    }
    info!("[transcript] Read {} lines from {}", rows.len(), path);
    *transcripts.rows.write().await = rows.iter().map(|row| (row.id, row.clone())).collect();
    *latest = Some(Read {
        origin,
        warning: warning.clone(),
    });
    Ok(Transcript { rows, warning })
}

#[cfg(test)]
mod tests {
    use super::super::test_state_with;
    use super::*;
    use crate::mpv_commands::CommandQueue;
    use crate::testing::{dialogue, fake_encoder, missing_encoder};
    use std::sync::Arc;

    fn source(codec: &str, ff_index: Option<i64>, file: Option<&str>) -> TrackSource {
        TrackSource {
            codec: codec.into(),
            ff_index,
            file: file.map(Into::into),
        }
    }

    #[test]
    fn tracks_are_read_from_the_video_or_their_own_file() {
        assert_eq!(
            locate(&source("ass", Some(3), None), "film.mkv"),
            Ok(("film.mkv".into(), "0:3".into()))
        );
        assert_eq!(
            locate(&source("subrip", None, Some("film.ja.srt")), "film.mkv"),
            Ok(("film.ja.srt".into(), "0:0".into()))
        );
        assert!(locate(&source("ass", None, None), "film.mkv").is_err());
        assert!(locate(&source("hdmv_pgs_subtitle", Some(3), None), "film.mkv").is_err());
    }

    #[test]
    fn lines_are_sorted_shifted_and_deduplicated() {
        let ass = [
            "[Events]".to_string(),
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
                .into(),
            dialogue(5.0, 6.0, "second"),
            dialogue(1.0, 2.0, r"{\i1}first\Nline"),
            dialogue(1.0, 2.0, r"{\blur3}first\Nline"),
            dialogue(3.0, 4.0, r"{\p1}m 0 0 l 1 1"),
        ]
        .join("\r\n");
        let rows = parse_track(&ass, SubtitleTrack::Primary, 0.5, "film.mkv", 2);
        let shown: Vec<_> = rows
            .iter()
            .map(|r| (r.sub_start, r.text.as_str()))
            .collect();
        assert_eq!(shown, [(1.5, "first\nline"), (5.5, "second")]);
        assert_eq!((rows[0].aid, rows[0].style.as_str()), (2, "Default"));
    }

    #[test]
    fn columns_follow_the_files_own_format() {
        let ass = "[V4+ Styles]\nFormat: Name, Fontname\n[Events]\n\
                   Format: Layer, Start, End, Style, Text\n\
                   Dialogue: 0,0:00:01.00,0:00:03.00,Default,Wait, stop!\n";
        let rows = parse_track(ass, SubtitleTrack::Primary, 0.0, "film.mkv", 1);
        assert_eq!(rows.len(), 1);
        assert_eq!(
            (rows[0].sub_end, rows[0].text.as_str()),
            (3.0, "Wait, stop!")
        );
        assert_eq!(
            (rows[0].style.as_str(), rows[0].name.as_str()),
            ("Default", "")
        );
    }

    #[tokio::test]
    async fn a_transcript_is_read_once_and_survives_a_change_of_file() {
        let state = test_state_with(
            Arc::new(CommandQueue::new()),
            fake_encoder(Duration::ZERO, None),
        );
        let error = |result: Result<Transcript, _>| result.err().unwrap();
        assert_eq!(error(read_transcript(&state).await), "no video is loaded");
        *state.player.media_path.write().await = Some("film.mkv".into());
        assert_eq!(
            error(read_transcript(&state).await),
            "select a subtitle track in mpv first"
        );
        {
            let mut sources = state.player.sources.write().await;
            sources.primary = Some(source("ass", Some(2), None));
            sources.secondary = Some(source("hdmv_pgs_subtitle", Some(3), None));
        }
        let read = read_transcript(&state).await.unwrap();
        assert_eq!(read.rows.len(), 2);
        assert_eq!(read.rows[0].id, TRANSCRIPT_BASE);
        assert_eq!(read.rows[0].text, "line from 0:2");
        assert!(read.warning.unwrap().contains("pictures"));

        let again = read_transcript(&state).await.unwrap();
        assert_eq!(again.rows[0].id, TRANSCRIPT_BASE);

        *state.player.media_path.write().await = Some("next.mkv".into());
        assert_eq!(state.transcripts.rows().read().await.len(), 2);
        let next = read_transcript(&state).await.unwrap();
        assert_eq!(next.rows[0].id, TRANSCRIPT_BASE + 2);
    }

    #[tokio::test]
    async fn a_missing_encoder_is_reported() {
        let state = test_state_with(Arc::new(CommandQueue::new()), missing_encoder());
        *state.player.media_path.write().await = Some("film.mkv".into());
        state.player.sources.write().await.primary = Some(source("ass", Some(2), None));
        assert_eq!(
            read_transcript(&state).await.err(),
            Some("could not run ffmpeg")
        );
    }
}
