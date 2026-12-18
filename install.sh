#!/usr/bin/env bash
set -euo pipefail

# ─── AKARI Video Installer (Windows / Linux / macOS) ───
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/AkariLabs/akari-video/main/install.sh | bash
#
# brew / git / sudo は一切要求しない（さらのマシンでも 1 行で完結させるため）。
# Node.js は見つからなければ nodejs.org の公式 tarball を、入れ替え対象の
# アプリ本体とは別のユーザー領域（$AKARI_HOME/runtime/）へ展開する。
# リポジトリ取得は GitHub の tarball を優先し、Linux では遮断時に git も試す。

MUTED='\033[0;2m'
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[38;5;214m'
BOLD='\033[1m'
NC='\033[0m'

REPO="AkariLabs/akari-video"
AKARI_HOME="${AKARI_HOME:-$HOME/.akari}"
INSTALL_DIR="${AKARI_INSTALL_DIR:-}"
SKIP_DEPS=false
NO_AGENT="${AKARI_INSTALL_NO_AGENT:-0}"
LAUNCHER="packages/akari-launcher/bin/akari.mjs"
RENDER_CUT="packages/render-cut/bin/render-cut.mjs"
ENTRYPOINT_MARKER='# Managed by the AKARI Video CLI installer'
# require(esm) は Node 20.19.0 で有効化された（それ未満だと @theia/cli 等の
# require('puppeteer-core') が ERR_REQUIRE_ESM で落ちる）。20.x 系のまま
# 最新パッチへ留めるのは、Electron 側のネイティブモジュール ABI（メジャー
# バージョン依存）を変えずに直すため。バージョン文字列はダウンロード先
# ディレクトリ名にも埋め込まれる（install_portable_node 参照）ので、
# ここを上げるだけで旧版導入済み環境でも自動的に新版が再ダウンロードされる。
PORTABLE_NODE_VERSION="20.20.2"

info()  { echo -e "${GREEN}$1${NC}"; }
warn()  { echo -e "${YELLOW}$1${NC}"; }
err()   { echo -e "${RED}$1${NC}"; }
has()   { command -v "$1" >/dev/null 2>&1; }

require_single_line_path() {
    case "$1" in
        *$'\n'*|*$'\r'*)
            err "Invalid $2. Choose a path without newline or carriage return characters." >&2
            return 1 ;;
    esac
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        -h|--help)
            echo "AKARI Video Installer"
            echo ""
            echo "Usage: install.sh [options]"
            echo ""
            echo "Options:"
            echo "  -d, --dir <path>    Install directory (default: \$AKARI_HOME/app)"
            echo "      --no-agent      Skip AI agent detection and setup"
            echo "      --skip-deps     Skip dependency checks"
            echo "  -h, --help          Show this help"
            echo ""
            echo "Examples:"
            echo "  curl -fsSL https://raw.githubusercontent.com/AkariLabs/akari-video/main/install.sh | bash"
            echo "  curl -fsSL ... | bash -s -- -d ~/my-project"
            exit 0 ;;
        -d|--dir)
            require_single_line_path "$2" "install directory (-d)" || exit 1
            INSTALL_DIR="$2"; shift 2 ;;
        --no-agent)  NO_AGENT=1; shift ;;
        --skip-deps) SKIP_DEPS=true; shift ;;
        *) echo -e "${YELLOW}Unknown option: $1${NC}" >&2; shift ;;
    esac
done

require_single_line_path "$AKARI_HOME" "AKARI_HOME" || exit 1
require_single_line_path "${AKARI_INSTALL_DIR:-}" "AKARI_INSTALL_DIR" || exit 1
require_single_line_path "${TMPDIR:-}" "TMPDIR" || exit 1

installation_path_error() {
    err "Cannot write to $1. Set AKARI_HOME=/path/to/writable/directory and run the installer again." >&2
}

writable_directory() {
    local probe
    probe="$(mktemp "$1/.akari-write.XXXXXX" 2>/dev/null)" && rm -f "$probe"
}

# Resolve symlinks even when the destination has yet to be created.
physical_directory_path() (
    local path="$1" parent leaf
    require_single_line_path "$path" "directory path" || return 1
    if [[ ! -d "$path" && ! -e "$path" && ! -L "$path" ]]; then
        parent="$(physical_directory_path "$(dirname -- "$path")")" || return 1
        leaf="$(basename -- "$path")"
        case "$leaf" in
            .) path="$parent" ;;
            ..) path="$(dirname -- "$parent")" ;;
            *) path="${parent%/}/$leaf" ;;
        esac
    fi
    if [[ -d "$path" ]]; then
        CDPATH= cd -P -- "$path" || return 1
        # Keep any trailing newlines in the directory name until it is checked.
        path="$(pwd -P && printf '.')" || return 1
        path="${path%$'\n.'}"
        require_single_line_path "$path" "resolved directory path" || return 1
    elif [[ -e "$path" || -L "$path" ]]; then
        return 1
    fi
    while [[ "$path" == //* ]]; do path="${path#/}"; done
    printf '%s\n' "$path"
)

# Use directory identity for existing paths and compare any uncreated suffix
# relative to the nearest existing ancestors.
same_directory_path() {
    local left="$1" right="$2"
    while [[ "$left" != "$right" && ! "$left" -ef "$right" ]]; do
        if [[ -e "$left" || -e "$right" || "${left##*/}" != "${right##*/}" ]]; then
            return 1
        fi
        left="${left%/*}"
        right="${right%/*}"
        left="${left:-/}"
        right="${right:-/}"
    done
}

at_or_below() {
    local path="$1"
    until same_directory_path "$path" "$2"; do
        [[ "$path" != / ]] || return 1
        path="${path%/*}"
        path="${path:-/}"
    done
}

managed_akari_entrypoint() {
    local shebang marker
    [[ -f "$1" && ! -L "$1" ]] && {
        IFS= read -r shebang && IFS= read -r marker &&
            [[ "$shebang" == '#!/bin/bash' && "$marker" == "$ENTRYPOINT_MARKER" ]]
    } < "$1"
}

check_entrypoint_destination() {
    local desktop_bin
    if desktop_bin="$(physical_directory_path "$HOME/.akari/cli/bin" 2>/dev/null)" &&
        same_directory_path "$1" "$desktop_bin"; then
        err "The desktop app uses $HOME/.akari/cli/bin/akari. Choose a different AKARI_HOME and run the installer again." >&2
        return 1
    fi
    if [[ -e "$AKARI_ENTRYPOINT" || -L "$AKARI_ENTRYPOINT" ]] && ! managed_akari_entrypoint "$AKARI_ENTRYPOINT"; then
        err "An existing launcher at $AKARI_ENTRYPOINT is outside installer management. Choose a different AKARI_HOME and run the installer again." >&2
        return 1
    fi
}

check_install_locations() {
    local directory physical physical_bin
    MANAGED_INSTALL=false
    if [[ ! -L "$MANAGED_APP" ]] && same_directory_path "$INSTALL_DIR" "$MANAGED_APP"; then
        MANAGED_INSTALL=true
    fi
    if at_or_below "$AKARI_HOME" "$INSTALL_DIR" ||
        { [[ "$MANAGED_INSTALL" != true ]] && at_or_below "$INSTALL_DIR" "$AKARI_HOME"; }; then
        err "Use separate locations for INSTALL_DIR and AKARI_HOME: choose $MANAGED_APP or an app directory outside AKARI_HOME that does not contain it." >&2
        return 1
    fi
    if [[ "$INSTALL_DIR" == *:* ]]; then
        err "Cannot add $INSTALL_DIR to PATH because it contains ':'. Choose a different AKARI_INSTALL_DIR (-d) or AKARI_HOME." >&2
        return 1
    fi
    for directory in "$RUNTIME_DIR" "$AKARI_BIN"; do
        physical="$(physical_directory_path "$directory")" || { installation_path_error "$directory"; return 1; }
        if at_or_below "$physical" "$INSTALL_DIR" || at_or_below "$INSTALL_DIR" "$physical"; then
            err "Use separate locations for INSTALL_DIR and AKARI_HOME: $directory overlaps the app directory." >&2
            return 1
        fi
        if [[ "$directory" == *:* || "$physical" == *:* ]]; then
            err "Cannot add $physical to PATH because its installation path contains ':'. Choose a different AKARI_HOME." >&2
            return 1
        fi
        if [[ "$directory" == "$AKARI_BIN" ]]; then physical_bin="$physical"; fi
    done
    if at_or_below "$TMPDIR" "$INSTALL_DIR"; then
        err "Set TMPDIR outside the app directory ($INSTALL_DIR), which is replaced during updates." >&2
        return 1
    fi
    check_entrypoint_destination "$physical_bin"
}

# Only the managed app/ subtree is replaceable inside AKARI_HOME.
APP_HOME_REQUEST="$AKARI_HOME"
AKARI_HOME="$(physical_directory_path "$APP_HOME_REQUEST")" || { installation_path_error "$APP_HOME_REQUEST"; exit 1; }
export AKARI_HOME
MANAGED_APP="${AKARI_HOME%/}/app"
APP_DIR_REQUEST="${INSTALL_DIR:-$MANAGED_APP}"
INSTALL_DIR="$(physical_directory_path "$APP_DIR_REQUEST")" || { installation_path_error "$APP_DIR_REQUEST"; exit 1; }
INSTALL_PARENT="$(dirname -- "$INSTALL_DIR")"

RUNTIME_DIR="${AKARI_HOME%/}/runtime"
AKARI_BIN="${AKARI_HOME%/}/bin"
AKARI_ENTRYPOINT="$AKARI_BIN/akari"
TMPDIR_REQUEST="${TMPDIR:-${AKARI_HOME%/}/tmp}"
if ! TMPDIR="$(physical_directory_path "$TMPDIR_REQUEST")"; then
    err "Cannot write to $TMPDIR_REQUEST. Set TMPDIR=/path/to/writable/directory and run the installer again." >&2
    exit 1
fi
check_install_locations || exit 1

# Verify writes before downloads, including on the filesystem used for staging.
for directory in "$AKARI_HOME" "$INSTALL_PARENT" "$RUNTIME_DIR" "$AKARI_BIN"; do
    if ! mkdir -p -- "$directory" || ! writable_directory "$directory"; then
        installation_path_error "$directory"
        exit 1
    fi
done
if [[ -d "$INSTALL_DIR" ]] && ! writable_directory "$INSTALL_DIR"; then
    installation_path_error "$INSTALL_DIR"
    exit 1
fi
if ! mkdir -p -- "$TMPDIR" || ! writable_directory "$TMPDIR"; then
    err "Cannot write to $TMPDIR. Set TMPDIR=/path/to/writable/directory and run the installer again." >&2
    exit 1
fi
export TMPDIR

# Newly created paths can now be compared by identity on case-insensitive filesystems.
check_install_locations || exit 1

if [[ "$MANAGED_INSTALL" != true ]]; then
    warn "  [!!] Launcher updates use AKARI_HOME/app ($MANAGED_APP). Re-run the installer to update $INSTALL_DIR."
fi

OLD_INSTALL_DIR="$HOME/akari-video"
if [[ -f "$OLD_INSTALL_DIR/.akari-install-ref" ]] \
    && [[ "${INSTALL_DIR%/}" != "$OLD_INSTALL_DIR" ]]; then
    warn "  [!!] Found an older AKARI Video installation at $OLD_INSTALL_DIR."
    warn "       The new installation will use $INSTALL_DIR."
    warn "       Both installations can coexist; this installer will not modify or remove the old one."
    warn "       After confirming the new installation works, you may remove the old one manually:"
    warn "         rm -rf \"$OLD_INSTALL_DIR\""
    warn "       Also open ~/.zshrc or ~/.bashrc and remove the old PATH block:"
    warn "         # AKARI Video"
    warn "         export PATH=\"\$PATH:$OLD_INSTALL_DIR\""
    warn "       Remove only the block whose export PATH line refers to $OLD_INSTALL_DIR."
    echo ""
fi

os() {
    case "$(uname -s)" in
        Darwin*) echo "macos" ;;
        Linux*)  echo "linux" ;;
        *)       echo "unknown" ;;
    esac
}

echo ""
echo -e "${MUTED}    _             _ _             _   _     _  ${NC}"
echo -e "${MUTED}   / \\   _ __  __| | |_ __ __ _  | | | |___| |_${NC}"
echo -e "${MUTED}  / _ \\ | '__|/ _\` | | '__/ _\` | | | | / _ \ __|${NC}"
echo -e "${MUTED} / ___ \\| |  | (_| | | | | (_| | | |_| |  __/ |_ ${NC}"
echo -e "${MUTED}/_/   \\_\\_|   \\__,_|_|_|  \\__,_|  \\___/ \\___|\\__|${NC}"
echo ""
echo -e "${MUTED}AI-powered video editor — installer${NC}"
echo ""

# ═══════════════════════════════════════════════
#  1. Node.js + npm
# ═══════════════════════════════════════════════

node_version_supported() {
    [[ "$1" =~ ^v([0-9]+)\.([0-9]+)\.[0-9]+$ ]] || return 1
    [[ "${BASH_REMATCH[1]}" -gt 20 ]] || [[ "${BASH_REMATCH[1]}" -eq 20 && "${BASH_REMATCH[2]}" -ge 19 ]]
}

check_node() {
    local node_version npm_version
    if ! node_version="$(node --version 2>/dev/null)"; then
        err "  [--] Node.js not found or could not be run"
        return 1
    fi
    if ! node_version_supported "$node_version"; then
        warn "  [!!] Node.js $node_version — v20.19+ required"
        return 1
    fi
    if ! npm_version="$(npm --version 2>/dev/null)" || [[ ! "$npm_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]]; then
        warn "  [!!] npm not found or could not be run"
        return 1
    fi
    info "  [OK] Node.js $node_version"
    info "  [OK] npm     $npm_version"
}

check_portable_node() (
    local bin="$1"
    [[ -f "$bin/node" && -x "$bin/node" && -f "$bin/npm" && -x "$bin/npm" ]] || return 1
    export PATH="$bin${PATH:+:$PATH}"
    check_node
)

# Install Node and npm together and keep partial downloads out of the runtime.
install_portable_node() (
    local target_os="$1" arch="$2" node_platform node_arch node_name dest_dir physical_dest
    local url tmp_dir tmp_tar="" next previous ready=false

    case "$target_os" in
        macos) node_platform="darwin" ;;
        linux) node_platform="linux" ;;
        *) err "  Portable Node.js is not available for this OS: $target_os"; return 1 ;;
    esac
    case "$arch" in
        x86_64|amd64)  node_arch="x64" ;;
        arm64|aarch64) node_arch="arm64" ;;
        *) err "  Portable Node.js is not available for this architecture: $arch"; return 1 ;;
    esac

    node_name="node-v${PORTABLE_NODE_VERSION}-${node_platform}-${node_arch}"
    dest_dir="$RUNTIME_DIR/$node_name"
    check_runtime_destination() {
        if [[ ( -e "$dest_dir" || -L "$dest_dir" ) && ! -f "$dest_dir/bin/node" ]]; then
            err "Cannot identify $dest_dir as a portable Node.js runtime. Choose a different AKARI_HOME and run the installer again." >&2
            return 1
        fi
    }
    check_runtime_destination || return 1
    if check_portable_node "$dest_dir/bin" >/dev/null; then
        info "  [OK] Portable Node.js already installed: $dest_dir" >&2
        printf '%s\n' "$dest_dir/bin"
        return 0
    fi
    if [[ -d "$dest_dir" ]]; then
        physical_dest="$(physical_directory_path "$dest_dir")" || return 1
        if at_or_below "$TMPDIR" "$physical_dest"; then
            err "Set TMPDIR outside the portable Node.js directory ($dest_dir), which is replaced during installation." >&2
            return 1
        fi
    fi

    info "Downloading portable Node.js v${PORTABLE_NODE_VERSION} (${node_platform}-${node_arch})..." >&2
    info "  → $RUNTIME_DIR/ (no admin password needed)" >&2
    url="https://nodejs.org/dist/v${PORTABLE_NODE_VERSION}/${node_name}.tar.gz"
    tmp_dir="$(mktemp -d "$RUNTIME_DIR/.node-install.XXXXXX")" || return 1
    next="$tmp_dir/unpack/$node_name"
    previous="$tmp_dir/previous"
    rename_runtime_path() {
        # Use an exact same-filesystem rename, even if the target is a directory.
        "$next/bin/node" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$@"
    }
    cleanup_node_install() {
        if [[ -n "$tmp_tar" ]]; then rm -f -- "$tmp_tar" || true; fi
        if [[ -e "$previous" || -L "$previous" ]]; then
            if [[ "$ready" == true ]]; then
                if ! rm -rf -- "$previous"; then
                    warn "  Could not remove the previous portable Node.js at $previous." >&2
                    return 0
                fi
            elif [[ -e "$dest_dir" || -L "$dest_dir" ]] || ! rename_runtime_path "$previous" "$dest_dir"; then
                err "  Could not restore the previous portable Node.js. Recovery files: $previous" >&2
                return 1
            fi
        fi
        rm -rf -- "$tmp_dir" || warn "  Could not remove portable Node.js staging files at $tmp_dir." >&2
    }
    trap cleanup_node_install EXIT
    tmp_tar="$(mktemp "$TMPDIR/akari-node.XXXXXX")" || return 1
    if ! curl -fsSL "$url" -o "$tmp_tar"; then
        err "  Failed to download portable Node.js from $url" >&2
        return 1
    fi
    mkdir -- "$tmp_dir/unpack" || return 1
    tar --no-same-owner -xzf "$tmp_tar" -C "$tmp_dir/unpack" || return 1
    check_portable_node "$next/bin" >&2 || return 1
    check_runtime_destination || return 1
    if [[ -e "$dest_dir" || -L "$dest_dir" ]]; then
        rename_runtime_path "$dest_dir" "$previous" || return 1
    fi
    rename_runtime_path "$next" "$dest_dir" || return 1
    # npm must also run from the final location before the backup is cleaned up.
    if ! check_portable_node "$dest_dir/bin" >&2; then
        mv -- "$dest_dir" "$next" || return 1
        return 1
    fi
    ready=true
    printf '%s\n' "$dest_dir/bin"
)

# ═══════════════════════════════════════════════
#  2. AI Agent — opencode (primary) / Claude Code (secondary)
# ═══════════════════════════════════════════════

check_agent() {
    local found=false
    if has opencode; then
        info "  [OK] opencode (primary)"
        found=true
    fi
    if has claude; then
        info "  [OK] Claude Code (secondary)"
        found=true
    fi
    if [[ "$found" == "false" ]]; then
        err "  [--] No AI agent found"
        return 1
    fi
    return 0
}

install_opencode() {
    echo ""
    info "Installing opencode..."
    curl -fsSL https://opencode.ai/install | bash
}

# ═══════════════════════════════════════════════
#  3. ffmpeg — 検出のみ。packages/media-bin の postinstall が GPL-only ビルドを
#     pinned URL + sha256 検証で取得するため、ここでの brew/apt 経由インストールは不要。
# ═══════════════════════════════════════════════

check_ffmpeg() {
    if has ffmpeg; then
        info "  [OK] ffmpeg $(ffmpeg -version 2>/dev/null | head -1 | awk '{print $3}') (PATH)"
        return 0
    fi
    warn "  [--] ffmpeg not found on PATH — no action needed: 'npm install' below pulls in a bundled GPL build automatically (sha256-verified)"
    return 1
}

# ═══════════════════════════════════════════════
#  4. Repository fetch — GitHub tarball, with a Linux-only git fallback.
# ═══════════════════════════════════════════════

# Keep the feed and channel rules in sync with the launcher. A bootstrap
# has no local launcher to import yet.
valid_ref() {
    local LC_ALL=C
    [[ "$1" =~ ^[a-zA-Z0-9._/-]{1,200}$ && "$1" != -* && "$1" != *..* ]]
}

git_public() (
    # Ignore caller repositories, Git config and credentials for public reads.
    unset "${!GIT_@}" XDG_CONFIG_HOME NETRC
    export HOME=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
    export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false GIT_ALLOW_PROTOCOL=https
    git -C / -c http.followRedirects=false "$@" </dev/null
)

mac_checkout_hint() {
    # Running git automatically on a fresh Mac can open the Xcode CLT dialog.
    err "Or use git clone to prepare a checkout at the desired ref, then pass that folder to the installer with -d." >&2
}

resolve_git_tag() {
    local channel="$1" tags ref
    if ! has git; then
        err "Cannot read release tags: git is not on PATH." >&2
        return 1
    fi
    if ! tags="$(git_public ls-remote --refs --tags -- "https://github.com/$REPO.git")"; then
        err "Could not read release tags using git." >&2
        return 1
    fi
    # Match the tag format and numeric ordering used by the release feed generator.
    if ref="$(node -e '
        const prerelease = process.argv[1] === "prerelease";
        const versions = [];
        for (const line of require("fs").readFileSync(0, "utf8").split("\n")) {
            const match = line.match(/^[0-9a-f]+\trefs\/tags\/(v(\d+)\.(\d+)\.(\d+)(?:-beta\.([1-9]\d*))?)$/);
            if (!match) continue;
            const [, tag, major, minor, patch, beta] = match;
            if (tag.length > 200 || (!prerelease && beta)) continue;
            const order = [major, minor, patch, beta ? "0" : "1", beta ?? "0"].map(BigInt);
            versions.push({ tag, order });
        }
        versions.sort((a, b) => {
            for (let i = 0; i < a.order.length; i++) {
                if (a.order[i] !== b.order[i]) return a.order[i] < b.order[i] ? -1 : 1;
            }
            return 0;
        });
        if (versions.length) console.log(versions.at(-1).tag);
        else process.exitCode = 1;
    ' "$channel" <<< "$tags")" && valid_ref "$ref"; then
        info "Resolved $channel release $ref using git." >&2
        printf '%s\n' "$ref"
        return 0
    fi
    err "git returned no $channel release tags." >&2
    return 1
}

resolve_target_ref() {
    if [[ "${AKARI_REF+x}" ]]; then
        printf '%s\n' "$AKARI_REF"
        return 0
    fi
    local channel feed ref
    channel="${AKARI_CHANNEL:-$(node -e '
        try {
            const prefs = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
            if (prefs.channel === "prerelease") console.log("prerelease");
        } catch {}
    ' "$AKARI_HOME/update-preferences.json")}"
    case "$channel" in
        beta|prerelease) channel=prerelease; feed=prerelease.json ;;
        *) channel=stable; feed=latest.json ;;
    esac
    if ref="$(curl -fsSL --max-time 15 --globoff -- "${AKARI_UPDATE_FEED_URL:-https://github.com/$REPO/releases/download/updates/$feed}" |
        node -e '
            try {
                const { schema, product } = JSON.parse(require("fs").readFileSync(0, "utf8"));
                if (typeof schema === "number" && typeof product === "string"
                    && /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(product)
                    && (process.argv[1] === "prerelease" || !product.includes("-"))) {
                    console.log("v" + product);
                } else {
                    process.exitCode = 1;
                }
            } catch { process.exitCode = 1; }
        ' "$channel")" && valid_ref "$ref"; then
        printf '%s\n' "$ref"
        return 0
    fi
    if [[ "$TARGET_OS" == linux ]] && resolve_git_tag "$channel"; then
        return 0
    fi
    err "Cannot resolve the $channel release from the update feed. Re-run with AKARI_REF=vX.Y.Z or AKARI_REF=main." >&2
    if [[ "$TARGET_OS" == macos ]]; then mac_checkout_hint; fi
    return 1
}

cli_tar_exclusions() {
    # Match only root directories inside the archive's wrapper.
    # bsdtar skips members whose name is replaced with an empty string.
    if [[ "$1" == *bsdtar* ]]; then
        printf '%s\n' -s '|^[^/]*/apps\(/.*\)\{0,1\}$||S' -s '|^[^/]*/evidence\(/.*\)\{0,1\}$||S'
    else
        printf '%s\n' --anchored --no-wildcards-match-slash --exclude='*/apps' --exclude='*/evidence'
    fi
}

fetch_release_tarball() {
    local ref="$1" dest="$2" path tar_version exclusion url safe_url http_status
    local base="https://codeload.github.com/$REPO/tar.gz"
    local curl_log="${dest%/*}/curl.log" tar_log="${dest%/*}/tar.log"
    local curl_args=(-fsSL)
    local tar_args=(-xzf - -C "$dest" --strip-components=1 --no-same-owner)
    local pipeline_status
    case "$ref" in
        main|master) path="refs/heads/$ref" ;;
        *)           path="refs/tags/$ref" ;;
    esac
    if [[ "$TARGET_OS" == linux ]]; then
        # Bound connection and stalled transfer time without a total download limit.
        curl_args+=(--connect-timeout 15 --speed-limit 1024 --speed-time 60)
    fi
    if [[ "${AKARI_INSTALL_SHELL:-}" != "1" ]]; then
        tar_version="$(tar --version 2>/dev/null)" || return 1
        while IFS= read -r exclusion; do
            tar_args+=("$exclusion")
        done < <(cli_tar_exclusions "$tar_version")
    fi
    while :; do
        # Keep the HTTP status off the archive stream. Diagnostics from a tag
        # miss are discarded when we retry with the generic ref URL.
        url="$base/$path"
        if curl "${curl_args[@]}" --write-out '%{stderr}AKARI_CURL_HTTP_STATUS=%{http_code}\n' \
            --globoff -- "$url" 2>"$curl_log" |
            tar "${tar_args[@]}" 2>"$tar_log"; then
            cat "$tar_log" >&2
            return 0
        else
            pipeline_status=("${PIPESTATUS[@]}")
        fi
        http_status="$(sed -nE 's/^AKARI_CURL_HTTP_STATUS=([0-9]{3})$/\1/p' "$curl_log")"
        if [[ "${AKARI_REF+x}" && "$path" == "refs/tags/$ref" && "${pipeline_status[0]}" == 22 ]] &&
            [[ "$http_status" == 404 ]]; then
            path="$ref"
            continue
        fi
        # Raw curl diagnostics may also contain sensitive URLs.
        safe_url="$(node -p 'const url = new URL(process.argv[1]); url.origin + url.pathname' "$url" 2>/dev/null)" ||
            safe_url="(URL unavailable)"
        err "  Archive transfer failed for $safe_url (HTTP ${http_status:-unknown}, curl exit ${pipeline_status[0]}, tar exit ${pipeline_status[1]})." >&2
        # Exit 2 signals a blocked HTTP request or a connection that never
        # reached HTTP. A 404 or a bad archive keeps the ordinary failure path.
        case "${pipeline_status[0]}:$http_status" in
            22:401|22:403|22:407|22:451|5:000|6:000|7:000|28:000|35:000|52:000|55:000|56:000)
                return 2 ;;
        esac
        return 1
    done
}

git_shallow_transfer() {
    local dest="$1" operation="$2" status log="${1%/*}/git.log"
    shift 2
    if [[ "${AKARI_INSTALL_SHELL:-}" != "1" ]]; then
        # Defer blobs until checkout. Older Git may reject --filter as an unknown option.
        if git_public -C "$dest" "$operation" --depth 1 --filter=blob:none "$@" 2>"$log"; then
            cat "$log" >&2
            return 0
        else
            status=$?
        fi
        if [[ "$status" != 129 ]]; then
            cat "$log" >&2
            return "$status"
        fi
    fi
    git_public -C "$dest" "$operation" --depth 1 "$@"
}

git_tag_oid() {
    local url="$1" ref="$2" tags
    tags="$(git_public ls-remote --exit-code --refs --tags -- "$url" "$ref")" || return $?
    # ls-remote patterns can also match a suffix of a nested tag name.
    awk -v ref="$ref" '$2 == ref { print $1; found=1 } END { if (!found) exit 2 }' <<< "$tags"
}

fetch_release_git() {
    local ref="$1" dest="$2" checkout=HEAD source="" tag_oid="" tag_status
    local url="https://github.com/$REPO.git"
    if [[ ! "${AKARI_REF+x}" ]]; then
        source="refs/tags/$ref"
        if ! tag_oid="$(git_tag_oid "$url" "$source")"; then
            err "  git could not resolve the release tag $source." >&2
            return 1
        fi
    elif [[ "$ref" =~ ^[0-9a-fA-F]{40}$ || "$ref" == refs/* ]]; then
        # Older Git cannot clone directly at an object ID or a full ref name.
        source="$ref"
    else
        git_shallow_transfer "$dest" clone --no-checkout --template= --branch "$ref" -- "$url" "$dest" || return 1
        if git_public -C "$dest" symbolic-ref --quiet HEAD >/dev/null; then
            # Git clone prefers branches; the codeload tag URL takes priority
            # for refs other than main and master.
            if [[ "$ref" != main && "$ref" != master ]]; then
                if tag_oid="$(git_tag_oid "$url" "refs/tags/$ref")"; then
                    source="refs/tags/$ref"
                else
                    tag_status=$?
                    [[ "$tag_status" == 2 ]] || return 1
                fi
            fi
        elif [[ "$ref" == main || "$ref" == master ]]; then
            err "  git could not find the $ref branch." >&2
            return 1
        fi
    fi
    if [[ -n "$source" ]]; then
        if [[ ! -d "$dest/.git" ]]; then
            git_public -C "$dest" init --quiet --template= || return 1
            # A named remote lets partial fetches retrieve missing blobs on demand.
            git_public -C "$dest" config remote.origin.url "$url" || return 1
        fi
        git_shallow_transfer "$dest" fetch --no-tags -- origin "$source" || return 1
        checkout=FETCH_HEAD
        # Verify the advertised tag object before checking it out. Git fetch can
        # otherwise match a shorthand ref if a tag disappears between requests.
        if [[ -n "$tag_oid" && "$(git_public -C "$dest" rev-parse --verify FETCH_HEAD)" != "$tag_oid" ]]; then
            err "  git fetched a different object than the advertised release tag $source." >&2
            return 1
        fi
    fi
    local checkout_args=(checkout --quiet --detach "$checkout")
    if [[ "${AKARI_INSTALL_SHELL:-}" != "1" ]] &&
        ! git_public -C "$dest" sparse-checkout set --no-cone '/*' '!/apps/' '!/evidence/' >/dev/null 2>&1; then
        checkout_args=(-c core.sparseCheckout=false "${checkout_args[@]}")
    fi
    git_public -C "$dest" "${checkout_args[@]}" || return 1
    if [[ "${AKARI_INSTALL_SHELL:-}" != "1" ]]; then
        rm -rf -- "$dest/apps" "$dest/evidence" || return 1
    fi
    rm -rf -- "$dest/.git"
}

fetch_release() {
    local ref="$1" dest="$2" status
    if fetch_release_tarball "$ref" "$dest"; then
        install_source=tarball
        return 0
    else
        status=$?
    fi
    if [[ "$TARGET_OS" == macos ]]; then mac_checkout_hint; fi
    [[ "$TARGET_OS" == linux && "$status" == 2 ]] || return 1
    if ! has git; then
        err "  Archive fallback unavailable: git is not on PATH." >&2
        return 1
    fi
    # Start with an empty stage even if the archive failed partway through.
    rm -rf -- "$dest" && mkdir -- "$dest" || return 1
    info "  Downloading $REPO ($ref) using git."
    if ! fetch_release_git "$ref" "$dest"; then
        err "  git could not fetch $REPO ($ref)." >&2
        return 1
    fi
    install_source=git
}

check_app_files() {
    local file path
    local required=(package.json akari.sh "$LAUNCHER" "$RENDER_CUT")
    if [[ "${2:-}" == --staged ]]; then
        for file in "${required[@]}" .akari-install-ref .akari-install-home; do
            path="$1/$file"
            while [[ "$path" != "$1" ]]; do
                if [[ -L "$path" ]]; then
                    err "  Unexpected symbolic link in $1: ${path#"$1/"}." >&2
                    return 1
                fi
                path="${path%/*}"
            done
        done
    fi
    for file in "${required[@]}"; do
        if [[ ! -f "$1/$file" ]]; then
            err "  Missing $file in $1." >&2
            return 1
        fi
    done
}

# Stage and validate on the destination filesystem. Keep the previous app
# until the rename succeeds, reusing node_modules for the subsequent npm install.
stage_install() (
    local ref="$1" stage next previous install_source moved_modules=false
    stage="$(mktemp -d "$INSTALL_PARENT/.akari-install.XXXXXX")" || return 1
    next="$stage/app"
    previous="$stage/previous"
    cleanup_stage() {
        if [[ -d "$previous" && ! -e "$INSTALL_DIR" ]]; then
            if [[ "$moved_modules" == "true" ]]; then
                mv -- "$next/node_modules" "$previous/" || return 1
            fi
            mv -- "$previous" "$INSTALL_DIR" || return 1
        elif [[ -d "$previous" && -d "$next" ]]; then
            return 1
        fi
        rm -rf -- "$stage"
    }
    trap 'cleanup_stage || err "  Could not restore the previous installation. Recovery files: $stage" >&2' EXIT
    mkdir -- "$next" || return 1
    fetch_release "$ref" "$next" || return 1
    check_app_files "$next" --staged || return 1
    if [[ "${AKARI_INSTALL_SHELL:-}" != "1" ]]; then
        apply_cli_workspaces "$next" || return 1
    fi
    printf '%s\n' "$ref" > "$next/.akari-install-ref" || return 1
    if [[ "$MANAGED_INSTALL" != true ]]; then
        printf '%s\n' "$AKARI_HOME" > "$next/.akari-install-home" || return 1
    fi
    if [[ -f "$INSTALL_DIR/.akari-install-ref" ]]; then
        mv -- "$INSTALL_DIR" "$previous" || return 1
        if [[ -e "$previous/node_modules" || -L "$previous/node_modules" ]]; then
            [[ ! -e "$next/node_modules" && ! -L "$next/node_modules" ]] || return 1
            mv -- "$previous/node_modules" "$next/" || return 1
            moved_modules=true
        fi
    fi
    # renameSync replaces an empty destination and refuses a non-empty one.
    node -e 'require("fs").renameSync(process.argv[1], process.argv[2])' "$next" "$INSTALL_DIR" || return 1
    printf '%s\n' "$install_source" >&3
)

update_install() {
    # Capture the source on fd 3 while leaving progress on the caller's stdout.
    INSTALL_SOURCE="$(stage_install "$1" 3>&1 >&4)"
} 4>&1

apply_cli_workspaces() {
    (cd "$1" && node -e "const fs = require('fs'); const p = 'package.json'; const pkg = JSON.parse(fs.readFileSync(p, 'utf8')); pkg.workspaces = ['packages/*']; fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + '\n');")
}

write_akari_entrypoint() (
    local temp app_word physical_bin
    temp="$(mktemp "$AKARI_BIN/.akari.XXXXXX")" || return 1
    trap 'rm -f -- "$temp"' EXIT
    if [[ "$MANAGED_INSTALL" == true ]]; then
        app_word='"$AKARI_HOME/app"'
    else
        printf -v app_word '%q' "$INSTALL_DIR"
    fi
    {
        printf '#!/bin/bash\n%s\n' "$ENTRYPOINT_MARKER" &&
        cat <<'SHIM' &&
set -e
case "$0" in
    */*) bin_dir="${0%/*}" ;;
    *) bin_dir=. ;;
esac
AKARI_HOME="$(CDPATH= cd -L -- "$bin_dir/.." && pwd -P)"
export AKARI_HOME
SHIM
        printf 'node_bin=%q\napp_dir=%s\n' "$NODE_BIN" "$app_word" &&
        cat <<'SHIM' &&
case "${node_bin%/*}" in
    *:*) ;;
    *) export PATH="${node_bin%/*}${PATH:+:$PATH}" ;;
esac
case "${1:-}" in --preview|-pv) exec /bin/bash "$app_dir/akari.sh" "$@" ;; esac
# Include the exec PID so only the process started here uses the entry path.
if [[ "${1:-}" == doctor ]]; then
    export AKARI_INSTALLER_SHIM="$$:$0"
fi
SHIM
        printf 'exec "$node_bin" "$app_dir/%s" "$@"\n' "$LAUNCHER"
    } > "$temp" || return 1
    chmod 755 "$temp" || return 1
    physical_bin="$(physical_directory_path "$AKARI_BIN")" || return 1
    check_entrypoint_destination "$physical_bin" || return 1
    if [[ -e "$AKARI_ENTRYPOINT" || -L "$AKARI_ENTRYPOINT" ]]; then
        managed_akari_entrypoint "$AKARI_ENTRYPOINT" || return 1
        "$NODE_BIN" -e 'require("fs").renameSync(process.argv[1], process.argv[2])' "$temp" "$AKARI_ENTRYPOINT"
    else
        # Publish the first copy without replacing anything created after preflight.
        "$NODE_BIN" -e 'require("fs").linkSync(process.argv[1], process.argv[2])' "$temp" "$AKARI_ENTRYPOINT"
    fi
)

# ═══════════════════════════════════════════════
#  Main
# ═══════════════════════════════════════════════

if [[ "${AKARI_REF+x}" ]] && ! valid_ref "$AKARI_REF"; then
    err "Invalid AKARI_REF. Use 1–200 ASCII letters, digits, dots, underscores, hyphens or slashes, with no leading hyphen or consecutive dots." >&2
    exit 1
fi

echo "Checking dependencies..."
echo ""

TARGET_OS="$(os)"
if ! check_node; then
    if [[ "$SKIP_DEPS" == "false" ]] && portable_bin="$(install_portable_node "$TARGET_OS" "$(uname -m)")"; then
        export PATH="$portable_bin${PATH:+:$PATH}"
    else
        echo ""
        err "  Node.js の準備に失敗しました。npm install 以降を続行できません。"
        err "  手動で Node.js v20.19 以上（または v22 LTS）を導入してから、再度このインストーラを実行してください。"
        exit 1
    fi
fi

NODE_BIN="$(command -v node)"
case "$NODE_BIN" in
    */*) NODE_DIR="${NODE_BIN%/*}/" ;;
    *)   NODE_DIR=. ;;
esac
if ! NODE_DIR="$(physical_directory_path "$NODE_DIR")"; then
    err "Cannot use the Node.js directory. Choose a different Node.js on PATH and run the installer again." >&2
    exit 1
fi
NODE_BIN="${NODE_DIR%/}/${NODE_BIN##*/}"

TARGET_REF=""
if [[ -f "$INSTALL_DIR/.akari-install-ref" || ! -d "$INSTALL_DIR" || -z "$(ls -A "$INSTALL_DIR")" ]]; then
    TARGET_REF="$(resolve_target_ref)" || exit 1
fi

agent_ok=false
if [[ "$NO_AGENT" != "1" ]]; then
    check_agent && agent_ok=true
fi
check_ffmpeg || true

if [[ "$SKIP_DEPS" == "false" && "$NO_AGENT" != "1" && "$agent_ok" == "false" ]]; then
    echo ""
    warn "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    warn "  AI agent is required."
    warn ""
    warn "  opencode (free, recommended)"
    warn "  Claude Code (paid) — https://claude.ai/install.sh"
    warn "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""
    # /dev/tty はパーミッションビット上は rw に見えても、制御端末を持たない
    # プロセス（コンテナ・CI・パイプ実行）では open(2) 自体が ENXIO で失敗する。
    # -r/-w の事前チェックでは検出できないため、read を直接試みて失敗を拾う。
    if ! read -rp "Install opencode now? [Y/n] " answer 2>/dev/null </dev/tty; then
        answer=n
    fi
    if [[ "${answer:-Y}" =~ ^[Yy] ]]; then
        install_opencode || true
    else
        echo ""
        warn "  Install manually:"
        warn "    curl -fsSL https://opencode.ai/install | bash"
        echo ""
    fi
    check_agent && agent_ok=true
fi

echo ""
if [[ -z "$TARGET_REF" ]]; then
    warn "Directory exists but was not created by this installer: $INSTALL_DIR — skipping download."
    check_app_files "$INSTALL_DIR" || exit 1
    TARGET_REF="$(node -p 'require(process.argv[1]).version' "$INSTALL_DIR/packages/akari-launcher/package.json")"
    INSTALL_SOURCE=existing
    if [[ "${AKARI_INSTALL_SHELL:-}" != "1" ]]; then
        apply_cli_workspaces "$INSTALL_DIR"
    fi
elif [[ -f "$INSTALL_DIR/.akari-install-ref" ]]; then
    info "Repository exists at $INSTALL_DIR"
    info "Fetching updates..."
    if update_install "$TARGET_REF"; then
        info "  Updated to: $TARGET_REF"
    else
        err "Failed to fetch update ($TARGET_REF)"
        exit 1
    fi
else
    info "Downloading $REPO ($TARGET_REF)..."
    if update_install "$TARGET_REF"; then
        info "  Downloaded: $TARGET_REF"
    else
        err "Failed to download $REPO ($TARGET_REF)"
        exit 1
    fi
fi

echo ""
info "Installing npm dependencies..."
# Keep installation caches writable when only AKARI_HOME is writable.
if [[ ! -w "$HOME" ]]; then
    export npm_config_cache="${npm_config_cache:-${NPM_CONFIG_CACHE:-$AKARI_HOME/cache/npm}}"
    export electron_config_cache="${electron_config_cache:-$AKARI_HOME/cache/electron}"
fi
NPM_INSTALL_LOG="$(mktemp "$TMPDIR/akari-npm-install.XXXXXX")"
# Keep optional dependency diagnostics in the log and surface npm's own exit code.
set +e
(cd "$INSTALL_DIR" && ONNXRUNTIME_NODE_INSTALL="${ONNXRUNTIME_NODE_INSTALL-skip}" npm install --no-audit --no-fund --loglevel=verbose) 2>&1 \
    | tee "$NPM_INSTALL_LOG" | grep -vE '^npm (warn|verbose|info|http) '
npm_install_exit="${PIPESTATUS[0]}"
set -e

if [[ "$npm_install_exit" -ne 0 ]]; then
    echo ""
    err "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    err "  インストールに失敗しました（npm install が exit ${npm_install_exit} で終了）"
    err "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""
    warn "  失敗ログの末尾（全文: ${NPM_INSTALL_LOG}）:"
    echo ""
    tail -n 40 "$NPM_INSTALL_LOG" | sed 's/^/    /' >&2
    echo ""
    if grep -qiE 'gyp ERR|node-gyp|xcode-select|xcrun|CommandLineTools|Python was not found|No Xcode or CLT version detected' "$NPM_INSTALL_LOG"; then
        warn "  ネイティブモジュールのビルド（node-gyp）に失敗しているようです。"
        case "$TARGET_OS" in
            macos)
                warn "  Xcode Command Line Tools が未導入だと発生します。次を実行してから再度お試しください:"
                warn "    xcode-select --install" ;;
            linux)
                warn "  Python 3、make、C/C++ コンパイラーを確認し、不足しているものを導入してから再度お試しください。" ;;
        esac
    else
        warn "  次の一手:"
        warn "    1. 上のログで原因を確認する"
        warn "    2. 解消後、次のコマンドで再試行する: cd \"$INSTALL_DIR\" && npm install"
    fi
    echo ""
    exit "$npm_install_exit"
fi
EXPORT_READY=false
if (cd "$INSTALL_DIR" && node --input-type=module -e '
    import { constants } from "node:fs";
    import { access, stat } from "node:fs/promises";
    import { basename } from "node:path";
    import { resolveElectronLauncher } from "./packages/osr-export/src/runner.mjs";
    delete process.env.ELECTRON_OVERRIDE_DIST_PATH;
    const electron = await resolveElectronLauncher({ allowDesktop: false, async probe(path, { kind }) {
        try {
            const entry = await stat(path);
            if (kind === "dist-entry" && basename(path) === "Electron.app") return entry.isDirectory();
            if (!entry.isFile()) return false;
            if (kind === "npm-electron") await access(path, constants.X_OK);
            return true;
        } catch { return false; }
    } });
    process.exitCode = electron.kind === "npm-electron" ? 0 : 1;
'); then
    EXPORT_READY=true
    rm -f -- "$NPM_INSTALL_LOG"
else
    warn "  [!!] Electron is missing or incomplete. Video export requires Electron."
    warn "       Access to GitHub release downloads may be restricted."
    warn "       Re-run npm install in $INSTALL_DIR or set AKARI_OSR_ELECTRON=<path>."
    warn "       npm install log: $NPM_INSTALL_LOG"
fi

if ! write_akari_entrypoint; then
    installation_path_error "$AKARI_ENTRYPOINT"
    exit 1
fi

echo ""
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}  Installation complete!${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

echo -e "  ${BOLD}Installed to:${NC} $INSTALL_DIR"
echo ""

# ─── PATH 登録 ───
SHELL_CONFIG=""
case "$(basename "${SHELL:-bash}")" in
  zsh) SHELL_CONFIG="$HOME/.zshrc" ;;
  bash) SHELL_CONFIG="$HOME/.bashrc" ;;
esac

# Keep the app directory on PATH for scripts that call akari.sh directly.
PATH_LINE="$(printf 'export PATH=%q${PATH:+":$PATH"}:%q' "$AKARI_BIN" "$INSTALL_DIR")"
if [[ -n "$SHELL_CONFIG" ]] && ! grep -Fxq -- "$PATH_LINE" "$SHELL_CONFIG" 2>/dev/null; then
  if { printf '\n# AKARI Video\n%s\n' "$PATH_LINE" >> "$SHELL_CONFIG"; } 2>/dev/null; then
    info "  PATH を通しました: $SHELL_CONFIG"
    warn "  ※ 今開いているターミナルにはまだ反映されていません（akari: command not found になります）"
    warn "     新しいターミナルを開くか、次を実行してから akari を使ってください:"
    warn "       source $SHELL_CONFIG"
  else
    warn "  Could not add AKARI Video to PATH in $SHELL_CONFIG. Use $AKARI_ENTRYPOINT directly."
    SHELL_CONFIG=""
  fi
elif [[ -z "$SHELL_CONFIG" ]]; then
  warn "  PATH の自動登録に対応していないシェルです。手動で以下を PATH に追加してください:"
  warn "    $AKARI_BIN"
fi
export PATH="$AKARI_BIN${PATH:+:$PATH}:$INSTALL_DIR"

# 入口スキルだけをユーザー領域へ配置する（失敗しても本体導入は成功）。
# Keep the installed ref in place while the launcher installs the entry skill.
if [[ "$NO_AGENT" != "1" ]] && ! AKARI_NO_AUTO_UPDATE=1 node "$INSTALL_DIR/$LAUNCHER" skills install --entry >/dev/null 2>&1; then
  warn "入口スキルの配置に失敗しました。akari skills install --entry で再試行できます。"
fi

# Quick start の手順 0 で使う「反映」コマンド（shell config を特定できない場合は汎用文言）
if [[ -n "$SHELL_CONFIG" ]]; then
  PATH_REFRESH_HINT="source $SHELL_CONFIG"
else
  PATH_REFRESH_HINT="PATH に $AKARI_BIN を追加"
fi

# ─── Detect primary AI agent for Quick Start ───
if [[ "$NO_AGENT" != "1" ]] && has claude; then
  AGENT_NAME="Claude Code"
elif [[ "$NO_AGENT" != "1" ]] && has opencode; then
  AGENT_NAME="opencode"
else
  AGENT_NAME="AI エージェント"
fi

echo ""
echo -e "  ${BOLD}Quick start:${NC}"
if [[ "$NO_AGENT" != "1" ]]; then
    echo "    どのフォルダでも AI エージェントに『動画を作りたい』と言えば始まります。"
fi
echo ""
echo -e "    0. 新しいターミナルを開く（または今のターミナルで PATH を反映する）"
echo -e "       ${MUTED}${PATH_REFRESH_HINT}${NC}"
echo ""
echo -e "    1. ヘルプを表示（サブコマンド一覧）"
echo -e "       ${MUTED}akari --help${NC}"
echo ""
echo -e "    2. 作業用ディレクトリを作って移動"
echo -e "       ${MUTED}mkdir ~/my-first-video && cd ~/my-first-video${NC}"
echo ""
preview_step=3
if [[ "$NO_AGENT" != "1" ]]; then
    echo -e "    ${preview_step}. ${AGENT_NAME} を起動（プロジェクトが自動生成される）"
    echo -e "       ${MUTED}akari${NC}"
    echo ""
    preview_step=$((preview_step + 1))
fi
echo -e "    ${preview_step}. 別の端末でプレビューサーバーを起動"
echo -e "       ${MUTED}akari --preview${NC}"
echo ""
echo -e "${MUTED}Docs: https://github.com/$REPO/blob/main/docs/getting-started.ja.md${NC}"
echo ""

"$NODE_BIN" -e '
    const [app, akari, node, ref, akari_home, render_cut, ready, source] = process.argv.slice(1);
    console.log("AKARI_INSTALL_RESULT " + JSON.stringify({
        app, akari, node, ref, akari_home, render_cut, export_ready: ready === "true", source,
    }));
' "$INSTALL_DIR" "$AKARI_ENTRYPOINT" "$NODE_BIN" "$TARGET_REF" "$AKARI_HOME" "$INSTALL_DIR/$RENDER_CUT" "$EXPORT_READY" "$INSTALL_SOURCE"
