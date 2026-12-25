# syntax=docker/dockerfile:1

FROM oven/bun:1.3.14 AS builder
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json tsconfig.json ./
COPY LICENSE THIRD-PARTY-NOTICES.md ./
COPY patches ./patches
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts
COPY packaging ./packaging

RUN bun install --frozen-lockfile
RUN bun run check:licenses
RUN bun run build:plugins
RUN bun run build:web
RUN bun run build:server

FROM oven/bun:1.3.14 AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3456
ENV HOST=0.0.0.0
ENV INKADE_DB_PATH=/data/inkade.db
ENV INKADE_DATA_DIR=/data
ENV INKADE_WEB_DIST_DIR=/app/apps/web/dist

# Workspace manifests (including packages/core/package.json) and node_modules/.bun are retained
# for Bun resolution of externalized runtime packages (gpt-tokenizer, shiki/langs/*, shiki/themes/*).
# Server runtime entrypoints ship as 5 isolated bundles + external-manifest.json in apps/server/dist/.
COPY --chown=bun:bun --from=builder /app/package.json /app/bun.lock /app/tsconfig.base.json /app/tsconfig.json ./
COPY --chown=bun:bun --from=builder /app/LICENSE /app/THIRD-PARTY-NOTICES.md ./
COPY --chown=bun:bun --from=builder /app/patches ./patches
COPY --chown=bun:bun --from=builder /app/packages ./packages
COPY --chown=bun:bun --from=builder /app/apps ./apps
COPY --chown=bun:bun --from=builder /app/apps/server/dist ./apps/server/dist
COPY --chown=bun:bun --from=builder /app/dist/ade-plugins/inkade-ade-plugins.zip ./dist/ade-plugins/inkade-ade-plugins.zip
COPY --chown=bun:bun --from=builder /app/scripts/prune-docker-runner-modules.ts ./scripts/prune-docker-runner-modules.ts

# Production dependencies only. Install with --frozen-lockfile for supply-chain integrity,
# then run the zero-dependency pruner (reads apps/server/dist/external-manifest.json and removes
# unreachable packages, unused workspaces, and unreachable packages/db/drizzle/).
RUN bun install --frozen-lockfile --production --filter '@inkade/server' \
  && bun run scripts/prune-docker-runner-modules.ts \
  && rm -rf scripts \
  && mkdir -p /data \
  && chown -R bun:bun /app /data

USER bun

EXPOSE 3456

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "const raw=(process.env.INKADE_BASE_PATH||'').trim().replace(/\/+$/,''); const prefix=raw && raw!=='/' ? (raw.startsWith('/')?raw:'/'+raw) : ''; fetch('http://127.0.0.1:' + (process.env.PORT || 3456) + prefix + '/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "apps/server/dist/index.js"]
