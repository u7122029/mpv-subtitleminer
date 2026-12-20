// Updating the server from the page: install a release over this installation, report
// progress to every page, then have the mpv script restart the server.

use log::{info, warn};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::broadcast;
use tokio::time::Duration;

use super::SharedState;
use super::protocol::update_status;

pub(super) struct Updates {
    /// `update_status` messages for every connected page while an update runs.
    pub(super) events: broadcast::Sender<String>,
    /// Set while an update runs, so a second click doesn't start another installer.
    running: AtomicBool,
}

impl Updates {
    pub(super) fn new() -> Self {
        Self {
            events: broadcast::channel(16).0,
            running: AtomicBool::new(false),
        }
    }

    fn publish(&self, state: &str, version: &str, message: Option<&str>) {
        let _ = self
            .events
            .send(update_status(state, version, message).to_string());
    }
}

/// Starts installing `version`. Returns the refusal to send back, if any; progress goes to
/// every page through `Updates::events`.
pub(super) fn start_update(
    client_id: u64,
    local: bool,
    version: String,
    state: &Arc<SharedState>,
) -> Option<String> {
    let refuse = |why: &str| Some(update_status("error", &version, Some(why)).to_string());
    if !local {
        return refuse("updates can only be started from the computer running mpv");
    }
    let Some(dir) = state.info.install_dir.clone() else {
        return refuse("this server wasn't installed by the installer, so it can't update itself");
    };
    if !crate::self_update::is_valid_version(&version) {
        return refuse("not a release version");
    }
    if state.updates.running.swap(true, Ordering::SeqCst) {
        return refuse("an update is already running");
    }

    info!(
        "[client:{}] Updating to v{} in {}",
        client_id,
        version,
        dir.display()
    );
    let state = state.clone();
    tokio::spawn(async move {
        let updates = &state.updates;
        updates.publish("running", &version, None);
        match crate::self_update::install(&dir, &version).await {
            Ok(()) => {
                info!(
                    "[update] Installed v{}; asking the mpv script to restart the server",
                    version
                );
                updates.publish("installed", &version, None);
                // Give the message a moment to reach the pages before the server goes away.
                tokio::time::sleep(Duration::from_millis(500)).await;
                let cmd =
                    serde_json::json!({ "command": ["script-message", "restart-subtitleminer"] });
                if state.mpv_commands.push(format!("{}\n", cmd)).is_err() {
                    warn!("[update] mpv isn't taking commands; restart mpv to finish the update");
                }
            }
            Err(e) => {
                warn!("[update] Failed: {}", e);
                updates.publish("error", &version, Some(&e));
            }
        }
        updates.running.store(false, Ordering::SeqCst);
    });
    None
}
