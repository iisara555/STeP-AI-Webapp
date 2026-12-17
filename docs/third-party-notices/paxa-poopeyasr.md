# Paxa PoopeyASR 50M (ONNX INT8)

The meeting transcription and voice dictation service (`deploy/thai-asr`, `docs/meeting-audio.md`) defaults to
**Paxa PoopeyASR 50M** in the ONNX INT8 export
[`pythainlp/pythaiasr-paxa-poopeyasr-50m-onnx`](https://huggingface.co/pythainlp/pythaiasr-paxa-poopeyasr-50m-onnx),
executed on CPU via ONNX Runtime (`onnxruntime`, MIT) and Pure NumPy audio preprocessing.

- Base model: [`paxalabs/paxa-poopeyasr-50m`](https://huggingface.co/paxalabs/paxa-poopeyasr-50m) (Paxa Labs),
  licensed CC BY-SA 4.0.
- ONNX INT8 export:
  [`pythainlp/pythaiasr-paxa-poopeyasr-50m-onnx`](https://huggingface.co/pythainlp/pythaiasr-paxa-poopeyasr-50m-onnx)
  (PyThaiNLP, pinned revision `59dc57be3c56be657fcafa72cbf0951a9038e3cb`), licensed CC BY-SA 4.0.
- Inference logic adapted from:
  - [`PyThaiNLP/pythaiasr`](https://github.com/PyThaiNLP/pythaiasr) (`pythaiasr/paxa_poopeyasr.py`, Apache-2.0)
  - [`paxalabs/paxa-poopeyasr`](https://github.com/paxalabs/paxa-poopeyasr) (`examples/onnx_transcribe.py`, Apache-2.0)
- Weights are not committed to this repository or Docker image; they are downloaded once during
  `docker compose run --rm install` and verified against the pinned byte sizes and SHA-256 checksums in
  `server/src/meeting-asr/poopey.ts`.
