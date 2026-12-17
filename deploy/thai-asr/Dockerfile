# The organization's Thai meeting transcription for Cloud Workspace (docs/meeting-audio.md). The image holds Node,
# ffmpeg and the Python packages Paxa PoopeyASR / VISAI OpenSpeech run on (onnxruntime, numpy, sentencepiece,
# soundfile, soxr; every wheel pinned by SHA-256 in visai-requirements.txt). The service's code comes from the Webapp
# checkout mounted read-only, and the model is installed once into ./engine (`docker compose run --rm install`).
# node 24 (Debian trixie slim). Pin by digest; update on purpose, not by pulling the tag.
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143
# ffmpeg reads any recording (webm, m4a, mp3, ogg, wav, flac, aac); tar + bzip2 unpack the sherpa-onnx release
# (Typhoon, still selectable with STEP_ASR_MODEL=typhoon-asr-realtime).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg bzip2 ca-certificates python3-venv \
    && rm -rf /var/lib/apt/lists/*
COPY visai-requirements.txt /tmp/visai-requirements.txt
RUN python3 -m venv /opt/visai-venv \
    && /opt/visai-venv/bin/pip install --no-cache-dir --only-binary=:all: --no-deps --require-hashes \
        -r /tmp/visai-requirements.txt \
    && rm /tmp/visai-requirements.txt
WORKDIR /app
