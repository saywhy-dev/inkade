# syntax=docker/dockerfile:1

FROM oven/bun:1.3.14 AS builder
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json tsconfig.json ./
COPY patches ./patches
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts

RUN bun install --frozen-lockfile
RUN bun run check:licenses
RUN bun run build:web

FROM oven/bun:1.3.14 AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3456
ENV HOST=0.0.0.0
ENV INKADE_DB_PATH=/data/inkade.db
ENV INKADE_DATA_DIR=/data
ENV INKADE_WEB_DIST_DIR=/app/apps/web/dist

# Workspace sources and their package.json manifests are required because every
# @inkade/* package exports TypeScript sources ("./src/index.ts") rather than a build.
COPY --chown=bun:bun --from=builder /app/package.json /app/bun.lock /app/tsconfig.base.json /app/tsconfig.json ./
COPY --chown=bun:bun --from=builder /app/patches ./patches
COPY --chown=bun:bun --from=builder /app/packages ./packages
COPY --chown=bun:bun --from=builder /app/apps ./apps

# Production dependencies only. `--filter` keeps sibling workspace runtime trees (web/editor/mobile:
# mermaid, expo, icon sets) out of the runtime image, and --production drops devDependencies.
RUN bun install --frozen-lockfile --production --filter '@inkade/server' \
  && mkdir -p /data \
  && chown -R bun:bun /app /data

USER bun

EXPOSE 3456

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3456) + '/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "apps/server/src/index.ts"]
