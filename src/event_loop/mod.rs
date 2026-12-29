// The server's event loop: one task follows mpv (`player`), and each connection is either
// a browser loading the page over HTTP or a page's WebSocket (`client`).
//
//   ass            parsing mpv's `sub-text/ass-full` Dialogue lines
//   history        subtitle lines: de-duplication, eviction, replay
//   player         mpv's IPC: playing file, tracks, playback, new lines
//   protocol       requests from the page and messages to it
//   client         one page's connection and its requests
//   media_dispatch thumbnails and audio: admission, capture or ffmpeg, replies
//   scheduler      which media job gets an encoding slot next
//   transcript     the whole subtitle track, read with ffmpeg for episode mining
//   mining         mpv's mining hotkey, routed to the page that mines
//   updates        installing a release from the page

mod ass;
mod client;
#[cfg(test)]
mod end_to_end;
mod history;
mod media_dispatch;
mod mining;
mod player;
mod protocol;
mod scheduler;
mod transcript;
mod updates;

use log::{debug, error, info};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::broadcast;

pub use history::Subtitle;
#[cfg(test)]
pub use history::SubtitleTrack;

use crate::mpv_commands::CommandQueue;
use crate::mpv_stream::MpvStream;
use history::History;
use media_dispatch::MediaDispatch;
use mining::Mining;
use player::{PlayerState, SubtitleEvent};
use transcript::Transcripts;
use updates::Updates;

#[derive(Clone)]
pub struct ServerInfo {
    /// The page served over HTTP on the WebSocket port (see `http_page`).
    pub page_path: PathBuf,
    /// `ffmpeg -version`'s version string, or None if ffmpeg couldn't be run.
    pub ffmpeg_version: Option<String>,
    /// The mpv config folder the installer put this server in; None turns off updating
    /// from the page (see `self_update`).
    pub install_dir: Option<std::path::PathBuf>,
    /// mpv is running an older script than the installed one, so it needs a restart.
    pub script_outdated: bool,
}

struct SharedState {
    /// Changes each time the server starts, so a page can tell its ids are from an
    /// earlier run.
    session_id: String,
    history: History,
    transcripts: Transcripts,
    player: PlayerState,
    media: MediaDispatch,
    mining: Mining,
    updates: Updates,
    /// Raw IPC command lines for mpv (e.g. seeks from the page), written by `handle_mpv`.
    mpv_commands: Arc<CommandQueue>,
    /// Sent to each client on connect (`server_info`), for the page's setup checklist and
    /// update notice.
    info: ServerInfo,
}

impl SharedState {
    fn new(mpv_commands: Arc<CommandQueue>, info: ServerInfo, media: MediaDispatch) -> Arc<Self> {
        Arc::new(Self {
            session_id: uuid::Uuid::new_v4().to_string(),
            history: History::new(),
            transcripts: Transcripts::new(),
            player: PlayerState::new(),
            media,
            mining: Mining::new(),
            updates: Updates::new(),
            mpv_commands,
            info,
        })
    }
}

/// Server state for tests. Encoding fails as if ffmpeg were missing.
#[cfg(test)]
fn test_state(commands: Arc<CommandQueue>) -> Arc<SharedState> {
    test_state_with(commands, crate::testing::missing_encoder())
}

#[cfg(test)]
fn test_state_with(
    commands: Arc<CommandQueue>,
    encoder: crate::media::Encoder,
) -> Arc<SharedState> {
    SharedState::new(
        commands,
        ServerInfo {
            page_path: PathBuf::new(),
            ffmpeg_version: None,
            install_dir: None,
            script_outdated: false,
        },
        MediaDispatch::new(encoder),
    )
}

pub async fn run_server(
    socket_path: &str,
    port: u16,
    expected_mpv_pid: Option<u32>,
    ready_token: Option<&str>,
    info: ServerInfo,
) -> std::io::Result<()> {
    let mut mpv = MpvStream::connect(socket_path).await?;
    if let Some(expected) = expected_mpv_pid {
        let actual = player::get_mpv_pid(&mut mpv).await?;
        if actual != expected {
            return Err(std::io::Error::other(format!(
                "MPV_IPC_PID_MISMATCH expected={} actual={} socket={}",
                expected, actual, socket_path
            )));
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    let bound_port = listener.local_addr().map_or(port, |a| a.port());

    println!("WebSocket server listening on 127.0.0.1:{}", bound_port);
    // Tell the mpv script's launch attempt that the page can now be opened. This process's
    // stdout only reaches the script once it exits, so this goes over mpv's IPC instead.
    if let Some(token) = ready_token {
        mpv.write_all(player::ready_message(token, bound_port).as_bytes())
            .await?;
    }

    let mpv_commands = Arc::new(CommandQueue::new());
    info!("Serving the page from {}", info.page_path.display());
    let state = SharedState::new(
        mpv_commands.clone(),
        info,
        MediaDispatch::new(crate::media::Encoder::ffmpeg()),
    );
    let (subtitle_tx, _) = broadcast::channel::<SubtitleEvent>(64);

    let mpv_state = state.clone();
    let mpv_tx = subtitle_tx.clone();
    tokio::spawn(async move {
        if let Err(e) = player::handle_mpv(mpv, mpv_state, mpv_tx, mpv_commands).await {
            error!("MPV handler error: {}", e);
        }
        info!("MPV connection closed, shutting down.");
        std::process::exit(0);
    });

    let mut client_id = 0u64;
    loop {
        let (stream, addr) = listener.accept().await?;
        client_id += 1;
        let id = client_id;

        let client_state = state.clone();
        // Subscribe and capture the replay boundary together so recovery never
        // revives lines from before this connection.
        let (client_rx, last_id) = {
            let history = state.history.read().await;
            (
                subtitle_tx.subscribe(),
                history.keys().next_back().copied().unwrap_or(0),
            )
        };
        let client_playback_rx = state.player.playback.subscribe();

        tokio::spawn(async move {
            // Plain HTTP requests (a browser opening http://127.0.0.1:<port>/) get the page;
            // WebSocket handshakes carry on to handle_client.
            match crate::http_page::peek_request_head(&stream).await {
                Ok(Some(head)) if !crate::http_page::is_websocket_upgrade(&head) => {
                    if let Err(e) =
                        crate::http_page::serve(stream, &head, &client_state.info.page_path).await
                    {
                        debug!("[http] {}: {}", addr, e);
                    }
                    return;
                }
                Ok(Some(_)) => {}
                Ok(None) => return,
                Err(e) => {
                    debug!("[http] {}: {}", addr, e);
                    return;
                }
            }
            info!("[client:{}] Connected from {}", id, addr);
            let local = addr.ip().is_loopback();
            if let Err(e) = client::handle_client(
                stream,
                id,
                local,
                client_state,
                client_rx,
                client_playback_rx,
                last_id,
            )
            .await
            {
                debug!("[client:{}] Disconnected: {}", id, e);
            } else {
                debug!("[client:{}] Disconnected", id);
            }
        });
    }
}
