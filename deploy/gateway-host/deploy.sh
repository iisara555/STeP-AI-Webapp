#!/usr/bin/env bash
# Deploy (or roll back) the Cloud Workspace web app on the Gateway host in one command, the same steps every time:
#   encrypted backup → checkout both trees → npm ci only if the lockfile changed → build the web app with its required settings
#   beside the live one → wait until no staff answer is running → restart step-gateway → check health → publish the
#   new web app, or roll back by itself on failure.
#
#   deploy/gateway-host/deploy.sh <commit>        deploy a commit that is on origin/main
#   deploy/gateway-host/deploy.sh --rollback      go back to the commit before the last deploy
#   deploy/gateway-host/deploy.sh --dry-run <c>   print the plan, change nothing
#   options: --force (restart without waiting for running answers), --wait-min N (default 10)
#
# Run from any checkout; it works on the trees below. Never prints secrets: the Google client id is read from the
# Gateway env file only to build the web app and to check that the build carries it (a build without it shows the
# "ระบบยังไม่เปิดให้เข้าใช้งานจริง" page, 2026-12-04). The result goes to Telegram when the watchdog is set up.
# The data backup is always AES-256-GCM encrypted with the key in STEP_DEPLOY_BACKUP_KEY_FILE; with no usable key the
# deploy stops before anything changes (docs/backup-restore-drill.md). There is no switch for an unencrypted backup.
set -Eeuo pipefail

HOST_TREE="${STEP_DEPLOY_HOST_TREE:-$HOME/step-gateway-host}"     # the systemd Gateway runs from here
WEB_TREE="${STEP_DEPLOY_WEB_TREE:-$HOME/step-gateway-tools}"      # nginx serves $WEB_TREE/web/dist
ENV_FILE="${STEP_DEPLOY_ENV_FILE:-$HOME/step-gateway-trial/gateway-host.env}"
DATA_DIR="${STEP_DEPLOY_DATA_DIR:-$HOME/step-gateway-data}"
BACKUPS="${STEP_DEPLOY_BACKUPS:-$HOME/step-gateway-backups-predeploy}"
ARCHIVE="${STEP_DEPLOY_ARCHIVE:-$HOME/step-gateway-backups-predeploy-archive}"  # backups past the newest 10 move here
WEB_DIST_KEEP="${STEP_DEPLOY_WEB_DIST_KEEP:-10}"                   # keep this many newest web-dist-* rollback builds
HISTORY="${STEP_DEPLOY_HISTORY:-$HOME/step-gateway-trial/deploy-history.log}"
NODE_BIN="${STEP_DEPLOY_NODE_BIN:-$HOME/.local/node-v24/bin}"
UNIT="${STEP_DEPLOY_UNIT:-step-gateway}"
HEALTH="${STEP_DEPLOY_HEALTH:-http://127.0.0.1:8787/healthz http://127.0.0.1:8090/gateway/healthz}"
WATCH_ENV="${STEP_WATCH_ENV:-$HOME/.config/step-watchdog/watchdog.env}"
BUILD_IMAGE="${STEP_DEPLOY_BUILD_IMAGE:-node:24-alpine}"
LOCK="${STEP_DEPLOY_LOCK:-$HOME/.cache/step-deploy.lock}"
HEALTH_TRIES="${STEP_DEPLOY_HEALTH_TRIES:-30}"                     # × 2 s per URL
KEY_FILE="${STEP_DEPLOY_BACKUP_KEY_FILE:-$HOME/.config/step-backup/backup.key}"  # base64 of 32 bytes, 0600, off the backup disk folders

dry=0 force=0 rollback=0 wait_min=10 target=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --force) force=1 ;;
    --rollback) rollback=1 ;;
    --wait-min) wait_min="$2"; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    -*) echo "ไม่รู้จัก $1" >&2; exit 2 ;;
    *) target="$1" ;;
  esac
  shift
done

say() { printf '%s %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
die() { say "หยุด: $*" >&2; tell "❌ deploy หยุด: $*"; exit 1; }
run() { if [ "$dry" = 1 ]; then say "[dry-run] $*"; else "$@"; fi; }

tell() {
  [ "$dry" = 1 ] && return 0
  [ -f "$WATCH_ENV" ] || return 0
  local token_file chat
  token_file="$(sed -n 's/^STEP_WATCH_TELEGRAM_TOKEN_FILE=//p' "$WATCH_ENV" | tail -1)"
  chat="$(sed -n 's/^STEP_WATCH_TELEGRAM_CHAT_ID=//p' "$WATCH_ENV" | tail -1)"
  [ -n "$token_file" ] && [ -n "$chat" ] && [ -f "$token_file" ] || return 0
  curl -fsS -m 15 -o /dev/null "https://api.telegram.org/bot$(tr -d '[:space:]' < "$token_file")/sendMessage" \
    --data-urlencode "chat_id=$chat" --data-urlencode "text=$1" || say "ส่ง Telegram ไม่สำเร็จ"
}

env_value() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

mkdir -p "$(dirname "$LOCK")"
exec 9>"$LOCK"
flock -n 9 || { echo "มี deploy อื่นกำลังทำอยู่" >&2; exit 1; }

[ -d "$HOST_TREE/.git" ] || [ -f "$HOST_TREE/.git" ] || die "ไม่พบ $HOST_TREE"
[ -d "$WEB_TREE/.git" ] || [ -f "$WEB_TREE/.git" ] || die "ไม่พบ $WEB_TREE"
[ -f "$ENV_FILE" ] || die "ไม่พบ $ENV_FILE"

# The backup key: checked before anything is fetched or moved. Only its path is ever printed, never its content.
# The command it suggests uses set -C, so running it again can never overwrite a key that old backups need.
check_backup_key() {
  local how="สร้างคีย์: (umask 077; set -C; mkdir -p \"$(dirname "$KEY_FILE")\" && openssl rand -base64 32 > \"$KEY_FILE\") แล้วเก็บสำเนาคีย์ไว้นอกเครื่องก่อน deploy (docs/backup-restore-drill.md)"
  [ -f "$KEY_FILE" ] || die "ไม่พบคีย์เข้ารหัสไฟล์สำรอง $KEY_FILE จึงไม่ deploy เพราะไฟล์สำรองต้องเข้ารหัสทุกครั้ง — $how"
  [ -r "$KEY_FILE" ] || die "อ่านคีย์เข้ารหัสไฟล์สำรอง $KEY_FILE ไม่ได้"
  local mode
  mode="$(stat -c %a "$KEY_FILE" 2>/dev/null || stat -f %Lp "$KEY_FILE")"
  [ $((8#$mode & 8#077)) = 0 ] || die "คีย์เข้ารหัสไฟล์สำรอง $KEY_FILE เปิดให้คนอื่นอ่านได้ (สิทธิ์ $mode) ต้องเป็นของเจ้าของคนเดียว: chmod 600 \"$KEY_FILE\""
  local real dir
  real="$(realpath "$KEY_FILE")"
  for dir in "$DATA_DIR" "$BACKUPS" "$ARCHIVE"; do
    dir="$(realpath -m "$dir")"
    case "$real" in "$dir"/*) die "คีย์เข้ารหัสไฟล์สำรองต้องไม่อยู่ใน $dir (ถ้าอยู่ที่เดียวกับไฟล์สำรอง การเข้ารหัสไม่ช่วยอะไร)" ;; esac
  done
  [ "$(tr -d '[:space:]' < "$KEY_FILE" | base64 -d 2>/dev/null | wc -c | tr -d ' ')" = 32 ] ||
    die "คีย์เข้ารหัสไฟล์สำรอง $KEY_FILE ไม่ใช่ base64 ของ 32 ไบต์ — $how"
}
check_backup_key

current="$(git -C "$HOST_TREE" rev-parse HEAD)"
web_current="$(git -C "$WEB_TREE" rev-parse HEAD)"
[ "$current" = "$web_current" ] || say "คำเตือน: สองที่อยู่คนละ commit (${current:0:7} / ${web_current:0:7})"

if [ "$rollback" = 1 ]; then
  [ -f "$HISTORY" ] || die "ยังไม่มีประวัติ deploy ให้ย้อน"
  # history line: <stamp> <from> <to> <result>
  target="$(awk '$4=="ok" {from=$2} END {print from}' "$HISTORY")"
  [ -n "$target" ] || die "ไม่พบ deploy ที่สำเร็จในประวัติ"
fi
[ -n "$target" ] || die "ระบุ commit ที่จะ deploy หรือ --rollback"

run git -C "$HOST_TREE" fetch -q origin
run git -C "$WEB_TREE" fetch -q origin
sha="$(git -C "$HOST_TREE" rev-parse --verify "$target^{commit}" 2>/dev/null)" || die "ไม่พบ commit $target"
if [ "$rollback" = 0 ]; then
  git -C "$HOST_TREE" merge-base --is-ancestor "$sha" origin/main || die "${sha:0:7} ยังไม่อยู่บน main"
fi
[ "$sha" != "$current" ] || { say "อยู่ที่ ${sha:0:7} แล้ว ไม่ต้องทำอะไร"; exit 0; }

client_id="$(env_value STEP_GOOGLE_CLIENT_ID)"
[ -n "$client_id" ] || die "ไม่มี STEP_GOOGLE_CLIENT_ID ใน env ของ Gateway จะ build เว็บไม่ได้"
# One organization domain → Google's button lists only its accounts (a personal Gmail on a phone stays hidden).
google_hd="$(env_value STEP_ALLOWED_DOMAINS | tr ',' ' ' | xargs)"
case "$google_hd" in *" "*) google_hd="" ;; esac
lock_changed=0
git -C "$HOST_TREE" diff --quiet "$current" "$sha" -- package-lock.json || lock_changed=1
asr_changed=0
git -C "$HOST_TREE" diff --quiet "$current" "$sha" -- server/src/meeting-asr deploy/thai-asr || asr_changed=1
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
say "deploy ${current:0:7} → ${sha:0:7} (npm ci: $([ $lock_changed = 1 ] && echo ต้อง || echo ไม่ต้อง))"

# 1. Backups: data (SQLite online backup, encrypted) and the web build now being served, so a rollback needs no
#    rebuild. The web build is public code, so it stays a plain copy.
run mkdir -p "$BACKUPS"
if [ "$dry" = 1 ]; then
  say "[dry-run] backup ข้อมูลแบบเข้ารหัสด้วยคีย์ $KEY_FILE → $BACKUPS"
else
  backup_out="$("$NODE_BIN/node" "$HOST_TREE/scripts/backup-workspace-data.mjs" backup --data "$DATA_DIR" --out "$BACKUPS" \
    --keep 10 --archive "$ARCHIVE" --encrypt-key-file "$KEY_FILE")" || die "backup ข้อมูลไม่สำเร็จ ยังไม่ได้เปลี่ยนอะไร"
  case "$backup_out" in
    *'"encrypted":true'*) say "backup ข้อมูลแล้ว (เข้ารหัส): $backup_out" ;;
    *) die "backup ข้อมูลไม่ได้เข้ารหัส ยังไม่ได้เปลี่ยนอะไร" ;;
  esac
fi
if [ -d "$WEB_TREE/web/dist" ] && [ ! -d "$BACKUPS/web-dist-${web_current:0:7}" ]; then
  run cp -a "$WEB_TREE/web/dist" "$BACKUPS/web-dist-${web_current:0:7}"
fi

# Put a tree back where it was (used when a later step fails).
restore_tree() {
  git -C "$1" checkout -q --detach "$2"
  git -C "$1" submodule update -q --init --recursive
}
web_moved=0 host_moved=0
die() {
  say "หยุด: $*" >&2
  [ "$web_moved" = 1 ] && restore_tree "$WEB_TREE" "$web_current"
  [ "$host_moved" = 1 ] && restore_tree "$HOST_TREE" "$current"
  rm -rf "$WEB_TREE/web/dist-next"
  tell "❌ deploy ${sha:0:7} หยุด: $* (เว็บเดิมยังทำงาน)"
  exit 1
}

# 2. Web app, built beside the live one (dist-next) while the old Gateway and web keep serving.
#    nginx mounts web/dist itself, so the folder is never replaced, only its contents.
next="$WEB_TREE/web/dist-next"
saved="$BACKUPS/web-dist-${sha:0:7}"
run git -C "$WEB_TREE" checkout -q --detach "$sha"; web_moved=1
run git -C "$WEB_TREE" submodule update -q --init --recursive
if [ "$lock_changed" = 1 ]; then
  run docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$WEB_TREE:$WEB_TREE" -w "$WEB_TREE" "$BUILD_IMAGE" \
    npm ci --no-audit --no-fund || die "npm ci ของเว็บไม่สำเร็จ"
fi
run rm -rf "$next"
if [ "$rollback" = 1 ] && [ -d "$saved" ]; then
  run cp -a "$saved" "$next"
else
  run docker run --rm --network none -u "$(id -u):$(id -g)" -e HOME=/tmp \
    -e VITE_GATEWAY_URL=/gateway -e VITE_GOOGLE_CLIENT_ID="$client_id" -e VITE_GOOGLE_HD="$google_hd" \
    -e VITE_SUPABASE_URL= -e VITE_SUPABASE_PUBLISHABLE_KEY= \
    -v "$WEB_TREE:$WEB_TREE" -w "$WEB_TREE/web" "$BUILD_IMAGE" npm run build -- --outDir dist-next --emptyOutDir ||
    die "build เว็บไม่สำเร็จ"
fi
if [ "$dry" = 0 ]; then
  [ -f "$next/index.html" ] || die "build เว็บไม่มี index.html"
  grep -rqF "$client_id" "$next" || die "เว็บที่ build ไม่มี Google client id (พนักงานจะเข้าไม่ได้)"
  grep -rqF '/gateway' "$next" || die "เว็บที่ build ไม่ได้ชี้ไป /gateway"
fi

# 3. Wait for running staff answers to finish (the Gateway logs `runtimes running=… busy=N` when it changes).
busy() {
  journalctl --user -u "$UNIT" -n 400 -o cat --no-pager 2>/dev/null |
    sed -n 's/.*runtimes running=[0-9]*\/[0-9]* busy=\([0-9]*\).*/\1/p' | tail -1
}
if [ "$force" = 0 ] && [ "$dry" = 0 ]; then
  deadline=$(( $(date +%s) + wait_min * 60 ))
  while :; do
    n="$(busy)"; n="${n:-0}"
    [ "$n" = 0 ] && break
    [ "$(date +%s)" -ge "$deadline" ] && die "ยังมีคำตอบกำลังทำ $n งานหลังรอ $wait_min นาที (ใช้ --force เพื่อ restart เลย)"
    say "รอคำตอบที่กำลังทำ $n งาน"
    sleep 10
  done
fi

# 4. Gateway: checkout, npm ci if needed, restart, health.
healthy() {
  local url i
  for url in $HEALTH; do
    for i in $(seq 1 "$HEALTH_TRIES"); do curl -fsS -m 5 -o /dev/null "$url" && continue 2; sleep 2; done
    say "ไม่ผ่าน: $url"; return 1
  done
}
run git -C "$HOST_TREE" checkout -q --detach "$sha"; host_moved=1
run git -C "$HOST_TREE" submodule update -q --init --recursive
if [ "$lock_changed" = 1 ]; then
  run env PATH="$NODE_BIN:$PATH" npm --prefix "$HOST_TREE" ci --no-audit --no-fund || die "npm ci ของ Gateway ไม่สำเร็จ"
fi
run systemctl --user restart "$UNIT"

# Keep only the newest $WEB_DIST_KEEP saved web builds under $BACKUPS; never delete the current/previous pair or data backups.
prune_web_dist() {
  case "$WEB_DIST_KEEP" in ''|*[!0-9]*|0) return 0 ;; esac
  local kept=0 d base
  while IFS= read -r d; do
    [ -d "$d" ] || continue
    base="$(basename "$d")"
    if [ "$base" = "web-dist-${sha:0:7}" ] || [ "$base" = "web-dist-${web_current:0:7}" ]; then
      kept=$((kept + 1))
      continue
    fi
    if [ "$kept" -lt "$WEB_DIST_KEEP" ]; then
      kept=$((kept + 1))
    else
      rm -rf "$d"
    fi
  done < <(ls -1dt "$BACKUPS"/web-dist-* 2>/dev/null || true)
}

if [ "$dry" = 1 ] || healthy; then
  # 5. Publish the new web app into the live folder. Old hashed files stay 30 days so tabs opened before keep working.
  if [ "$dry" = 0 ]; then
    mkdir -p "$WEB_TREE/web/dist"
    find "$WEB_TREE/web/dist" -mindepth 1 -maxdepth 1 ! -name assets -exec rm -rf {} +
    cp -a "$next/." "$WEB_TREE/web/dist/"
    find "$WEB_TREE/web/dist/assets" -type f -mtime +30 -delete 2>/dev/null || true
    rm -rf "$next"
    [ -d "$BACKUPS/web-dist-${sha:0:7}" ] || cp -a "$WEB_TREE/web/dist" "$BACKUPS/web-dist-${sha:0:7}"
    touch "$BACKUPS/web-dist-${sha:0:7}" 2>/dev/null || true
    [ -d "$BACKUPS/web-dist-${web_current:0:7}" ] && touch "$BACKUPS/web-dist-${web_current:0:7}" 2>/dev/null || true
    prune_web_dist
    echo "$stamp $current $sha ok" >> "$HISTORY"
  fi
  say "สำเร็จ: ${sha:0:7} ทำงานแล้ว (พนักงานกด Ctrl+Shift+R ถ้าเห็นหน้าขาว)"
  [ "$asr_changed" = 1 ] && say "หมายเหตุ: โค้ดถอดเสียงเปลี่ยน ต้อง recreate container ถอดเสียงแยก (docs/meeting-audio.md)"
  tell "✅ deploy ${sha:0:7} สำเร็จ$([ "$rollback" = 1 ] && echo ' (ย้อนกลับ)')"
  exit 0
fi

say "health ไม่ผ่าน ย้อนกลับไป ${current:0:7}"
echo "$stamp $current $sha failed" >> "$HISTORY"
restore_tree "$HOST_TREE" "$current"
restore_tree "$WEB_TREE" "$web_current"
rm -rf "$next"
[ "$lock_changed" = 1 ] && env PATH="$NODE_BIN:$PATH" npm --prefix "$HOST_TREE" ci --no-audit --no-fund
systemctl --user restart "$UNIT"
if healthy; then
  tell "⚠️ deploy ${sha:0:7} ไม่ผ่าน health ย้อนกลับ ${current:0:7} แล้ว เว็บใช้ได้"
  say "ย้อนกลับสำเร็จ (เว็บหน้าเดิมไม่ได้ถูกเปลี่ยน)"
else
  tell "🚨 deploy ${sha:0:7} ไม่ผ่าน และย้อนกลับแล้วก็ยังไม่ผ่าน ต้องดูเครื่องด่วน"
  say "ย้อนกลับแล้วยังไม่ผ่าน ต้องดูเครื่อง"
fi
exit 1
