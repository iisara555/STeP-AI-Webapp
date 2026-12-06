#!/usr/bin/env bash
# Set the address (and, the first time, the API key) of the organization's own AI server, e.g. Ollama on Colab behind
# a Cloudflare tunnel, for a model with "endpoint" in ai-gateway.json. Run it on the AI gateway server; nothing is
# printed back and the gateway picks the new values up on the next request (no restart).
#
#   bash set-own-server.sh            # paste the new BASE_URL (every time Colab restarts the quick tunnel)
#   bash set-own-server.sh --key      # also type the API key (hidden), first time or after changing it
#   STEP_OWN_SERVER_DIR=~/step-ai-gateway/other bash set-own-server.sh   # another server
set -euo pipefail
dir="${STEP_OWN_SERVER_DIR:-$HOME/step-ai-gateway/colab}"
umask 077
mkdir -p "$dir"
chmod 700 "$dir"

read -r -p "BASE_URL (เช่น https://xxxx.trycloudflare.com/v1): " url
url="${url%%[[:space:]]*}"
url="${url%/}"
case "$url" in
  https://*) ;;
  *) echo "ต้องขึ้นต้นด้วย https://" >&2; exit 1 ;;
esac
case "$url" in */v1) ;; *) url="$url/v1" ;; esac

if [ "${1:-}" = "--key" ] || [ ! -s "$dir/api-key" ]; then
  read -r -s -p "API key (พิมพ์แล้วไม่แสดง): " key
  echo
  [ "${#key}" -ge 8 ] || { echo "key สั้นเกินไป" >&2; exit 1; }
  printf '%s\n' "$key" > "$dir/api-key.new"
  chmod 600 "$dir/api-key.new"
  mv "$dir/api-key.new" "$dir/api-key"
  unset key
fi

printf '%s\n' "$url" > "$dir/base-url.new"
chmod 600 "$dir/base-url.new"
mv "$dir/base-url.new" "$dir/base-url"

# Check the server answers with this key; the key goes in a header read from the file, never on the command line.
code=$(curl -sS -o "$dir/.models.json" -w '%{http_code}' --max-time 20 \
  -H @<(printf 'Authorization: Bearer %s\n' "$(cat "$dir/api-key")") "$url/models" || true)
if [ "$code" = "200" ]; then
  echo "บันทึกแล้ว เซิร์ฟเวอร์ตอบปกติ โมเดลที่มี: $(grep -o '"id":"[^"]*"' "$dir/.models.json" | cut -d'"' -f4 | paste -sd ' ')"
else
  echo "บันทึกแล้ว แต่เซิร์ฟเวอร์ตอบ $code (401 = key ไม่ตรง, 502/530/000 = Tunnel หรือ Ollama ไม่ทำงาน) ระหว่างนี้คำขอจะไปโมเดลสำรอง"
fi
rm -f "$dir/.models.json"
