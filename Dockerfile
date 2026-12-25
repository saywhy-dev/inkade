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
RUN mkdir -p /runner-manifests \
  && cp --parents package.json bun.lock tsconfig.base.json tsconfig.json LICENSE THIRD-PARTY-NOTICES.md packages/*/package.json apps/*/package.json /runner-manifests/

FROM oven/bun:1.3.14 AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3456
ENV HOST=0.0.0.0
ENV INKADE_DB_PATH=/data/inkade.db
ENV INKADE_DATA_DIR=/data
ENV INKADE_WEB_DIST_DIR=/app/apps/web/dist

# Copy only workspace package.json manifests (plus patches and built server/web artifacts)
# instead of entire apps/ and packages/ trees; keeps packages/core/package.json and
# node_modules/.bun for Bun resolution of externalized runtime packages (gpt-tokenizer, shiki).
# Server runtime entrypoints ship as 5 isolated bundles + external-manifest.json in apps/server/dist/.
COPY --chown=bun:bun --from=builder /runner-manifests/ ./
COPY --chown=bun:bun --from=builder /app/patches ./patches
COPY --chown=bun:bun --from=builder /app/apps/server/dist ./apps/server/dist
COPY --chown=bun:bun --from=builder /app/apps/web/dist ./apps/web/dist
COPY --chown=bun:bun --from=builder /app/dist/ade-plugins/inkade-ade-plugins.zip ./dist/ade-plugins/inkade-ade-plugins.zip
COPY --chown=bun:bun --from=builder /app/scripts/prune-docker-runner-modules.ts ./scripts/prune-docker-runner-modules.ts

# Production dependencies only. Install with --frozen-lockfile for supply-chain integrity,
# then run the zero-dependency pruner (requires apps/server/dist/external-manifest.json and
# removes unreachable packages, unused workspaces, src/, and unreachable packages/db/drizzle/).
# All COPY stages already use --chown=bun:bun, so only /data requires chown (avoids a full /app layer copy).
RUN bun install --frozen-lockfile --production --filter '@inkade/server' \
  && bun run scripts/prune-docker-runner-modules.ts \
  && rm -rf scripts \
  && mkdir -p /data \
  && chown bun:bun /data

USER bun

EXPOSE 3456

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "const raw=(process.env.INKADE_BASE_PATH||'').trim().replace(/\/+$/,''); const prefix=raw && raw!=='/' ? (raw.startsWith('/')?raw:'/'+raw) : ''; fetch('http://127.0.0.1:' + (process.env.PORT || 3456) + prefix + '/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "apps/server/dist/index.js"]
