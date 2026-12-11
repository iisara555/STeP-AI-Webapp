# Pinned multi-arch node:24-alpine digest (SEC-009); update intentionally after audit.
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54

RUN apk add --no-cache chromium nss freetype harfbuzz ca-certificates font-noto-thai

ENV CHROMIUM_PATH=/usr/bin/chromium-browser
WORKDIR /app
