//! One-click update from the page: runs the installer of the requested release into the mpv
//! config folder this server was installed into. The installer already knows how to download
//! the right zip, replace a running server and keep the user's settings, so the update reuses
//! it rather than doing any of that here. Afterwards the mpv script restarts the server.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::Command;
use tokio::time::{Duration, timeout};

const REPO: &str = "u7122029/mpv-subtitleminer";
const INSTALL_TIMEOUT: Duration = Duration::from_secs(600);

/// The mpv config folder the installer put this binary in, or None when it runs from
/// somewhere else (a cargo build, a hand-made setup), where updating in place would be wrong.
pub fn install_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.to_path_buf();
    dir.join("scripts")
        .join("mpv-subtitleminer.lua")
        .is_file()
        .then_some(dir)
}

/// A plain `MAJOR.MINOR.PATCH` version, as the page reads it from GitHub's latest release.
pub fn is_valid_version(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.len() <= 6 && p.bytes().all(|b| b.is_ascii_digit()))
}

/// Installs release `v<version>` into `dir` with that release's own installer.
pub async fn install(dir: &Path, version: &str) -> Result<(), String> {
    let tag = format!("v{version}");
    let mut cmd = installer_command();
    cmd.env("MSM_INSTALLER_URL", installer_url(&tag))
        .env("MSM_CONFIG_DIR", dir)
        .env("MSM_VERSION", &tag)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let output = timeout(INSTALL_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "the installer didn't finish within 10 minutes".to_string())?
        .map_err(|e| format!("couldn't run the installer: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    for line in stdout.lines().chain(stderr.lines()) {
        if !line.trim().is_empty() {
            log::info!("[update] {}", line.trim_end());
        }
    }
    if output.status.success() {
        Ok(())
    } else {
        Err(failure_reason(&stdout, &stderr))
    }
}

/// The installers print `error: …` on failure; fall back to the last lines of output.
fn failure_reason(stdout: &str, stderr: &str) -> String {
    let plain = strip_ansi(&format!("{stdout}\n{stderr}"));
    let lines: Vec<&str> = plain
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if let Some(error) = lines.iter().rev().find(|l| l.starts_with("error:")) {
        return error.trim_start_matches("error:").trim().to_string();
    }
    match lines.len() {
        0 => "the installer failed without saying why".to_string(),
        n => lines[n.saturating_sub(3)..].join(" / "),
    }
}

/// install.sh colours its messages (`ESC[31m…ESC[0m`).
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // Skip `[`, parameters, and the final letter.
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(windows)]
fn installer_url(tag: &str) -> String {
    format!("https://raw.githubusercontent.com/{REPO}/{tag}/install.ps1")
}

#[cfg(not(windows))]
fn installer_url(tag: &str) -> String {
    format!("https://raw.githubusercontent.com/{REPO}/{tag}/install.sh")
}

/// Downloads the installer to a temp file and runs it as a file, so it reports failure
/// through its exit code. Paths and versions travel in environment variables, not quoting.
#[cfg(windows)]
fn installer_command() -> Command {
    const SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$path = Join-Path ([IO.Path]::GetTempPath()) "mpv-subtitleminer-install-$PID.ps1"
$code = 1
try {
    Invoke-RestMethod -Uri $env:MSM_INSTALLER_URL -OutFile $path
    $global:LASTEXITCODE = 0
    & $path -ConfigDir $env:MSM_CONFIG_DIR -Version $env:MSM_VERSION
    $code = $LASTEXITCODE
} catch {
    Write-Host "error: couldn't download the installer ($($_.Exception.Message))"
} finally {
    Remove-Item $path -Force -ErrorAction SilentlyContinue
}
exit $code
"#;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut cmd = Command::new("powershell.exe");
    // When mpv was started from PowerShell 7, its PSModulePath leaks in and makes Windows
    // PowerShell load PowerShell 7's Expand-Archive, which fails there ("Cannot find an
    // overload for ExtractToDirectory"). Without it, Windows PowerShell uses its own modules.
    cmd.env_remove("PSModulePath");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        SCRIPT,
    ])
    .creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[cfg(not(windows))]
fn installer_command() -> Command {
    const SCRIPT: &str = r#"
set -e
script=$(curl -fsSL "$MSM_INSTALLER_URL") || { echo "error: couldn't download the installer from $MSM_INSTALLER_URL"; exit 1; }
printf '%s\n' "$script" | sh -s -- --config-dir "$MSM_CONFIG_DIR" --version "$MSM_VERSION"
"#;
    let mut cmd = Command::new("sh");
    cmd.args(["-c", SCRIPT]);
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert!(is_valid_version("0.4.0"));
        assert!(is_valid_version("10.20.300"));
        assert!(!is_valid_version("v0.4.0"));
        assert!(!is_valid_version("0.4"));
        assert!(!is_valid_version("0.4.0-beta"));
        assert!(!is_valid_version("0..1"));
        assert!(!is_valid_version("0.4.0; rm -rf /"));
    }

    #[test]
    fn failure_reasons() {
        assert_eq!(
            failure_reason("==> Looking up\nerror: no release v9.9.9\n", ""),
            "no release v9.9.9"
        );
        assert_eq!(failure_reason("a\nb\nc\nd\n", ""), "b / c / d");
        assert_eq!(
            failure_reason("", "\u{1b}[31merror: curl is required\u{1b}[0m\n"),
            "curl is required"
        );
        assert_eq!(
            failure_reason("", ""),
            "the installer failed without saying why"
        );
    }
}
