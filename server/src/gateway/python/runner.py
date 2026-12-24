# Runs one piece of the AI's Python inside the closed box (python-sandbox.ts, docs/python-sandbox.md).
# The Gateway starts it as `python -I -B /opt/step/runner.py` in a fresh Bubblewrap sandbox: no network, a tmpfs
# working folder /work, the chosen Workspace files read-only in /in, and this folder read-only in /opt/step.
# The code comes on stdin. stdout/stderr are the code's own. Files the code leaves in /work go back to the Gateway on
# fd 3, one JSON line each; the Gateway checks every name, kind and size again, so nothing here is trusted.
import base64
import hashlib
import json
import os
import shutil
import sys
import traceback

MAX_FILES = 10
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_TOTAL_BYTES = 20 * 1024 * 1024
KEEP = {'.png', '.jpg', '.jpeg', '.svg', '.webp', '.pdf', '.csv', '.tsv', '.xlsx', '.json', '.txt', '.md', '.html'}
PICTURES = {'.png', '.jpg', '.jpeg', '.svg', '.webp'}

out = os.fdopen(os.dup(3), 'w', encoding='utf-8')
os.close(3)
code = sys.stdin.read()
sys.stdin.close()
sys.stdin = open(os.devnull, encoding='utf-8')

# A font list matplotlib already built at install time, so a chart does not rebuild it on every call.
cache = '/opt/step-env/mplcache'
if os.path.isdir(cache):
    shutil.copytree(cache, os.environ.get('MPLCONFIGDIR', '/tmp/matplotlib'), dirs_exist_ok=True)


def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 16), b''):
            h.update(block)
    return h.hexdigest()


inputs = {}
for name in sorted(os.listdir('/in')):
    source = os.path.join('/in', name)
    if os.path.isfile(source) and not os.path.islink(source):
        shutil.copyfile(source, name)
        inputs[name] = digest(name)

status = 0
scope = {'__name__': '__main__', '__file__': '/work/main.py', '__builtins__': __builtins__}
try:
    exec(compile(code, 'main.py', 'exec'), scope)
except SystemExit as stop:
    status = stop.code if isinstance(stop.code, int) else (0 if stop.code is None else 1)
except BaseException:
    kind, error, tb = sys.exc_info()
    # Only the code's own frames: the runner's line is noise for the AI.
    traceback.print_exception(kind, error, tb.tb_next if tb else tb)
    status = 1

# A chart drawn but never saved (plt.show() does nothing here) is saved for the employee as figure-N.png.
try:
    pyplot = sys.modules.get('matplotlib.pyplot')
    if pyplot is not None:
        made = any(
            os.path.splitext(n)[1].lower() in PICTURES and n not in inputs for n in os.listdir('.')
        )
        if not made:
            for number in pyplot.get_fignums():
                pyplot.figure(number).savefig(f'figure-{number}.png', dpi=150, bbox_inches='tight')
except BaseException:
    traceback.print_exc()

try:
    sys.stdout.flush()
    sys.stderr.flush()
except BaseException:
    pass

sent = 0
total = 0
skipped = []
for root, dirs, files in os.walk('/work'):
    depth = os.path.relpath(root, '/work').count(os.sep)
    dirs[:] = sorted(d for d in dirs if not d.startswith('.') and d != '__pycache__' and depth < 2)
    for name in sorted(files):
        path = os.path.join(root, name)
        rel = os.path.relpath(path, '/work')
        if name.startswith('.') or os.path.islink(path) or not os.path.isfile(path):
            continue
        if rel in inputs and digest(path) == inputs[rel]:
            continue
        if os.path.splitext(name)[1].lower() not in KEEP:
            skipped.append({'name': rel, 'reason': 'kind'})
            continue
        size = os.path.getsize(path)
        if sent >= MAX_FILES or size > MAX_FILE_BYTES or total + size > MAX_TOTAL_BYTES:
            skipped.append({'name': rel, 'reason': 'limit'})
            continue
        with open(path, 'rb') as f:
            data = f.read()
        out.write(json.dumps({'name': rel, 'data': base64.b64encode(data).decode('ascii')}) + '\n')
        sent += 1
        total += size
out.write(json.dumps({'status': status, 'skipped': skipped[:20]}) + '\n')
out.flush()
os._exit(status if 0 <= status < 256 else 1)
