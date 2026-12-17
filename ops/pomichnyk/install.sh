#!/usr/bin/env bash
# Ставит забор прохань Саші: скрипт в /opt/ihor/shur/pomichnyk, пользовательские юниты.
# Без root, ничего не пишет в /etc. Повторный запуск безопасен.
#   bash ops/pomichnyk/install.sh
# Откат: systemctl --user disable --now ihor-shur-pomichnyk.timer
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT=/opt/ihor/shur/pomichnyk
UNITS="$HOME/.config/systemd/user"

umask 077
mkdir -p "$ROOT" "$UNITS"
chmod 700 "$ROOT"
cp "$SRC/../cabinet/lib.mjs" "$ROOT/lib.mjs.new" && mv "$ROOT/lib.mjs.new" "$ROOT/lib.mjs"
cp "$SRC/pickup.mjs" "$ROOT/pickup.mjs.new" && mv "$ROOT/pickup.mjs.new" "$ROOT/pickup.mjs"

cp "$SRC/ihor-shur-pomichnyk.service" "$SRC/ihor-shur-pomichnyk.timer" "$UNITS/"
systemctl --user daemon-reload
systemctl --user enable --now ihor-shur-pomichnyk.timer
systemctl --user --no-pager list-timers ihor-shur-pomichnyk.timer
