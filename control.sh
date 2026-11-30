#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

readonly CONFIG=/etc/zerocams-react-update.conf
readonly STATE=/var/lib/zerocams-react-update
readonly CONTROLLER=/usr/local/libexec/zerocams-react-control
readonly UNITS=/etc/systemd/system
readonly SERVICE=zerocams-react-update
readonly ASSET_WAIT_SECONDS=180
readonly ASSET_POLL_SECONDS=10

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
Использование: sudo ./control.sh [enable|disable|update]

  enable   Включить проверку GitHub Release каждые 5 минут
  disable  Выключить автообновление
  update   Вручную установить сборку последнего стабильного Release

Без команды открывается меню. При первой настройке скрипт спросит
каталог сайта. Для включения автообновления нужен systemd.
EOF
}

validate_destination() {
    [[ "$destination" != / && "$destination/" != "$project/"* && "$project/" != "$destination/"* ]] \
        || fail 'Каталог сайта должен быть отдельным от каталога исходников.'
    [[ "$(realpath -m -- "$destination")" == "$destination" ]] \
        || fail "Каталог сайта изменился: $destination."
    [[ ! -e "$destination" || -d "$destination" ]] || fail "Это не каталог: $destination."
}

read_config() {
    local -a values
    mapfile -t values < "$CONFIG"
    [[ "${#values[@]}" == 3 ]] || fail "Неверный формат $CONFIG."
    repo=${values[0]}
    project=${values[1]}
    destination=${values[2]}
    [[ "$repo" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$ && "$project" == /* && "$destination" == /* ]] \
        || fail "Неверные пути или репозиторий в $CONFIG."
    validate_destination
}

configure() {
    local project origin repo destination
    project="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
    origin="$(git -C "$project" remote get-url origin)" || fail 'Не удалось прочитать Git origin.'
    case "$origin" in
        https://github.com/*) repo=${origin#https://github.com/} ;;
        git@github.com:*) repo=${origin#git@github.com:} ;;
        ssh://git@github.com/*) repo=${origin#ssh://git@github.com/} ;;
        *) fail 'Для обновления нужен GitHub-репозиторий в origin.' ;;
    esac
    repo=${repo%.git}
    [[ "$repo" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$ ]] || fail 'Не удалось определить имя репозитория.'

    printf 'Куда устанавливать сборку? [/var/www/zerocams] ' >&2
    read -r destination || fail 'Каталог сайта не указан.'
    destination="$(realpath -m -- "${destination:-/var/www/zerocams}")"
    validate_destination
    [[ "$project" != *$'\n'* && "$destination" != *$'\n'* ]] || fail 'Пути не должны содержать перевод строки.'
    printf '%s\n' "$repo" "$project" "$destination" > "$CONFIG"
}

ensure_setup() {
    install -d -m 0700 "$STATE"
    (
        flock 9
        if [[ ! -f "$CONFIG" ]]; then
            configure
        fi
    ) 9>"$STATE/setup.lock"
}

enable_updates() {
    local source
    source="$(realpath -- "${BASH_SOURCE[0]}")"
    install -D -m 0755 "$source" "$CONTROLLER"
    cat > "$UNITS/$SERVICE.service" <<EOF
[Unit]
Description=Update ZeroCams frontend from a GitHub Release
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=$CONTROLLER --auto
TimeoutStartSec=20min
EOF
    cat > "$UNITS/$SERVICE.timer" <<EOF
[Unit]
Description=Check for a ZeroCams frontend Release every 5 minutes

[Timer]
OnActiveSec=10s
OnCalendar=*:0/5
Persistent=true
Unit=$SERVICE.service

[Install]
WantedBy=timers.target
EOF
    chmod 0644 "$UNITS/$SERVICE.service" "$UNITS/$SERVICE.timer"
    systemctl daemon-reload
    systemctl enable --now "$SERVICE.timer"
    printf 'Автообновление включено. Журнал: journalctl -u %s.service\n' "$SERVICE"
}

release_asset() {
    curl --proto '=https' --fail --silent --show-error --max-time 15 \
        --header 'Accept: application/vnd.github+json' \
        "https://api.github.com/repos/$repo/releases/$1" |
    python3 -c '
import json
import re
import sys

release = json.load(sys.stdin)
tag = release["tag_name"]
if (release["draft"] or release["prerelease"] or not release["published_at"]
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]*", tag)):
    sys.exit("Expected a published stable release.")
asset = next((item for item in release["assets"]
              if item["name"] == f"build-{tag}.zip" and item["state"] == "uploaded"), None)
if asset is None:
    print(tag)
else:
    repo = sys.argv[1]
    url = f"https://github.com/{repo}/releases/download/{tag}/build-{tag}.zip"
    if asset["browser_download_url"] != url:
        sys.exit("Unexpected release asset URL.")
    identity = asset.get("digest") or "id:" + str(asset["id"])
    print(tag, identity, url)
' "$repo"
}

extract_asset() {
    python3 - "$@" <<'PYZIP'
import hashlib
from pathlib import Path, PurePosixPath
import shutil
import stat
import sys
from zipfile import ZipFile

archive, output = map(Path, sys.argv[1:3])
identity = sys.argv[3]
if identity.startswith("sha256:"):
    with archive.open("rb") as source:
        actual = "sha256:" + hashlib.file_digest(source, "sha256").hexdigest()
    if actual != identity:
        sys.exit("Release archive digest mismatch.")

with ZipFile(archive) as bundle:
    entries = bundle.infolist()
    roots = {entry.filename.split("/", 1)[0] for entry in entries}
    if roots not in ({"dist"}, {"build"}):
        sys.exit("Expected a single dist/ or build/ directory in the release archive.")
    seen = set()
    for entry in entries:
        name = PurePosixPath(entry.filename)
        mode = stat.S_IFMT(entry.external_attr >> 16)
        if (name.is_absolute() or ".." in name.parts or "\\" in entry.filename
                or name in seen or mode not in (0, stat.S_IFREG, stat.S_IFDIR)):
            sys.exit(f"Invalid release archive entry: {entry.filename!r}")
        seen.add(name)
        target = output.joinpath(*name.parts[1:])
        if entry.is_dir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(entry) as source, target.open("xb") as dest:
                shutil.copyfileobj(source, dest)
PYZIP
}

update_site() (
    local mode=$1 repo project destination release tag found_tag identity url deadline temp output candidate marker
    shift
    if [[ "$mode" == deploy-release ]]; then
        repo=$1
        tag=$2
        destination="$(realpath -m -- "$3")"
        project="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
        [[ "$repo" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$ && "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ ]] \
            || fail 'Неверный репозиторий или тег GitHub Release.'
        validate_destination
        install -d -m 0700 "$STATE"
    else
        read_config
    fi
    exec 9>"$STATE/update.lock"
    if [[ "$mode" == --auto ]]; then
        flock -n 9 || exit 0
    else
        flock -w "$((ASSET_WAIT_SECONDS + 120))" 9 || fail 'Другое обновление ещё выполняется.'
    fi

    if [[ "$mode" == deploy-release ]]; then
        release="$(release_asset "tags/$tag")" || fail "Не удалось получить GitHub Release $tag."
    else
        release="$(release_asset latest)" || fail 'Не удалось получить последний GitHub Release.'
        tag=${release%% *}
    fi
    deadline=$((SECONDS + ASSET_WAIT_SECONDS))
    while [[ "$release" == "$tag" ]]; do
        if (( SECONDS >= deadline )); then
            printf 'Архив build-%s.zip ещё готовится.
' "$tag" >&2
            [[ "$mode" == --auto ]] && exit 0
            fail 'Повторите установку после загрузки архива в GitHub Release.'
        fi
        printf 'Ждём build-%s.zip в GitHub Release…
' "$tag"
        sleep "$ASSET_POLL_SECONDS"
        release="$(release_asset "tags/$tag")" || release=$tag
    done
    read -r found_tag identity url <<< "$release"
    [[ "$found_tag" == "$tag" && -n "$identity" && -n "$url" ]] || fail 'GitHub вернул другой релиз или неполные данные архива.'
    marker="$(printf '%s
' "$repo $tag $identity" "$destination")"
    if [[ "$mode" != update && -s "$destination/index.html" && -f "$STATE/installed" ]] &&
        [[ "$(cat -- "$STATE/installed")" == "$marker" ]]; then
        exit 0
    fi

    temp="$(mktemp -d)"
    candidate=
    trap 'if [[ -n "$candidate" ]]; then rm -f -- "$candidate"; fi; rm -rf -- "$temp"' EXIT
    output="$temp/site"
    printf 'Скачиваем build-%s.zip из GitHub Release.
' "$tag"
    curl --proto '=https' --proto-redir '=https' --location --fail --silent --show-error \
        --retry 2 --retry-max-time 120 --max-time 90 --output "$temp/release.zip" "$url"
    extract_asset "$temp/release.zip" "$output" "$identity"
    [[ -f "$output/index.html" && -s "$output/index.html" ]] || fail 'В архиве отсутствует index.html.'
    validate_destination
    install -d -m 0755 -- "$destination"
    # Copy the new assets before making their entry point visible.
    rsync -rp --delay-updates --chmod=D755,F644 --exclude='/index.html' -- "$output/" "$destination/"
    candidate="$(mktemp -- "$destination/.index.html.XXXXXX")"
    install -m 0644 -- "$output/index.html" "$candidate"
    mv -fT -- "$candidate" "$destination/index.html"
    candidate=
    printf '%s\n' "$marker" > "$STATE/installed.new"
    mv -f -- "$STATE/installed.new" "$STATE/installed"
    printf 'Релиз %s установлен в %s.\n' "$tag" "$destination"
)

if [[ "${1:-}" == deploy-release ]]; then
    (( EUID == 0 )) || fail 'Запустите через sudo.'
    (( $# == 4 )) || fail 'Укажите репозиторий, тег и каталог сайта.'
    update_site "$@"
    exit
fi
(( $# <= 1 )) || fail 'Укажите одну команду. См. ./control.sh --help.'
action=${1:-}
case "$action" in
    -h|--help) usage; exit 0 ;;
    '')
        [[ -t 0 ]] || fail 'Укажите команду enable, disable или update.'
        cat <<'EOF'
ZeroCams
  1. Выключить автообновление
  2. Включить автообновление
  3. Вручную обновить
  0. Выход
EOF
        read -r -p 'Выбор: ' choice || exit 0
        case "$choice" in
            0) exit 0 ;;
            1) action=disable ;;
            2) action=enable ;;
            3) action=update ;;
            *) fail 'Неизвестный пункт меню.' ;;
        esac
        ;;
esac

(( EUID == 0 )) || fail 'Запустите через sudo.'
case "$action" in
    enable)
        ensure_setup
        enable_updates
        ;;
    disable)
        if [[ -f "$UNITS/$SERVICE.timer" ]]; then
            systemctl disable --now "$SERVICE.timer"
        fi
        printf 'Автообновление выключено.\n'
        ;;
    update)
        ensure_setup
        update_site update
        ;;
    --auto)
        update_site --auto
        ;;
    *) fail 'Неизвестная команда. См. ./control.sh --help.' ;;
esac
