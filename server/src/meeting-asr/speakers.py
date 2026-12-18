"""Offline speaker turns for AI Note. No audio, embeddings or voice identities are retained."""
import hashlib
import json
from pathlib import Path
import sys
import wave

import numpy as np
import sherpa_onnx as so


def model(folder, name, expected):
    path = Path(folder, name)
    with path.open("rb") as handle:
        if hashlib.file_digest(handle, "sha256").hexdigest() != expected:
            raise ValueError("speaker model checksum mismatch")
    return str(path)


def turns(wav, folder):
    segmenter = model(folder, "segmentation.onnx", "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079")
    embedding = model(folder, "embedding.onnx", "f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498")
    settings = so.OfflineSpeakerDiarizationConfig(
        segmentation=so.OfflineSpeakerSegmentationModelConfig(
            pyannote=so.OfflineSpeakerSegmentationPyannoteModelConfig(model=segmenter)
        ),
        embedding=so.SpeakerEmbeddingExtractorConfig(model=embedding),
        clustering=so.FastClusteringConfig(num_clusters=-1, threshold=0.5),
    )
    if not settings.validate():
        raise ValueError("speaker models unavailable")
    detector = so.OfflineSpeakerDiarization(settings)
    with wave.open(wav, "rb") as audio:
        if (audio.getnchannels(), audio.getframerate(), audio.getsampwidth()) != (1, detector.sample_rate, 2):
            raise ValueError("unexpected audio format")
        pcm = audio.readframes(detector.sample_rate * 3600)
    samples = np.frombuffer(pcm, dtype="<i2").astype("float32") / 32768
    labels = {}
    for turn in detector.process(samples).sort_by_start_time():
        # Stable only inside this recording, numbered by first appearance.
        label = labels.setdefault(turn.speaker, len(labels) + 1)
        yield [round(turn.start * detector.sample_rate), round(turn.end * detector.sample_rate), label]


if __name__ == "__main__":
    print(json.dumps(list(turns(*sys.argv[1:]))))
