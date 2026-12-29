mod anki_window;
mod event_loop;
mod http_page;
mod media;
mod mpv_capture;
mod mpv_commands;
mod mpv_stream;
mod self_update;
#[cfg(test)]
mod testing;

use clap::Parser;
use event_loop::{ServerInfo, run_server};
use std::path::PathBuf;

#[derive(Parser, Debug)]
#[command(version, about, long_about = None)]
struct Args {
    /// Path to the mpv IPC socket
    #[cfg_attr(unix, arg(default_value = "/tmp/mpv-socket"))]
    #[cfg_attr(windows, arg(default_value = r"\\.\pipe\mpv-socket"))]
    socket_path: String,

    /// WebSocket server port
    #[arg(default_value_t = 61777)]
    port: u16,

    /// Path to ffmpeg binary
    #[arg(default_value = "ffmpeg")]
    ffmpeg_path: String,

    /// Validate that the IPC socket belongs to this mpv PID
    #[arg(long)]
    expected_mpv_pid: Option<u32>,

    /// The web page to serve at http://127.0.0.1:<port>/ (default: index.html next to
    /// this binary)
    #[arg(long)]
    page_path: Option<PathBuf>,

    /// Once listening, send `script-message subtitleminer-ready <token> <port>` to mpv, so
    /// the mpv script knows this launch attempt is ready for the page to be opened
    #[arg(long)]
    ready_token: Option<String>,

    /// Whether the running mpv script still matches the installed one: "current" or
    /// "outdated" (an update replaced it, and mpv has to be restarted to load it)
    #[arg(long)]
    script_state: Option<String>,
}

/// Whether mpv is still running a script from before an update. Scripts up to v0.11.0 send a
/// ready token but no state. With neither, the server was started by hand.
fn script_outdated(script_state: Option<&str>, ready_token: Option<&str>) -> bool {
    match script_state {
        Some(state) => state == "outdated",
        None => ready_token.is_some(),
    }
}

#[tokio::main]
async fn main() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    let args = Args::parse();

    media::init_ffmpeg_path(&args.ffmpeg_path);
    log::info!("Using ffmpeg: {}", args.ffmpeg_path);

    let ffmpeg_version = media::probe_ffmpeg_version().await;
    match &ffmpeg_version {
        Some(v) => log::info!("ffmpeg version {}", v),
        None => log::warn!("ffmpeg could not be run; screenshots and audio won't work"),
    }

    let page_path = args.page_path.unwrap_or_else(|| {
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|dir| dir.join("index.html")))
            .unwrap_or_else(|| PathBuf::from("index.html"))
    });
    let install_dir = self_update::install_dir();
    match &install_dir {
        Some(dir) => log::info!("Installed in {} (the page can update it)", dir.display()),
        None => log::info!("Not in an installed mpv config folder; updates from the page are off"),
    }
    let script_outdated =
        script_outdated(args.script_state.as_deref(), args.ready_token.as_deref());
    if script_outdated {
        log::warn!(
            "mpv is running an older mpv-subtitleminer script; restart mpv to load the new one"
        );
    }
    let info = ServerInfo {
        page_path,
        ffmpeg_version,
        install_dir,
        script_outdated,
    };

    if let Err(e) = run_server(
        &args.socket_path,
        args.port,
        args.expected_mpv_pid,
        args.ready_token.as_deref(),
        info,
    )
    .await
    {
        eprintln!("Error: {}", e);
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::script_outdated;

    #[test]
    fn only_a_replaced_or_older_script_is_outdated() {
        assert!(script_outdated(Some("outdated"), Some("token")));
        assert!(script_outdated(None, Some("token")));
        assert!(!script_outdated(Some("current"), Some("token")));
        assert!(!script_outdated(None, None));
    }
}
