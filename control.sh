#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

readonly CONFIG=/etc/zerocams-react-update.conf
readonly STATE=/var/lib/zerocams-react-update
readonly CONTROLLER=/usr/local/libexec/zerocams-react-control
readonly UNITS=/etc/systemd/system
readonly SERVICE=zerocams-react-update
readonly BUILD_USER=zerocams-react-build

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
Использование: sudo ./control.sh [enable|disable|update]

  enable   Включить проверку GitHub Release каждые 5 минут
  disable  Выключить автообновление
  update   Вручную собрать и установить последний стабильный Release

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
        if ! id "$BUILD_USER" >/dev/null 2>&1; then
            useradd --system --no-create-home --shell /usr/sbin/nologin "$BUILD_USER"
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

update_site() (
    local mode=$1 repo project destination release tag sha cache temp source index output candidate config
    export GIT_TERMINAL_PROMPT=0
    read_config
    exec 9>"$STATE/update.lock"
    if ! flock -n 9; then
        [[ "$mode" == --auto ]] && exit 0
        fail 'Обновление уже выполняется.'
    fi

    release="$(
        curl --proto '=https' --fail --silent --show-error --retry 2 --max-time 30 \
            --header 'Accept: application/vnd.github+json' \
            "https://api.github.com/repos/$repo/releases/latest" |
        node -e '
            const release = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
            if (release.draft !== false || release.prerelease !== false || !release.published_at ||
                !Number.isSafeInteger(release.id) || typeof release.tag_name !== "string" ||
                !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(release.tag_name)) {
                throw new Error("Invalid GitHub Release");
            }
            console.log(release.id + " " + release.tag_name);
        '
    )" || fail 'Не удалось получить опубликованный GitHub Release.'
    tag=${release#* }
    git check-ref-format "refs/tags/$tag" || fail 'GitHub вернул недопустимый тег.'
    if [[ "$mode" == --auto && -f "$STATE/installed" ]] &&
        [[ "$(cat -- "$STATE/installed")" == "$release" ]]; then
        exit 0
    fi

    printf 'Получаем коммиты релиза %s.\n' "$tag"
    cache="$STATE/repository.git"
    if [[ ! -d "$cache" ]]; then
        git init --bare --quiet "$cache"
    fi
    git --git-dir="$cache" fetch --no-tags --depth=1 "https://github.com/$repo.git" \
        "+refs/tags/$tag:refs/zerocams-react/release"
    sha="$(git --git-dir="$cache" rev-parse 'refs/zerocams-react/release^{commit}')"

    temp="$(mktemp -d)"
    candidate=
    trap 'if [[ -n "$candidate" ]]; then rm -f -- "$candidate"; fi; rm -rf -- "$temp"' EXIT
    source="$temp/source"
    index="$temp/git-index"
    mkdir -- "$source"
    GIT_INDEX_FILE="$index" git --git-dir="$cache" read-tree "$sha"
    GIT_INDEX_FILE="$index" git --git-dir="$cache" --work-tree="$source" \
        checkout-index --all --prefix="$source/"
    for config in .env .env.local .env.production .env.production.local; do
        if [[ -f "$project/$config" && ! -e "$source/$config" && ! -L "$source/$config" ]]; then
            install -m 0600 "$project/$config" "$source/$config"
        fi
    done

    chown -R -- "$BUILD_USER" "$temp"
    (
        cd -- "$source"
        build_env=(env -i PATH="$PATH" HOME="$temp" npm_config_cache="$temp/npm-cache")
        runuser -u "$BUILD_USER" -- "${build_env[@]}" npm ci
        runuser -u "$BUILD_USER" -- "${build_env[@]}" npm run build
    )

    output="$source/dist"
    [[ ! -L "$output" && ! -L "$output/index.html" && -s "$output/index.html" ]] \
        || fail 'Сборка не создала dist/index.html.'
    validate_destination
    install -d -m 0755 -- "$destination"
    # Copy the new assets before making their entry point visible.
    rsync -rp --delay-updates --chmod=D755,F644 --exclude='/index.html' -- "$output/" "$destination/"
    candidate="$(mktemp -- "$destination/.index.html.XXXXXX")"
    install -m 0644 -- "$output/index.html" "$candidate"
    mv -fT -- "$candidate" "$destination/index.html"
    candidate=
    printf '%s\n' "$release" > "$STATE/installed.new"
    mv -f -- "$STATE/installed.new" "$STATE/installed"
    printf 'Релиз %s (%s) установлен в %s.\n' "$tag" "$sha" "$destination"
)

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
