# OpenThai TDT uses a CPU-only ONNX runtime. Model artifacts are staged separately by `docker compose run --rm install`.
# node 24 (Debian trixie slim). Pin by digest; update on purpose, not by pulling the tag.
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143
# ffmpeg reads any recording (webm, m4a, mp3, ogg, wav, flac, aac); tar + bzip2 unpack the sherpa-onnx release.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg bzip2 ca-certificates python3-venv \
    && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/openthai-venv \
    && /opt/openthai-venv/bin/pip install --no-cache-dir --only-binary=:all: \
        numpy==2.2.6 onnxruntime==1.22.1 sentencepiece==0.2.1
WORKDIR /app
