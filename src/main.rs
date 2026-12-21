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
    let info = ServerInfo {
        page_path,
        ffmpeg_version,
        install_dir,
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
