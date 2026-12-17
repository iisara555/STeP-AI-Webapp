# Reads 16 kHz mono WAV pieces with Paxa PoopeyASR 50M ONNX (INT8). The 5 ONNX graphs load once on CPU, then
# serve requests on stdin, one per line:
#   python -I -B -X utf8 poopey_runner.py <model dir> <threads>
#   stdin:  {"paths": ["/tmp/a.wav", ...]}          stdout: {"texts": ["...", ...]}  (same order)
# stdout carries JSON answers only: one line {"ready": true} once loaded, then one line per request.
# Inference follows PyThaiNLP/pythaiasr (`pythaiasr/paxa_poopeyasr.py`) and paxalabs/paxa-poopeyasr
# (`examples/onnx_transcribe.py`, Apache-2.0) with Pure NumPy + ONNX Runtime + SoundFile + soxr.
import json
import os
import sys

model_dir, threads = sys.argv[1], max(1, int(sys.argv[2]))
out, sys.stdout = sys.stdout, sys.stderr  # runtime warnings never mix with JSON answers

import numpy as np
import onnxruntime as ort
import soundfile as sf
import soxr

SR = 16000
NFFT = 400
HOP = 160
NMEL = 128
MAX_S = 30.0
MIN_S = 15.0


def _mel_filters():
    def h2m(f):
        f = np.asarray(f, np.float64)
        m = 3.0 * f / 200.0
        lo = f >= 1000.0
        return np.where(
            lo,
            15.0 + np.log(np.maximum(f, 1e-10) / 1000.0) / (np.log(6.4) / 27.0),
            m,
        )

    def m2h(m):
        m = np.asarray(m, np.float64)
        f = 200.0 * m / 3.0
        lo = m >= 15.0
        return np.where(
            lo,
            1000.0 * np.exp((np.log(6.4) / 27.0) * (m - 15.0)),
            f,
        )

    fft = np.linspace(0, SR / 2, NFFT // 2 + 1)
    pts = m2h(np.linspace(h2m(0.0), h2m(8000.0), NMEL + 2))
    d = np.diff(pts)
    slopes = pts[None, :] - fft[:, None]
    down = -slopes[:, :-2] / d[:-1]
    up = slopes[:, 2:] / d[1:]
    fb = np.maximum(0.0, np.minimum(down, up)) * (2.0 / (pts[2 : NMEL + 2] - pts[:NMEL]))[None]
    return fb.astype(np.float32)


MEL_FB = _mel_filters()
HANN_WIN = (0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(NFFT, dtype=np.float64) / NFFT)).astype(np.float32)


def extract_mel(wav):
    """[N] float32 16 kHz mono samples -> ([1, T, 128] float32, n_frames)."""
    wav = np.asarray(wav, dtype=np.float32).reshape(-1)
    n = wav.shape[0] // HOP
    if n < 2:
        return np.zeros((1, 0, NMEL), dtype=np.float32), n
    T = max(100, -(-n // 100) * 100)
    if wav.shape[0] < T * HOP:
        wav = np.pad(wav, (0, T * HOP - wav.shape[0]), mode="constant")
    pad = NFFT // 2
    padded = np.ascontiguousarray(np.pad(wav, (pad, pad), mode="reflect"), dtype=np.float32)
    stride = padded.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        padded,
        shape=(T, NFFT),
        strides=(HOP * stride, stride),
    ) * HANN_WIN
    spec = np.fft.rfft(frames, n=NFFT, axis=-1)
    power = (spec.real ** 2 + spec.imag ** 2).astype(np.float32)
    # einsum avoids BLAS thread-pool contention with onnxruntime's CPU threads.
    x = np.log10(np.maximum(np.einsum("ij,jk->ik", power, MEL_FB), np.float32(1e-10))).astype(np.float32)
    valid = np.arange(T) < n
    if n:
        peak = float(x[valid].max())
        x = (np.maximum(x, peak - np.float32(8.0)) + np.float32(4.0)) / np.float32(4.0)
    x[~valid] = 0.0
    return x[None, :, :].astype(np.float32), n


def cut_points(wav, max_s=MAX_S, min_s=MIN_S, win_s=0.1):
    """Split audio longer than 30 s at the quietest 100 ms window between 15 s and 30 s."""
    n, hop = len(wav), int(SR * win_s)
    cuts = [0]
    while n - cuts[-1] > max_s * SR:
        a = cuts[-1] + int(min_s * SR)
        b = cuts[-1] + int(max_s * SR) - hop
        span = wav[a : b - (b - a) % hop]
        if len(span) < hop:
            cuts.append(a)
            continue
        e = np.sqrt(np.mean(np.square(span.reshape(-1, hop)), axis=1))
        cuts.append(a + int(np.argmin(e)) * hop + hop // 2)
    cuts.append(n)
    return cuts


def ends_of(v):
    e = np.nonzero(v)[0]
    return np.array([len(v) - 1], dtype=np.int64) if not len(e) else e


def build_reader_inputs(seg, k, up, upmax):
    T = len(seg)
    oh = np.zeros((T, k), dtype=np.float32)
    oh[np.arange(T), seg] = 1.0
    nfr = oh.sum(axis=0).astype(np.int64)
    pl = np.minimum(up + 2 * (nfr // 12), upmax)
    slot_idx = np.repeat(np.arange(k, dtype=np.int64), pl)
    rep_idx = np.concatenate([np.arange(int(p), dtype=np.int64) for p in pl]) if k > 0 else np.zeros(0, dtype=np.int64)
    return oh, slot_idx, rep_idx


with open(os.path.join(model_dir, "config.json"), "r", encoding="utf-8") as f:
    CFG = json.load(f)

CHARS = CFG["chars"]
DF = int(CFG["df"])
LF = int(CFG["lf"])
UP = int(CFG["up"])
UPMAX = int(CFG["upmax"])

sess_opts = ort.SessionOptions()
sess_opts.intra_op_num_threads = threads
sess_opts.inter_op_num_threads = 1
providers = ["CPUExecutionProvider"]

SESS_FRONT = ort.InferenceSession(os.path.join(model_dir, "front.fp32.onnx"), sess_options=sess_opts, providers=providers)
SESS_POS = ort.InferenceSession(os.path.join(model_dir, "pos.fp32.onnx"), sess_options=sess_opts, providers=providers)
SESS_CUT = ort.InferenceSession(os.path.join(model_dir, "cut.fp32.onnx"), sess_options=sess_opts, providers=providers)
SESS_FE = ort.InferenceSession(os.path.join(model_dir, "frame_encoder.int8.onnx"), sess_options=sess_opts, providers=providers)
SESS_SR = ort.InferenceSession(os.path.join(model_dir, "syllable_reader.int8.onnx"), sess_options=sess_opts, providers=providers)


def transcribe_clip(wav):
    x, n = extract_mel(wav)
    if n < 2:
        return ""
    olen = (n - 1) // 2 + 1
    h = SESS_FRONT.run(
        None,
        {
            "mel": np.ascontiguousarray(x, dtype=np.float32),
            "olen": np.array(olen, dtype=np.int64),
            "base": np.array(0, dtype=np.int64),
        },
    )[0]
    T = h.shape[1]
    h = SESS_POS.run(None, {"proj": np.ascontiguousarray(h, dtype=np.float32)})[0]
    valid_k = np.arange(T) < olen
    mask = np.where(valid_k[None, None, None, :], 0.0, -1e9).astype(np.float32)
    mask = np.broadcast_to(mask, (1, 1, T, T)).copy()
    empty_past = np.zeros((LF, 1, 0, DF), dtype=np.float32)
    h, _ = SESS_FE.run(
        None,
        {
            "x": np.ascontiguousarray(h, dtype=np.float32),
            "mask": mask,
            "past": empty_past,
        },
    )
    h = h[:, :olen, :]

    hh = h[0]
    if hh.shape[0] == 0:
        return ""
    nxt = np.concatenate([hh[1:], np.zeros((1, hh.shape[1]), dtype=np.float32)], axis=0)
    pair = np.concatenate([hh, nxt], axis=-1)
    cut_logits = SESS_CUT.run(None, {"pair": np.ascontiguousarray(pair, dtype=np.float32)})[0]
    ends = ends_of(cut_logits[:, 0] > 0.0)
    k = len(ends)
    seg = np.minimum(np.searchsorted(ends, np.arange(olen), side="left"), k - 1).astype(np.int64)
    oh, slot_idx, rep_idx = build_reader_inputs(seg, k, UP, UPMAX)
    logits = SESS_SR.run(
        None,
        {
            "h": np.ascontiguousarray(h, dtype=np.float32),
            "oh": oh,
            "slot_idx": slot_idx,
            "rep_idx": rep_idx,
        },
    )[0]

    per = {}
    prev = 0
    for t, slot in zip(logits.argmax(axis=-1).tolist(), slot_idx.tolist()):
        if t != prev and t > 1:
            per[slot] = per.get(slot, "") + CHARS[t]
        prev = t
    return "".join(per[j] for j in sorted(per)).strip()


def transcribe_file(path):
    wav, sr = sf.read(path, dtype="float32", always_2d=True)
    mono = wav.mean(axis=1).astype(np.float32)
    if sr != SR:
        mono = soxr.resample(mono, sr, SR).astype(np.float32)
    if not len(mono):
        return ""
    cuts = cut_points(mono)
    parts = [transcribe_clip(mono[a:b]) for a, b in zip(cuts, cuts[1:])]
    return " ".join(p for p in parts if p)


def answer(value):
    out.write(json.dumps(value, ensure_ascii=False) + "\n")
    out.flush()


answer({"ready": True})
for line in sys.stdin:
    request = json.loads(line)
    paths = request["paths"]
    if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
        sys.exit(2)
    answer({"texts": [transcribe_file(p) for p in paths]})
