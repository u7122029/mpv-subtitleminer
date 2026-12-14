#!/bin/sh
# Installs or updates mpv-subtitleminer in mpv's config folder (Linux and macOS).
#
# Downloads the latest release (or uses a local build with --local) and copies the server,
# the page and the mpv script into mpv's config folder. Your existing
# script-opts/mpv-subtitleminer.conf and mpv.conf are never overwritten.
#
# One-line install:
#   curl -fsSL https://raw.githubusercontent.com/u7122029/mpv-subtitleminer/master/install.sh | sh
#
# From a clone, after building (cargo build --release; cd page; npm ci; npm run build):
#   ./install.sh --local
#
# Options:
#   --local              install from this repository's build output
#   --config-dir DIR     mpv config folder (default: Flatpak mpv's if only that is
#                        installed, else ${XDG_CONFIG_HOME:-~/.config}/mpv)
#   --version TAG        release tag to install (default: latest)
#   --repo OWNER/NAME    GitHub repository to download from
#   --asset NAME         release asset to download (default: picked for this OS/CPU)
set -eu

REPO="u7122029/mpv-subtitleminer"
LOCAL=0
CONFIG_DIR=""
VERSION=""
ASSET=""

step() { printf '\033[36m==> %s\033[0m\n' "$1"; }
note() { printf '    %s\n' "$1"; }
warn() { printf '\033[33m    ! %s\033[0m\n' "$1"; }
die() { printf '\033[31merror: %s\033[0m\n' "$1" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --local) LOCAL=1 ;;
    --config-dir) CONFIG_DIR="${2:?--config-dir needs a folder}"; shift ;;
    --version) VERSION="${2:?--version needs a tag}"; shift ;;
    --repo) REPO="${2:?--repo needs owner/name}"; shift ;;
    --asset) ASSET="${2:?--asset needs a file name}"; shift ;;
    -h|--help) sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
  shift
done

# ── Where to install ──────────────────────────────────────────────────────────────────────
if [ -z "$CONFIG_DIR" ]; then
  if ! command -v mpv >/dev/null 2>&1 && command -v flatpak >/dev/null 2>&1 \
     && flatpak info io.mpv.Mpv >/dev/null 2>&1; then
    CONFIG_DIR="$HOME/.var/app/io.mpv.Mpv/config/mpv"
  else
    CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/mpv"
  fi
fi
step "Installing into $CONFIG_DIR"

TMP=""
cleanup() { [ -n "$TMP" ] && rm -rf "$TMP"; }
trap cleanup EXIT INT TERM

# ── Where the files come from ─────────────────────────────────────────────────────────────
if [ "$LOCAL" = 1 ]; then
  ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
  BIN="$ROOT/target/release/mpv-subtitleminer"
  [ -f "$BIN" ] || BIN="$ROOT/target/release/mpv-subtitleminer.exe"
  PAGE="$ROOT/page/dist/index.html"
  SCRIPT="$ROOT/mpv/mpv-subtitleminer.lua"
  OPTS="$ROOT/mpv/script-opts/mpv-subtitleminer.conf"
  for f in "$BIN" "$PAGE"; do
    [ -f "$f" ] || die "$f is missing. Build first: cargo build --release; cd page; npm ci; npm run build"
  done
  note "Using the local build"
else
  command -v curl >/dev/null 2>&1 || die "curl is required"
  command -v unzip >/dev/null 2>&1 || die "unzip is required (e.g. sudo apt install unzip)"

  if [ -z "$ASSET" ]; then
    case "$(uname -s)-$(uname -m)" in
      Linux-x86_64) ASSET="mpv-subtitleminer-x86_64-unknown-linux-gnu.zip" ;;
      Darwin-x86_64) ASSET="mpv-subtitleminer-x86_64-apple-darwin.zip" ;;
      Darwin-arm64) ASSET="mpv-subtitleminer-aarch64-apple-darwin.zip" ;;
      *) die "no prebuilt release for $(uname -s) $(uname -m); build from source and run ./install.sh --local" ;;
    esac
  fi

  if [ -n "$VERSION" ]; then
    API="https://api.github.com/repos/$REPO/releases/tags/$VERSION"
  else
    API="https://api.github.com/repos/$REPO/releases/latest"
  fi
  step "Looking up the release on github.com/$REPO"
  RELEASE_JSON=$(curl -fsSL -H "Accept: application/vnd.github+json" "$API") \
    || die "couldn't find a release at $API. If none has been published yet, build from source and run ./install.sh --local"
  # No jq needed: pick the download URL that ends in the asset name.
  asset_url() {
    printf '%s\n' "$RELEASE_JSON" | grep -o '"browser_download_url": *"[^"]*"' \
      | sed 's/.*"\(https[^"]*\)"$/\1/' | grep "/$1\$" | head -n 1
  }
  URL=$(asset_url "$ASSET")
  TAG=$(printf '%s\n' "$RELEASE_JSON" | grep -o '"tag_name": *"[^"]*"' | head -n 1 \
        | sed 's/.*"\([^"]*\)"$/\1/')
  # The Apple Silicon build is optional in the release workflow. Without it, fall back to
  # the Intel build, which runs under Rosetta 2.
  if [ -z "$URL" ] && [ "$ASSET" = "mpv-subtitleminer-aarch64-apple-darwin.zip" ]; then
    ASSET="mpv-subtitleminer-x86_64-apple-darwin.zip"
    URL=$(asset_url "$ASSET")
    [ -z "$URL" ] || note "Release ${TAG:-?} has no Apple Silicon build; using the Intel build (needs Rosetta 2: softwareupdate --install-rosetta)"
  fi
  [ -n "$URL" ] || die "release ${TAG:-?} has no $ASSET"

  TMP=$(mktemp -d)
  step "Downloading $TAG"
  # A progress bar in a terminal; silent when the page's Update button runs this into a log.
  if [ -t 2 ]; then
    curl -fL --progress-bar -o "$TMP/$ASSET" "$URL"
  else
    curl -fsSL -o "$TMP/$ASSET" "$URL"
  fi
  unzip -q "$TMP/$ASSET" -d "$TMP"
  BIN="$TMP/mpv/mpv-subtitleminer"
  [ -f "$BIN" ] || BIN="$TMP/mpv/mpv-subtitleminer.exe"
  PAGE="$TMP/mpv/index.html"
  SCRIPT="$TMP/mpv/scripts/mpv-subtitleminer.lua"
  OPTS="$TMP/mpv/script-opts/mpv-subtitleminer.conf"
fi

# ── Copy ──────────────────────────────────────────────────────────────────────────────────
mkdir -p "$CONFIG_DIR/scripts" "$CONFIG_DIR/script-opts"

# Copy then rename, so a running server's binary is replaced rather than written into
# ("Text file busy").
BIN_TARGET="$CONFIG_DIR/$(basename "$BIN")"
cp "$BIN" "$BIN_TARGET.new"
chmod 755 "$BIN_TARGET.new"
mv -f "$BIN_TARGET.new" "$BIN_TARGET"
if [ "$(uname -s)" = Darwin ]; then
  xattr -d com.apple.quarantine "$BIN_TARGET" 2>/dev/null || true
fi
cp "$PAGE" "$CONFIG_DIR/index.html"
cp "$SCRIPT" "$CONFIG_DIR/scripts/mpv-subtitleminer.lua"
note "Installed the server, the page and the mpv script"

if [ -f "$CONFIG_DIR/script-opts/mpv-subtitleminer.conf" ]; then
  note "Kept your existing script-opts/mpv-subtitleminer.conf"
else
  cp "$OPTS" "$CONFIG_DIR/script-opts/mpv-subtitleminer.conf"
  note "Added script-opts/mpv-subtitleminer.conf"
fi

# ── Dependencies ──────────────────────────────────────────────────────────────────────────
if ! command -v ffmpeg >/dev/null 2>&1 && [ ! -x "$CONFIG_DIR/ffmpeg" ]; then
  if [ "$(uname -s)" = Darwin ]; then
    warn "ffmpeg not found: screenshots and audio need it. Install it with: brew install ffmpeg"
  else
    warn "ffmpeg not found: screenshots and audio need it. Install it with your package manager (e.g. sudo apt install ffmpeg)"
  fi
fi
if ! command -v mpv >/dev/null 2>&1 && ! { command -v flatpak >/dev/null 2>&1 && flatpak info io.mpv.Mpv >/dev/null 2>&1; }; then
  warn "mpv not found. Install it with your package manager (macOS: brew install mpv)"
fi

step "Done"
note "Restart mpv and open a video with subtitles, then press Ctrl+o in mpv to open the page."
note "Settings > Connection on the page has a setup checklist."
