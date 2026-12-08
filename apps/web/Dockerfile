# syntax=docker/dockerfile:1
# CreatorFlow web (Next.js). The /api/v1 proxy target is fixed at build time (Next bakes rewrites into the build).
# Build from the repository root:  docker build -f apps/web/Dockerfile -t creatorflow-web .
FROM node:22-bookworm-slim AS base
RUN corepack enable
WORKDIR /app

FROM base AS build
ARG BACKEND_URL=http://backend:4000
# Live updates: the browser opens its WebSocket here (the tunnel routes /ws to the backend). Empty = <host>:4000 (dev).
ARG NEXT_PUBLIC_WS_URL=
# Public pages: the contact address (Google/Meta reviewers write to it) and the optional "Docs" link. Baked in at build time.
ARG NEXT_PUBLIC_CONTACT_EMAIL=
ARG NEXT_PUBLIC_DOCS_URL=
ENV BACKEND_URL=$BACKEND_URL NEXT_PUBLIC_WS_URL=$NEXT_PUBLIC_WS_URL NEXT_PUBLIC_CONTACT_EMAIL=$NEXT_PUBLIC_CONTACT_EMAIL \
    NEXT_PUBLIC_DOCS_URL=$NEXT_PUBLIC_DOCS_URL NEXT_TELEMETRY_DISABLED=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @cf/web...
COPY packages/shared packages/shared
COPY apps/web apps/web
# The Platform guide page (/guide) renders this file at build time.
COPY docs/30-Platform-Guide.md docs/
RUN pnpm --filter @cf/shared build && pnpm --filter @cf/web build

FROM base AS run
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app /app
USER node
WORKDIR /app/apps/web
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=4 CMD node -e "fetch('http://localhost:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "node_modules/next/dist/bin/next", "start", "-p", "3000"]
