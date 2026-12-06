# The organization's Thai meeting transcription for Cloud Workspace (docs/meeting-audio.md). The image holds only
# Node and ffmpeg: the service's code comes from the Webapp checkout mounted read-only (server/src/meeting-asr,
# which uses STeP Desktop's transcriber from the pinned harness), and the model and sherpa-onnx runtime are
# installed once into ./engine with Desktop's installer (`docker compose run --rm install`).
# node 24 (Debian trixie slim). Pin by digest; update on purpose, not by pulling the tag.
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143
# ffmpeg reads any recording (webm, m4a, mp3, ogg, wav, flac, aac); tar + bzip2 unpack the sherpa-onnx release.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg bzip2 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
