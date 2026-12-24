#!/usr/bin/env bash
# Sets up the Python of the AI's closed box (docs/python-sandbox.md) in one folder, by default ~/step-python-sandbox:
#   venv/      the machine's own Python 3 (from /usr) with the pinned packages of requirements.txt, hashes checked,
#              wheels only, no dependency resolution at install time
#   mplcache/  matplotlib's font list, built once so a chart does not rebuild it on every call
# Run it as the Gateway's own user, from a checkout of this repository. The old folder is kept as <folder>.previous.
# Then give the Gateway STEP_PYTHON_SANDBOX=systemd and STEP_PYTHON_HOME=<folder> and restart it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
target="${1:-$HOME/step-python-sandbox}"
case "$target" in /*) ;; *) echo "ใส่ที่อยู่เต็มของโฟลเดอร์ เช่น $HOME/step-python-sandbox" >&2; exit 2 ;; esac
python="$(readlink -f "$(command -v python3)")"
case "$python" in
  /usr/*) ;;
  *) echo "ต้องใช้ python3 ของระบบใน /usr (ตอนนี้ได้ $python)" >&2; exit 2 ;;
esac
"$python" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' || {
  echo 'ต้องใช้ Python 3.11 ขึ้นไป' >&2
  exit 2
}
test -x /usr/bin/bwrap || { echo 'ไม่พบ /usr/bin/bwrap: sudo apt install bubblewrap' >&2; exit 2; }
if ! fc-list :lang=th family 2>/dev/null | grep -q .; then
  echo 'คำเตือน: เครื่องนี้ไม่มีฟอนต์ไทย ตัวหนังสือไทยในกราฟจะเป็นกล่อง ติดตั้งด้วย: sudo apt install fonts-thai-tlwg' >&2
fi
new="$target.new-$$"
rm -rf "$new"
trap 'rm -rf "$new"' EXIT
"$python" -m venv "$new/venv"
"$new/venv/bin/python" -m pip install --quiet --disable-pip-version-check --no-cache-dir \
  --require-hashes --only-binary=:all: --no-deps -r "$here/requirements.txt"
mkdir -p "$new/mplcache"
MPLCONFIGDIR="$new/mplcache" MATPLOTLIBRC="$here/../../server/src/gateway/python/matplotlibrc" \
  "$new/venv/bin/python" -I -c 'import numpy, pandas, scipy, openpyxl, tabulate
from matplotlib import font_manager, rcParams
names = {f.name for f in font_manager.fontManager.ttflist}
print("Thai font:", next((n for n in rcParams["font.sans-serif"] if n in names and n != "DejaVu Sans"), "none"))'
chmod -R go-w "$new"
if [ -d "$target" ]; then
  rm -rf "$target.previous"
  mv "$target" "$target.previous"
fi
mv "$new" "$target"
trap - EXIT
echo "ติดตั้งแล้วที่ $target"
echo "ตั้งให้ Gateway: STEP_PYTHON_SANDBOX=systemd และ STEP_PYTHON_HOME=$target แล้วรีสตาร์ต"
