# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder

ENV PNPM_HOME=/pnpm
ENV PATH="${PNPM_HOME}:${PATH}"
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable \
  && corepack prepare pnpm@12.23.0 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/mcp-server/package.json apps/mcp-server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/ai-layer/package.json packages/ai-layer/package.json
COPY packages/analysis-engine/package.json packages/analysis-engine/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/execution/package.json packages/execution/package.json
COPY packages/market-data/package.json packages/market-data/package.json
COPY packages/risk-engine/package.json packages/risk-engine/package.json
COPY packages/storage/package.json packages/storage/package.json

RUN pnpm install --frozen-lockfile

COPY packages packages
COPY apps apps
COPY scripts scripts

RUN pnpm build \
  && CI=true pnpm prune --prod \
  && rm -rf \
    apps/web/src \
    apps/web/public \
    apps/web/node_modules \
    apps/backend/src \
    apps/mcp-server \
    packages/*/src \
    **/*.tsbuildinfo \
    .tmp

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    LIVE_TRADING_ENABLED=false \
    LIQORA_HOST=127.0.0.1 \
    LIQORA_PORT=8787 \
    LIQORA_DATA_DIR=/data \
    LIQORA_WEB_DIST_DIR=/app/apps/web/dist

WORKDIR /app

RUN mkdir -p /data/backups /data/attachments /data/logs \
  && chown -R node:node /app /data

COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/apps ./apps
COPY --from=builder --chown=node:node /app/scripts ./scripts

USER node

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "const port=process.env.LIQORA_PORT||'8787';const host=(process.env.ALLOWED_HOSTS||'').split(',').map(s=>s.trim()).find(Boolean)||('127.0.0.1:'+port);fetch('http://127.0.0.1:'+port+'/api/v1/system/health',{headers:{host,'x-forwarded-proto':'https'}}).then(async r=>{if(r.status===401&&process.env.LAN_MODE_ENABLED==='true')process.exit(0);if(!r.ok)process.exit(1);const j=await r.json();process.exit(j?.data?.status==='CRITICAL'?1:0)}).catch(()=>process.exit(1))"]

CMD ["node", "apps/backend/dist/server.js"]
