# The organization's Thai OCR for Cloud Workspace receipts (docs/receipts.md): the STeP Desktop local OCR service
# (STeP-AI-Harness experiments/local-thai-ocr) with PaddleOCR and Typhoon OCR V2 0.8B run by llama.cpp.
# The Harness source is fetched by commit, so the image does not depend on the Webapp's own harness pin.
# Model weights are not in the image; fetch-models.sh puts them in a folder mounted read-only.
# Build with `docker compose build` in this folder (about 11 minutes, 2.4 GB).
FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git libgomp1 libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*
# llama.cpp b12464, the build the Typhoon benchmark and STeP Desktop use (MIT).
ARG LLAMA=llama-b12464-bin-ubuntu-x64.tar.gz
ARG LLAMA_SHA256=7dd1899af7f0ddda42920d383b7dcda7097c1e5e45fcef582b68ea66badb46de
RUN curl -fsSL -o /tmp/llama.tar.gz "https://github.com/ggml-org/llama.cpp/releases/download/b12464/$LLAMA" \
    && echo "$LLAMA_SHA256  /tmp/llama.tar.gz" | sha256sum -c - \
    && mkdir -p /opt/typhoon/llama /opt/typhoon/models \
    && tar -xzf /tmp/llama.tar.gz -C /opt/typhoon/llama \
    && rm /tmp/llama.tar.gz \
    && find /opt/typhoon/llama -name llama-server -type f | grep -q .
# STeP-AI-Harness main on 2026-11-29, with Typhoon OCR V2 (Harness #384) in experiments/local-thai-ocr.
ARG HARNESS_COMMIT=65f928800e07b2321bda98d2c17210020e81526f
RUN git init -q /src \
    && git -C /src fetch -q --depth 1 https://github.com/iisara555/STeP-AI-Harness.git "$HARNESS_COMMIT" \
    && git -C /src checkout -q FETCH_HEAD \
    && test "$(git -C /src rev-parse HEAD)" = "$HARNESS_COMMIT" \
    && mkdir -p /app && cp -r /src/experiments/local-thai-ocr/. /app/ \
    && rm -rf /src \
    && test -f /app/typhoon_engine.py
WORKDIR /app
# The PaddlePaddle CPU wheel STeP Desktop installs.
RUN pip install paddlepaddle==3.3.0 -i https://www.paddlepaddle.org.cn/packages/stable/cpu/ \
    && pip install -r requirements-core.txt
ENV PADDLE_PDX_CACHE_HOME=/opt/paddlex PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True \
    STEP_TYPHOON_DIR=/opt/typhoon STEP_OCR_ALLOW_REMOTE=1
# The two PaddleOCR models go into the image, so the running service downloads nothing.
RUN python -c "from ocr_engine import LocalThaiOCR; LocalThaiOCR()._get_ocr(); print('models ready')" \
    && chmod -R a+rX /opt/paddlex /app
# The shared-token front (Webapp-owned, not Harness code): every route but /api/health needs STEP_OCR_TOKEN.
COPY step_ocr_auth.py /app/step_ocr_auth.py
USER 10001:10001
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8765/api/health', timeout=4)" || exit 1
# Inside its container only; compose publishes it on the host's 127.0.0.1, where only the Gateway (holding
# STEP_OCR_TOKEN) may call it. Without the token the service does not start.
CMD ["python", "step_ocr_auth.py", "--host", "0.0.0.0", "--port", "8765", "--no-browser"]
