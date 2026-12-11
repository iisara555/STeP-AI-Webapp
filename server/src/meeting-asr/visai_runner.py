# Reads 16 kHz mono WAV pieces with VISAI OpenSpeech in Performance mode (attention decoder, beam 4, punctuation and
# numbers as digits). The model loads once (about 5 seconds), then serves requests on stdin, one per line:
#   python -I -B visai_runner.py <runtime dir> <model dir> <threads>
#   stdin:  {"paths": ["/tmp/a.wav", ...]}          stdout: {"texts": ["...", ...]}  (same order)
# stdout carries the answers only: one line {"ready": true} once the model is loaded, then one line per request.
# The runtime dir holds VISAI's speech_server package (Apache-2.0) at the pinned commit; -I keeps the current and
# script directories off sys.path, so only that folder is added.
# An attention decoder can loop on noise, music or long silence (VISAI's README, "Limitations"). A piece whose
# window hit the token cap, or whose text repeats a short phrase or holds more characters than speech can, is read
# again with the CTC head on the same encoder, which cannot loop.
import json
import re
import sys

runtime, model, threads = sys.argv[1], sys.argv[2], int(sys.argv[3])
sys.path.insert(0, runtime)
out, sys.stdout = sys.stdout, sys.stderr  # the runtime's own prints never mix with the answers

from speech_server.runtime import Engine  # noqa: E402

COMMON = dict(device="cpu", precision="fp32", threads=threads, lang="th", batch_size=4, max_batch_seconds=120.0,
              word_boost=False, align=False)
# 4 pieces per encoder batch and 8 windows per decoder pool: about 4 GB at most, measured 2026-12-11.
POOL = 8
REPEAT = re.compile(r"(.{2,40}?)(?:\s*\1){4,}", re.S)
MAX_CHARS_PER_SECOND = 30


def looped(result):
    text = result["text"]
    chars = len(re.sub(r"\s", "", text))
    return (any(s.get("capped") for s in result.get("segments") or [])
            or bool(REPEAT.search(text))
            or chars > MAX_CHARS_PER_SECOND * max(1.0, float(result.get("duration") or 0)))


decoder = Engine(model, mode="decoder", decode="beam", beam=4, itn=True, pnc=True, **COMMON)
ctc = None


def read(paths):
    global ctc
    texts = [""] * len(paths)
    retry = []
    for r in decoder.transcribe_files(paths, ["th"] * len(paths), pool_windows=POOL):
        if looped(r):
            retry.append(r["index"])
        else:
            texts[r["index"]] = r["text"]
    if retry:
        ctc = ctc or Engine(model, mode="ctc", enc_share=decoder, **COMMON)
        for r in ctc.transcribe_files([paths[i] for i in retry], ["th"] * len(retry), pool_windows=POOL):
            texts[retry[r["index"]]] = r["text"]
    return texts


def answer(value):
    out.write(json.dumps(value, ensure_ascii=False) + "\n")
    out.flush()


answer({"ready": True})
for line in sys.stdin:
    request = json.loads(line)
    paths = request["paths"]
    if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
        sys.exit(2)
    answer({"texts": read(paths)})
