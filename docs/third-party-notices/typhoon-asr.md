# Typhoon ASR Real-Time

The meeting transcriber (`deploy/thai-asr`, docs/meeting-audio.md) runs **Typhoon ASR Real-Time** by SCB 10X,
a 115M-parameter FastConformer-Transducer for Thai, in the INT8 ONNX export
[`juti-ai/typhoon-asr-realtime-onnx`](https://huggingface.co/juti-ai/typhoon-asr-realtime-onnx), with
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) v2.0.3 (Apache-2.0).

- Model: [scb10x/typhoon-asr-realtime](https://huggingface.co/scb10x/typhoon-asr-realtime), licensed
  CC-BY-4.0. Paper: _Typhoon ASR Real-time: FastConformer-Transducer for Thai Automatic Speech Recognition_
  ([arXiv:2601.13044](https://arxiv.org/abs/2601.13044)).
- Weights are not in this repository or the image; they are downloaded once by STeP Desktop's installer with
  the SHA-256 pins in `harness/desktop/electron/local-whisper.ts`.
- Transcripts say they were produced by Typhoon ASR on the organization's machine.
