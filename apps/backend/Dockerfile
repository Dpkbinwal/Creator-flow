# syntax=docker/dockerfile:1
# CreatorFlow backend: one image, three roles (ADR-001: ROLE=api | worker | all).
# Base: Playwright's Ubuntu image (Node + Chromium for Motion renders). ffmpeg comes from ffmpeg-static, voices from
# kokoro-js (models cached in HF_CACHE_DIR), pg_dump from postgresql-client (BACKUP_PG_MODE=local).
# Build from the repository root:  docker build -f apps/backend/Dockerfile -t creatorflow-backend .
FROM mcr.microsoft.com/playwright:v1.65.1-noble AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client fonts-noto-core fonts-noto-color-emoji curl \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@9.15.0 # this image's Node ships without corepack; same version as package.json "packageManager"
WORKDIR /app

FROM base AS build
# Kokoro voices run on the CPU (onnxruntime-node bundles it); skip the optional CUDA download (no GPU, spike S1).
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/backend/package.json apps/backend/
RUN pnpm install --frozen-lockfile --filter @cf/backend...
COPY packages/shared packages/shared
COPY apps/backend apps/backend
RUN pnpm --filter @cf/shared build \
 && cd apps/backend && node scripts/prisma.mjs generate && pnpm build
# docs/29 §7 V13: bake the voice models (~400 MB) into the image, so a new worker speaks its first voice-over at once.
# The models volume at /data/hf starts as a copy of this. --build-arg BAKE_VOICE_MODELS=false skips it (offline builds).
ARG BAKE_VOICE_MODELS=true
RUN mkdir -p /data/hf \
 && if [ "$BAKE_VOICE_MODELS" = "true" ]; then cd apps/backend && HF_CACHE_DIR=/data/hf node dist/voice-warm.js; fi

FROM base AS run
ENV NODE_ENV=production \
    ROLE=all \
    PORT=4000 \
    BACKUP_PG_MODE=local \
    HF_CACHE_DIR=/data/hf \
    RENDER_WORK_DIR=/data/render
COPY --from=build --chown=pwuser:pwuser /app /app
COPY --from=build --chown=pwuser:pwuser /data/hf /data/hf
RUN mkdir -p /data/hf /data/render && chown -R pwuser:pwuser /data
USER pwuser
WORKDIR /app/apps/backend
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=4 CMD curl -fsS http://localhost:4000/health/ready || exit 1
# Migrations run before the server starts (idempotent). The server itself refuses to start with an unsafe production
# config (src/platform/production.ts) and prints what to fix.
CMD ["sh", "-c", "node scripts/prisma.mjs migrate deploy && exec node dist/main.js"]
