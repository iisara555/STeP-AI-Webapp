#!/usr/bin/env bash
# Outside check for the web machine, run on ANOTHER machine (Homelab): if ik-node-01 is down as a whole, its own
# watchdog cannot speak. Calls one health URL over Tailscale; after FAIL_AFTER misses in a row it tells Telegram once,
# and once more when the machine answers again. Needs bash + curl only.
#   PROBE_ENV=~/.config/step-probe/probe.env deploy/watchdog/probe.sh
set -euo pipefail
env_file="${PROBE_ENV:-$HOME/.config/step-probe/probe.env}"
# shellcheck disable=SC1090
[ -f "$env_file" ] && . "$env_file"
: "${PROBE_URL:?ต้องตั้ง PROBE_URL}" "${PROBE_TELEGRAM_TOKEN_FILE:?ต้องตั้ง PROBE_TELEGRAM_TOKEN_FILE}" "${PROBE_TELEGRAM_CHAT_ID:?ต้องตั้ง PROBE_TELEGRAM_CHAT_ID}"
name="${PROBE_NAME:-ik-node-01}"
fail_after="${PROBE_FAIL_AFTER:-3}"
state="${PROBE_STATE:-$HOME/.local/state/step-probe/state}"
mkdir -p "$(dirname "$state")"
fails=0 alerted=0
[ -f "$state" ] && read -r fails alerted < "$state" || true

tell() {
  local token
  token="$(tr -d '[:space:]' < "$PROBE_TELEGRAM_TOKEN_FILE")"
  curl -fsS -m 15 -o /dev/null "https://api.telegram.org/bot${token}/sendMessage" \
    --data-urlencode "chat_id=${PROBE_TELEGRAM_CHAT_ID}" --data-urlencode "text=$1"
}

if curl -fs -m 10 -o /dev/null "$PROBE_URL"; then
  if [ "$alerted" = 1 ]; then tell "✅ ${name} กลับมาตอบแล้ว (ตรวจจากนอกเครื่อง)" || exit 1; fi
  echo "0 0" > "$state"
  exit 0
fi
fails=$((fails + 1))
if [ "$fails" -ge "$fail_after" ] && [ "$alerted" = 0 ]; then
  if tell "🚨 ${name} ไม่ตอบ ${fails} ครั้งติดกัน (ตรวจจากนอกเครื่อง): เครื่องดับ เน็ตหลุด หรือ Tailscale หลุด"; then alerted=1; fi
fi
echo "$fails $alerted" > "$state"
