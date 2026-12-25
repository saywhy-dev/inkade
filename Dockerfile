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
RUN bun run scripts/prepare-docker-runtime-deps.ts /runtime-deps

# Install only the locked exact versions of runtime-externalized packages (shiki, gpt-tokenizer)
# declared by apps/server/dist/external-manifest.json. No workspace/devDeps/optionalPeers, no
# node_modules/.bun crawling, and no MPL-2.0 lightningcss in the shipped image.
FROM oven/bun:1.3.14 AS runtime-deps
WORKDIR /runtime-deps
COPY --from=builder /runtime-deps/package.json ./package.json
RUN bun install --production --no-save

FROM oven/bun:1.3.14 AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3456
ENV HOST=0.0.0.0
ENV INKADE_DB_PATH=/data/inkade.db
ENV INKADE_DATA_DIR=/data
ENV INKADE_WEB_DIST_DIR=/app/apps/web/dist

COPY --chown=bun:bun --from=builder /app/package.json ./package.json
COPY --chown=bun:bun --from=builder /app/LICENSE ./LICENSE
COPY --chown=bun:bun --from=builder /app/THIRD-PARTY-NOTICES.md ./THIRD-PARTY-NOTICES.md
COPY --chown=bun:bun --from=builder /app/packages/core/package.json ./packages/core/package.json
COPY --chown=bun:bun --from=runtime-deps /runtime-deps/node_modules ./node_modules
COPY --chown=bun:bun --from=builder /app/apps/server/dist ./apps/server/dist
COPY --chown=bun:bun --from=builder /app/apps/web/dist ./apps/web/dist
COPY --chown=bun:bun --from=builder /app/dist/ade-plugins/inkade-ade-plugins.zip ./dist/ade-plugins/inkade-ade-plugins.zip

RUN mkdir -p /data && chown bun:bun /data

USER bun

EXPOSE 3456

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "const raw=(process.env.INKADE_BASE_PATH||'').trim().replace(/\/+$/,''); const prefix=raw && raw!=='/' ? (raw.startsWith('/')?raw:'/'+raw) : ''; fetch('http://127.0.0.1:' + (process.env.PORT || 3456) + prefix + '/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "apps/server/dist/index.js"]
