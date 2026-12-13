<#
.SYNOPSIS
    Installs or updates mpv-subtitleminer in mpv's config folder (Windows).

.DESCRIPTION
    Downloads the latest release (or uses a local build with -Local) and copies the server,
    the page, the mpv script and ffmpeg into mpv's config folder. Your existing
    script-opts/mpv-subtitleminer.conf and mpv.conf are never overwritten.

    One-line install (PowerShell):
        irm https://raw.githubusercontent.com/u7122029/mpv-subtitleminer/master/install.ps1 | iex

    From a clone, after building (cargo build --release; cd page; npm ci; npm run build):
        .\install.ps1 -Local

.PARAMETER Local
    Install from this repository's build output instead of downloading a release.

.PARAMETER ConfigDir
    mpv config folder to install into. Default: portable_config next to mpv.exe if that
    exists, otherwise %APPDATA%\mpv.

.PARAMETER Version
    Release tag to install (e.g. v0.2.0). Default: the latest release.

.PARAMETER Repo
    GitHub repository to download from (owner/name).
#>
param(
    [switch]$Local,
    [string]$ConfigDir,
    [string]$Version,
    [string]$Repo = 'u7122029/mpv-subtitleminer'
)

# Everything runs in a child scope: with `irm ... | iex` the script would otherwise run in the
# caller's session and leave its preferences and helper functions behind in it.
& {
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # Invoke-WebRequest is much faster without the progress bar

function Write-Step($message) { Write-Host "==> $message" -ForegroundColor Cyan }
function Write-Note($message) { Write-Host "    $message" }
function Write-Warn($message) { Write-Host "    ! $message" -ForegroundColor Yellow }

# ── Where to install ────────────────────────────────────────────────────────────────────────
$mpvCommand = Get-Command mpv -ErrorAction SilentlyContinue
if (-not $ConfigDir) {
    $portable = if ($mpvCommand) { Join-Path (Split-Path $mpvCommand.Source) 'portable_config' }
    if ($portable -and (Test-Path $portable)) {
        $ConfigDir = $portable
    } else {
        $ConfigDir = Join-Path $env:APPDATA 'mpv'
    }
}
Write-Step "Installing into $ConfigDir"

# ── Where the files come from ───────────────────────────────────────────────────────────────
$tempDir = $null
try {
    if ($Local) {
        $repoRoot = $PSScriptRoot
        if (-not $repoRoot) { throw '-Local only works when running install.ps1 from a clone.' }
        $source = @{
            Binary = Join-Path $repoRoot 'target\release\mpv-subtitleminer.exe'
            Page   = Join-Path $repoRoot 'page\dist\index.html'
            Script = Join-Path $repoRoot 'mpv\mpv-subtitleminer.lua'
            Opts   = Join-Path $repoRoot 'mpv\script-opts\mpv-subtitleminer.conf'
            Ffmpeg = $null
        }
        foreach ($key in 'Binary', 'Page') {
            if (-not (Test-Path $source[$key])) {
                throw "$($source[$key]) is missing. Build first: cargo build --release; cd page; npm ci; npm run build"
            }
        }
        Write-Note 'Using the local build'
    } else {
        $asset = 'mpv-subtitleminer-x86_64-pc-windows-msvc.zip'
        $api = if ($Version) { "https://api.github.com/repos/$Repo/releases/tags/$Version" }
               else { "https://api.github.com/repos/$Repo/releases/latest" }
        Write-Step "Looking up the release on github.com/$Repo"
        try {
            $release = Invoke-RestMethod -Uri $api -Headers @{ Accept = 'application/vnd.github+json' }
        } catch {
            throw "Couldn't find a release at $api. If none has been published yet, build from source and run .\install.ps1 -Local."
        }
        $download = $release.assets | Where-Object { $_.name -eq $asset } | Select-Object -First 1
        if (-not $download) { throw "Release $($release.tag_name) has no $asset." }

        $tempDir = Join-Path ([IO.Path]::GetTempPath()) ("mpv-subtitleminer-" + [Guid]::NewGuid())
        New-Item -ItemType Directory -Path $tempDir | Out-Null
        $zip = Join-Path $tempDir $asset
        $sizeMb = [Math]::Round($download.size / 1MB, 1)
        Write-Step "Downloading $($release.tag_name) ($sizeMb MB)"
        # curl.exe (built into Windows 10 and 11) draws a progress bar without slowing the
        # download down, unlike Invoke-WebRequest's. Only in a console: when the page's Update
        # button runs this, the output goes to a log instead.
        $curl = Get-Command curl.exe -CommandType Application -ErrorAction SilentlyContinue
        if ($curl -and -not [Console]::IsErrorRedirected) {
            & $curl.Source -fL --progress-bar -o $zip $download.browser_download_url
            if ($LASTEXITCODE -ne 0) { throw "Download failed (curl exit code $LASTEXITCODE)." }
        } else {
            Invoke-WebRequest -Uri $download.browser_download_url -OutFile $zip
        }
        Expand-Archive -Path $zip -DestinationPath $tempDir
        $extracted = Join-Path $tempDir 'mpv'
        $source = @{
            Binary = Join-Path $extracted 'mpv-subtitleminer.exe'
            Page   = Join-Path $extracted 'index.html'
            Script = Join-Path $extracted 'scripts\mpv-subtitleminer.lua'
            Opts   = Join-Path $extracted 'script-opts\mpv-subtitleminer.conf'
            Ffmpeg = Join-Path $extracted 'ffmpeg.exe'
        }
    }

    # ── Copy ────────────────────────────────────────────────────────────────────────────────
    New-Item -ItemType Directory -Force -Path (Join-Path $ConfigDir 'scripts') | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $ConfigDir 'script-opts') | Out-Null

    # A running server can't be overwritten or deleted, but it can be renamed out of the way.
    $binaryTarget = Join-Path $ConfigDir 'mpv-subtitleminer.exe'
    if (Test-Path $binaryTarget) {
        try {
            Remove-Item $binaryTarget -Force
        } catch {
            $old = "$binaryTarget.old"
            Remove-Item $old -Force -ErrorAction SilentlyContinue
            Rename-Item $binaryTarget $old
            Write-Note 'The server is running; the old copy was renamed to mpv-subtitleminer.exe.old (delete it after restarting mpv)'
        }
    }
    Copy-Item $source.Binary $binaryTarget
    Copy-Item $source.Page (Join-Path $ConfigDir 'index.html') -Force
    Copy-Item $source.Script (Join-Path $ConfigDir 'scripts\mpv-subtitleminer.lua') -Force
    Write-Note 'Installed the server, the page and the mpv script'

    $optsTarget = Join-Path $ConfigDir 'script-opts\mpv-subtitleminer.conf'
    if (Test-Path $optsTarget) {
        Write-Note 'Kept your existing script-opts\mpv-subtitleminer.conf'
    } else {
        Copy-Item $source.Opts $optsTarget
        Write-Note 'Added script-opts\mpv-subtitleminer.conf'
    }

    # ── ffmpeg ──────────────────────────────────────────────────────────────────────────────
    $ffmpegTarget = Join-Path $ConfigDir 'ffmpeg.exe'
    if ($source.Ffmpeg -and (Test-Path $source.Ffmpeg)) {
        try {
            Copy-Item $source.Ffmpeg $ffmpegTarget -Force
            Write-Note 'Installed ffmpeg.exe'
        } catch {
            Write-Warn "Couldn't replace ffmpeg.exe (in use?); keeping the existing one"
        }
    } elseif (-not (Test-Path $ffmpegTarget) -and -not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
        Write-Warn 'ffmpeg not found: screenshots and audio need it. Install it with: winget install Gyan.FFmpeg'
    }

    # ── mpv ─────────────────────────────────────────────────────────────────────────────────
    if (-not $mpvCommand) {
        Write-Warn 'mpv is not on your PATH. Install it with: winget install mpv'
    }

    Write-Step 'Done'
    Write-Note 'Restart mpv and open a video with subtitles, then press Ctrl+o in mpv to open the page.'
    Write-Note 'Settings > Connection on the page has a setup checklist.'
} catch {
    Write-Host "error: $($_.Exception.Message)" -ForegroundColor Red
    # Run as a file, report failure through the exit code. Not when piped into iex, though:
    # exit there would close the user's PowerShell window.
    if ($PSCommandPath) { exit 1 }
} finally {
    if ($tempDir -and (Test-Path $tempDir)) { Remove-Item $tempDir -Recurse -Force }
}
}
