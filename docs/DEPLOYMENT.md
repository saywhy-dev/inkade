# Inkade Self-Hosting & Deployment Guide

> [Back to README](../README.md) · [简体中文主文档](../README.zh-CN.md)

Inkade is designed to run as a **zero-external-dependency single container** for individuals and small teams, while preserving clean architectural seams (`packages/db` repository ports and workspace isolation) for future multi-tenant scaling.

---

## 1. Runtime Footprint (What Runs in the Container)

A single `bun apps/server/dist/index.js` container process (built from 5 isolated bundles in `apps/server/dist/` via `bun run build:server`, alongside `external-manifest.json`; source/dev runs `bun apps/server/src/index.ts`) serves all subsystems on `PORT` (default `3456`):

| Subsystem | Endpoint / Path | Backing Implementation |
| :--- | :--- | :--- |
| **REST API** | `/api/v1/*` | Hono + Zod validation + `TokenScope` SQL pushdown |
| **Streamable HTTP MCP** | `/mcp` | Official `@modelcontextprotocol/sdk` + `@hono/mcp` |
| **Authentication** | `/api/auth/*` | Better Auth (`POST /api/auth/sign-up/*` locks after first owner unless opted in) |
| **Realtime Events (SSE)** | `/api/v1/events` | Scope-filtered in-memory `SseHub` (`Last-Event-ID` replay + `sync.poke` signals) |
| **Offline Sync Engine** | `/api/v1/sync/*` | Server-Authoritative Pull-Push-Rebase (`push`, `pull` Modes A/B/C, chunked blobs `<= 384KB`, streaming oversize entities, 64-bucket checksums) |
| **Artifact Sandbox Host** | `/sandbox/*` & `*.sandbox` | Dual-origin iframe tickets (`Zero Cookie Access`, strict CSP) |
| **Health Check** | `GET /api/v1/health` | Verifies live SQLite readability (`200 OK` or `503`) |
| **Web & PWA Static Assets** | `/` | Prebuilt `apps/web/dist` (`INKADE_WEB_DIST_DIR`, `injectManifest` SW) |
| **SQLite + Blobs** | `INKADE_DB_PATH` & `INKADE_DATA_DIR` | SQLite WAL + FTS5 + single-source Drizzle baseline (`0000_enterprise_kernel.sql` + `0001_fts5.sql`) tables and attachment/sync blob staging on persistent disk (local disk or any S3-compatible store, see Section 9) |

On `SIGINT` / `SIGTERM`, the server stops accepting new traffic, cleanly closes active SSE & request handlers, and runs `PRAGMA wal_checkpoint(TRUNCATE)` before exit. Setting `INKADE_SQLITE_WAL_CLEANUP=false` keeps the database in WAL mode and leaves `inkade.db-wal` / `inkade.db-shm` in place on a clean exit instead, which is required when an external replicator (Litestream, Section 10) tails the WAL. Any value other than `true`/`false`/`1`/`0` refuses to boot.

---

## 2. Deployment Topologies Compared

| Topology | Best For | Pros | Limitations / Watchouts |
| :--- | :--- | :--- | :--- |
| **Docker Compose + Caddy / Nginx (VPS)** | Public SaaS-like personal instance | Auto TLS (incl. wildcard sandboxes with DNS-01), full SSE & `/api/v1/sync/*` control, ~$4–6/mo | Requires a small VM with persistent block disk |
| **Home Server / Mini PC + Cloudflare Tunnel + R2** | Zero open firewall ports, local hardware | Zero VPS cost or cheap NAT box, free CF edge, automatic off-site R2 backups via Litestream | CF Free Universal SSL only covers first-level wildcards (`*.sandbox.tld`); see Section 4 |
| **Local Workstation / Desktop Local Sidecar** | Offline-first personal use & local ADEs | Zero TLS config, native `*.sandbox.localhost` / `INKADE_SANDBOX_SAME_SITE=true`, Desktop local Sidecar `127.0.0.1:3456` + `~/.config/inkade/local-server.json` MCP auto-discovery | Single machine unless tunneled |
| **Pure Cloudflare Workers + D1 + Pages** | **Not supported today** | — | Server relies on `bun:sqlite` WAL/FTS5, transactional Sync Engine (`sync_changelog` / `sync_entity_checksums`), local FS blobs (`INKADE_DATA_DIR`), in-memory `@orama/orama`, and `croner` |

---

## 3. Quick Start: Docker Compose + Reverse Proxy

### Step 1: Prepare Environment Variables

```bash
bun run init:env
```

`init:env` copies `.env.example` to `.env`, generates a 64-character random `INKADE_AUTH_SECRET` (mode `0600`), and preserves an existing valid secret on re-run. Update `INKADE_BASE_URL` and the sandbox origins for your public domain:

```env
NODE_ENV=production
PORT=3456
HOST=0.0.0.0
INKADE_DB_PATH=/data/inkade.db
INKADE_DATA_DIR=/data
INKADE_LOCAL_AUTO_AUTH=false
INKADE_ALLOW_SIGNUP=false

INKADE_AUTH_SECRET=<your-64-char-hex-secret>
INKADE_BASE_URL=https://notes.example.com
# Optional: serve the whole app under a sub-path such as /notes (leading slash, no trailing slash).
# INKADE_BASE_PATH=/notes
INKADE_APP_ORIGIN=https://notes.example.com
# Dual-origin sandbox pattern (recommended for strict cookie isolation):
INKADE_SANDBOX_ORIGIN=https://{id}.inkade-sandbox.example
# Or enable degraded single-domain sandbox mode if you only own one hostname:
# INKADE_SANDBOX_SAME_SITE=true
# Reverse-proxy hop count used to resolve the client IP for rate limiting
# (`X-Forwarded-For` is read from the right, default 1, clamped to 1..16):
# INKADE_TRUSTED_PROXY_HOPS=1
```

> **`INKADE_TRUST_PROXY`** (`apps/server/src/lib/forwarded-origin.ts`): set to `true` to trust
> `X-Forwarded-For` / `X-Forwarded-Host` / `X-Forwarded-Proto`, or directly to a positive hop count
> (e.g. `1` behind Nginx/Caddy, clamped to `1..16`) as shorthand. `false`, `0`, empty, and invalid
> values fail closed. `INKADE_TRUSTED_PROXY_HOPS`, when set, always overrides the hop count.
>
> **`INKADE_TRUSTED_PROXY_HOPS`** (`apps/server/src/lib/rate-limiter.ts`): the number of reverse
> proxies in front of Inkade. With the default `1` a single Nginx/Caddy/Tunnel hop is trusted and
> the *right-most* `X-Forwarded-For` entry becomes the rate-limit identity; invalid/out-of-range
> values fall back to the clamped default rather than trusting a client-supplied header chain.
>
> **`INKADE_BASE_PATH`** (`apps/server/src/app.ts`): optional sub-path served directly by Inkade,
> for example `/notes`. It must start with `/`, must not end with `/`, and is injected into SPA HTML
> as `<base href="/notes/">` plus `<meta name="inkade-base-path" content="/notes">`; the Web app
> mounts its router and production service worker under that prefix. When a reverse proxy already
> strips the external prefix, leave `INKADE_BASE_PATH` unset and (only with
> `INKADE_TRUST_PROXY` enabled) forward `X-Forwarded-Prefix: /notes` instead.

### Step 2: Start the Container

```bash
docker compose up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
```

> **Sizing & `INKADE_MEMORY_PROFILE`**: The primary supported tier is **`2C/2G`** (`cpus: 2`,
> `mem_limit: 2g`, `memswap_limit: 2g`). The entry/light tier is **`1C/1G + 2G swap`** — because
> Docker Compose's `memswap_limit` counts **RAM + swap combined**, configure `mem_limit: 1g` with
> **`memswap_limit: 3g`** (not `2g`). `INKADE_MEMORY_PROFILE` defaults to `auto` (cgroup v2 →
> cgroup v1 → host RAM); `micro` (`<= 1.5 GiB`) automatically injects `bun --smol` via
> `deploy/docker-entrypoint.sh` while keeping full-speed JIT enabled and caps heavy compute
> subprocess concurrency at `1`. See the commented tier blocks in `docker-compose.yml` and
> Section 12 below.

> **Owner Initialization Lock (`INKADE_ALLOW_SIGNUP`)**: On first boot (0 users in the database), visit `https://notes.example.com` and create the workspace owner account. Once the first user exists, `/api/auth/sign-up/*` automatically returns `403 SIGNUP_DISABLED` and hides the Sign-Up tab unless `INKADE_ALLOW_SIGNUP=true` is explicitly set.

> **Default port**: the server binds `PORT` (default **`3456`**); every example below assumes
> `127.0.0.1:3456`, so expose exactly that upstream from your proxy.

> **Bind mounts & container UID**: the image runs as the `bun` user (UID/GID **1000:1000**) and the
> named `inkade_data` volume is created with matching ownership. If you replace it with a host bind
> mount over `/data`, pre-create the directory and chown it to the container user before starting,
> otherwise SQLite and blob writes fail with `EACCES`:
>
> ```bash
> mkdir -p ./data
> sudo chown -R 1000:1000 ./data
> ```
>
> When mounting a pre-existing data directory, also ensure the files inside it are readable/writable
> by UID 1000 (for example `sudo chown -R 1000:1000 /srv/inkade/data`).

### Step 3: Reverse Proxy Configuration

Because Inkade uses **Server-Sent Events (`/api/v1/events`)** and HTTP **Sync Engine transfers (`/api/v1/sync/*`)**, your proxy must disable response buffering for SSE, preserve `X-Forwarded-*` headers, and set `client_max_body_size` appropriately (50 MB recommended for attachments). Notice the Sync Engine automatically chunks outbound documents `>400 KB` (`> SYNC_OVERSIZE_ENTITY_BYTES`) via `POST /api/v1/sync/blobs/:sha256/chunks/:index` (`<= 384 KB` per chunk, up to 32 MB total), streams oversize pull entities via `GET /api/v1/sync/entities/:entityType/:entityId`, and dynamically halves push batch sizes on HTTP `413 Payload Too Large` so strict edge proxy limits stay resilient.

#### Caddy (`Caddyfile`)

```caddyfile
notes.example.com {
  reverse_proxy 127.0.0.1:3456 {
    flush_interval -1
  }
}

# Optional dual-origin sandbox wildcard (with DNS-01 ACME provider for auto-TLS)
*.inkade-sandbox.example {
  reverse_proxy 127.0.0.1:3456
}
```

#### Nginx

```nginx
server {
  listen 443 ssl http2;
  server_name notes.example.com *.inkade-sandbox.example;

  client_max_body_size 50m;

  location / {
    proxy_pass http://127.0.0.1:3456;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

    # Critical for SSE (/api/v1/events) and streaming /api/v1/sync/* payloads
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 86400s;
    proxy_send_timeout 86400s;
  }
}
```

> Serving every request through Bun is the default and remains the simplest topology. To absorb
> `/assets/*` traffic at the edge or from a local volume — and to block `/internal/*` before it reaches
> the app — use the same-origin split templates in **Section 8**.

---

## 4. Cloudflare Tunnel (`cloudflared`) & Sandbox Domain Notes

If you expose a Docker Compose or local Bun instance behind **Cloudflare Tunnel**:

1. Point the Tunnel ingress rule for `notes.example.com` (and your sandbox host if external) to `http://127.0.0.1:3456`.
2. In Cloudflare **Caching / Rules**, ensure `/api/*` and `/mcp` bypass edge caching so SSE and API responses stream untouched.
3. **Dual-Origin Wildcard Caveat on Cloudflare Free Plans**:
   - Cloudflare Free Universal SSL automatically issues edge certificates for first-level wildcards (`*.sandbox-example.com`), **not** deeper wildcards (`*.sandbox.example.com` requires Cloudflare Advanced Certificate Manager).
   - **Recommended**: dedicate an inexpensive secondary domain for Artifacts (`INKADE_SANDBOX_ORIGIN=https://{id}.your-sandbox-domain.com`), or map a single hostname and set `INKADE_SANDBOX_SAME_SITE=true` when strict cross-origin wildcards are unavailable.

---

## 5. Production Security Checklist

Verify these controls before opening your instance to the internet:

- [ ] `NODE_ENV=production` is set (`apps/server` refuses to start if `INKADE_AUTH_SECRET` is missing, shorter than 32 chars, or uses a placeholder value).
- [ ] `INKADE_LOCAL_AUTO_AUTH=false` (never expose passwordless local auto-auth publicly; production refuses non-loopback `HOST` unless `INKADE_ALLOW_REMOTE_LOCAL_AUTO_AUTH=true` is explicitly set).
- [ ] `INKADE_AUTH_SECRET` is a unique 32+ character random value.
- [ ] `INKADE_BASE_URL` matches your HTTPS public origin (`https://notes.example.com`) so Better Auth `trustedOrigins` validates proxy `Origin` headers cleanly, and your reverse proxy forwards `X-Forwarded-Host` and `X-Forwarded-Proto` (or `INKADE_CORS_ORIGINS` includes the public origin) so cookie-authenticated mutations pass CSRF origin validation.
- [ ] If serving under a sub-path, set `INKADE_BASE_PATH=/notes` (or forward `X-Forwarded-Prefix` with `INKADE_TRUST_PROXY` enabled) and verify the SPA HTML contains `<base href="/notes/">` plus `<meta name="inkade-base-path" content="/notes">`.
- [ ] Set `INKADE_TRUST_PROXY=1` (positive hop count) behind one reverse proxy, or `INKADE_TRUST_PROXY=true` with `INKADE_TRUSTED_PROXY_HOPS=1`, so `/api/auth/*` rate limiting buckets per real client IP instead of the proxy address.
- [ ] `INKADE_ALLOW_SIGNUP=false` (or left unset) and initial owner account has already been registered right after first boot.
- [ ] MCP integrations use least-privilege scoped tokens (`spaceIds`, `tagAllowlist`, `allowedEntityTypes`, `allowedTrustTiers`, `denyHardDelete: true`).
- [ ] Untrusted attachment downloads remain safe (`GET /api/v1/attachments/:id/download` forces `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox` for HTML/SVG files).
- [ ] Document revisions retain the newest 200 snapshots per document on write by default (configurable via `INKADE_MAX_RETAINED_REVISIONS`, range `10..10000`, or `0` to disable automatic pruning); use scheduled SQLite backups below for long-term archival.

---

## 6. Backup, Restore & Migrations

### Safe Online SQLite Backup (to Local Disk or Cloudflare R2)

Never copy `inkade.db` with plain `cp` while writes are happening in WAL mode. Use SQLite's online backup API, `VACUUM INTO`, or **Litestream** (continuous WAL replication, see Section 10):

```bash
# Consistent point-in-time snapshot without stopping the container
sqlite3 /path/to/data/inkade.db ".backup '/tmp/inkade-backup-$(date +%F).db'"

# Bundle database snapshot + uploaded attachments
tar -czf "/tmp/inkade-archive-$(date +%F).tar.gz" \
  -C /tmp "inkade-backup-$(date +%F).db" \
  -C /path/to/data attachments
```

### Sync Engine Restore & `sync_epoch` Auto-Rebootstrap

Every server workspace tracks a monotonic `syncSeq` and an instance/restore epoch token `sync_epoch` (`sync_workspace_state` in the single Drizzle baseline `0000_enterprise_kernel.sql` + `0001_fts5.sql`). When you restore a SQLite backup from an older snapshot:

- Connected clients immediately detect either `epoch_mismatch` (`lastSyncEpoch !== serverSyncEpoch`), `seq_ahead_of_server`, or `seq_pruned` via `POST /api/v1/sync/pull` (`rebootstrapRequired: true`).
- `@inkade/sync-engine` responds automatically by wiping **only** the read-only local cache (`local_replica_*`) while **preserving** the write-ahead queue (`local_outbox_mutations`, `local_outbox_meta`, `local_dead_letters`, `local_pending_blobs`), rebootstrapping fresh server state (`bootstrap_hot` -> `bootstrap_full`), and pushing or 3-way-merging pending offline mutations against restored revisions cleanly without silent data loss.

### Schema Migrations & GA Compatibility Policy

Schema migrations are defined canonically in the Drizzle SQL files (`packages/db/drizzle/*.sql`). Both the standard server and the desktop Sidecar explicitly run with `useInlineMigrations: true` (executing the embedded copy compiled into `packages/db/src/migrations-inline.ts`), so the Docker runner pruner removes the unreachable `packages/db/drizzle/` directory from the final image. The baseline (`0000_enterprise_kernel.sql`, `0001_fts5.sql`, `meta/0000_snapshot.json`) and `0002_index_jobs.sql` are **permanently frozen**; future schema changes must be appended strictly as incremental `idx >= 3` migrations. CI enforces this via `bun run check:drizzle-immutability` (verifying frozen SHA-256 hashes, journal append-only ordering, `migrations-inline.ts` parity, and an in-memory SQLite incremental upgrade probe with `PRAGMA foreign_key_check = 0` and preserved baseline rows).

Both the standard server (`runStandardServer`) and the desktop Sidecar (`runSidecarServer`) enable `backupBeforeMigration: true`: before applying pending migrations to an existing database, Inkade takes an online `VACUUM INTO` hot backup at `<dirname(INKADE_DB_PATH)>/backups/pre-migrate-v*.db`; if migration fails, it restores that backup automatically and quarantines the corrupted `.db` / `.db-wal` / `.db-shm` files under `<dirname(INKADE_DB_PATH)>/corrupted/<timestamp>/`. Fresh first-run databases skip the empty `pre-migrate-v0` snapshot.

### Cross-Version ZIP Backup & Sync Window

- **Backup Manifest (`_inkade/backup-manifest.json`)**: Every workspace ZIP export includes `_inkade/backup-manifest.json` (`manifestVersion: 1`, `syncProtocolVersion`, `dbSchemaJournalIdx`, `exportedAt`, `completeness`). On import, malformed manifests (`malformed_manifest`), newer/unsupported versions (`unsupported_version`), or declared partial exports (`export_partial`) are surfaced as error diagnostics and mark restore completeness as `partial`.
- **Sync GA Compatibility Window**: Clients run `LOCAL_SYNC_STORAGE_VERSION = 4` with one-way atomic `v3 -> v4` migrators retained through GA+1. Post-GA wire upgrades maintain an `[N-1, N]` compatibility window; clients older than `N-1` remain permanently fail-closed under D5 with escape-bundle export.

Operational scripts:

```bash
bun run db:reset              # Back up the existing DB to <dirname>/backups/*-pre-refactor-*.db, then drop and recreate a clean seeded database
bun run db:reindex:properties # Rebuild the property index for all objects
```

> **Emergency password reset**: If the owner forgets their password, run `inkade auth reset-password --email <email> --password <newPassword> [--db <path>]` on the host machine (see `packages/cli/src/auth-reset.ts`).

---

## 7. Desktop Local Standalone Sidecar Mode (`apps/desktop`)

For single-machine local-first workflows without deploying an external server, the Tauri v2 desktop app supports an optional **Local Standalone Sidecar** mode (`apps/desktop/src-tauri/src/sidecar/` + `apps/desktop/src/sidecar-bridge.ts`):

- **Port & Lifecycle**: Binds `127.0.0.1:3456` (automatically falling back to `:0` if `3456` is occupied), guards concurrent launches with a PID-checked `<dataDir>/sidecar.lock`, and runs with `INKADE_LOCAL_AUTO_AUTH=true` and `INKADE_SANDBOX_SAME_SITE=true`.
- **Internal Secret & Mode Switching**: Passes a runtime-generated `INKADE_SIDECAR_SECRET` and executes clean SQLite `VACUUM INTO` / WAL checkpoints before migrating or switching between Local Standalone and Remote Hosted servers.
- **MCP Auto-Discovery (`~/.config/inkade/local-server.json`)**: When the desktop Sidecar starts cleanly, it writes `{ url, port, pid, serverInstanceId, dataDir, updatedAt, secret }` (`secret` included when configured) to `~/.config/inkade/local-server.json` (`0600` permissions) and removes it on clean shutdown so `@inkade/cli` (`discoverLocalServer`) and external ADE clients connect automatically without manual port edits.

---

## 8. Same-Origin Static/Dynamic Split (Optional)

The stock container serves everything — content-hashed `/assets/*`, `index.html`, `/api/*`, `/mcp`,
`/events` — from the same Bun process, and `apps/server/src/routes/static-spa.ts` already sends the
right cache directives for it:

| Path | `Cache-Control` emitted by Inkade |
| :--- | :--- |
| `/assets/*` (content-hashed build output) | `public, max-age=31536000, immutable` |
| `index.html`, deep-link HTML, `/sw.js`, `/registerSW.js`, `/manifest.webmanifest`, `/prewarm-manifest.json` | `no-cache` |
| Other root-level files (favicon, robots.txt, …) | `public, max-age=3600` |

If you want your edge (or a local volume) to absorb asset traffic, mirror exactly those semantics.
The split stays **same-origin**: HTML keeps its injected `<base href>` (or the
`X-Forwarded-Prefix`-derived prefix), SSR Open Graph tags, the strict CSP, and the Workbox service
worker. Inkade deliberately has **no** cross-origin asset base URL (`INKADE_ASSET_BASE_URL` does not
exist): rewriting HTML or asset URLs to another host breaks the service-worker precache and the
`default-src 'self'` CSP.

Extract the built SPA next to the proxy and refresh it after every image upgrade:

```bash
docker cp inkade:/app/apps/web/dist /srv/inkade/web-dist
chmod -R a+rX /srv/inkade/web-dist
```

### Nginx (static volume + API upstream)

```nginx
upstream inkade_api {
  server 127.0.0.1:3456;
  keepalive 32;
}

server {
  listen 443 ssl http2;
  server_name notes.example.com;
  client_max_body_size 50m;

  # Shared upstream settings: inherited by every proxying location below.
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header Connection "";       # keepalive to the single Bun writer
  # Only when the proxy strips an external prefix (`/notes` -> `/`):
  # proxy_set_header X-Forwarded-Prefix /notes;
  proxy_buffering off;                   # SSE (/api/v1/events) + streaming sync payloads
  proxy_cache off;
  proxy_read_timeout 30s;                # SSE keepalive comments arrive every 20s
  proxy_send_timeout 30s;

  # 1) Content-hashed build output: served from the volume, cached forever by the edge CDN.
  location /assets/ {
    root /srv/inkade/web-dist;
    try_files $uri @inkade_api;          # a stale volume degrades to Bun instead of 404ing the app
    add_header Cache-Control "public, max-age=31536000, immutable" always;
    access_log off;
  }

  # 2) Internal worker / control namespace must never be reachable from the internet.
  location = /internal { return 404; }
  location /internal/  { return 404; }

  # 3) Mutable shell + Workbox/PWA entry points: always back to the API (it answers `no-cache`).
  location = /index.html            { proxy_pass http://inkade_api; }
  location = /sw.js                 { proxy_pass http://inkade_api; }
  location = /registerSW.js         { proxy_pass http://inkade_api; }
  location = /manifest.webmanifest  { proxy_pass http://inkade_api; }
  location = /prewarm-manifest.json { proxy_pass http://inkade_api; }

  # 4) API, MCP, SSE (`/api/v1/events`, covered by `/api/`) and every SPA deep link.
  location = /mcp   { proxy_pass http://inkade_api; }
  location /api/    { proxy_pass http://inkade_api; }
  location /        { proxy_pass http://inkade_api; }

  location @inkade_api {
    proxy_pass http://inkade_api;
  }
}
```

### Caddy (static volume + API upstream)

```caddyfile
notes.example.com {
  encode zstd gzip
  root * /srv/inkade/web-dist        # site root, so the `file` matcher below can see it

  # 1) Content-hashed build output from the volume; missing hashes fall back to Bun without
  #    attaching `immutable` to 404 responses.
  handle /assets/* {
    @exists file {path}
    header @exists Cache-Control "public, max-age=31536000, immutable"
    @missing not file {path}
    reverse_proxy @missing 127.0.0.1:3456
    file_server {
      precompressed br gzip          # serve the .br/.gz siblings Inkade already emits
    }
  }

  # 2) Never expose the internal namespace.
  @internal path /internal /internal/*
  respond @internal 404

  # 3) Everything that is not an immutable asset is served same-origin by inkade-api:
  #    /, /index.html, /sw.js, /registerSW.js, /manifest.webmanifest, /prewarm-manifest.json,
  #    /api/* (including SSE at /api/v1/events), /mcp, and every SPA deep link. The SSE stream is
  #    only unbuffered because of `flush_interval -1`, and its 20s keepalive comments fit
  #    `read_timeout 30s`.
  reverse_proxy 127.0.0.1:3456 {
    flush_interval -1
    transport http {
      read_timeout 30s
    }
  }
}
```

Non-negotiables for any split template:

- `/assets/*` keeps `public, max-age=31536000, immutable`; `index.html`, `/sw.js`, `registerSW.js`,
  `manifest.webmanifest`, and `prewarm-manifest.json` must stay `no-cache` (do not add an overriding
  `expires`/`Cache-Control` there, or Workbox will serve a stale shell).
- `/`, every deep link, `/api/*` (including SSE `/api/v1/events`), and `/mcp` go back to
  `inkade-api`; a static-only edge would lose SSR Open Graph metadata and the `<base href>` rewrite.
- `proxy_read_timeout 30s` is safe because the SSE stream writes a `: keepalive` comment every 20 s
  (`apps/server/src/routes/v1/realtime.ts`). Do not enable response buffering or edge caching for
  `/api/v1/events` or `/api/v1/sync/*`.
- `/internal/*` returns 404 at the proxy *and* is never answered by the SPA fallback.

Verify after changing the proxy:

```bash
curl -sI https://notes.example.com/assets/entry-<hash>.js | grep -i '^cache-control'   # immutable
curl -sI https://notes.example.com/sw.js                  | grep -i '^cache-control'   # no-cache
curl -s -o /dev/null -w '%{http_code}\n' https://notes.example.com/internal/worker/jobs # 404
curl -sN -H 'Accept: text/event-stream' -H 'Authorization: Bearer <api-token>' \
  https://notes.example.com/api/v1/events | head -1
```

---

## 9. S3-Compatible Object Storage (R2 / AWS S3 / MinIO)

`INKADE_BLOB_DRIVER=s3` moves attachment blobs out of `<dataDir>/attachments` into any
S3-compatible bucket (the client is `aws4fetch`, MIT, Signature V4 only — no AWS SDK). The
configuration is validated fail-closed at boot and every API surface keeps the same scoped access
paths, so REST, `/mcp`, `/events`, and Sync V4 behave identically.

| Provider | `INKADE_BLOB_S3_REGION` | `INKADE_BLOB_S3_ENDPOINT` | `INKADE_BLOB_S3_FORCE_PATH_STYLE` | `INKADE_BLOB_S3_CONDITIONAL_PUT` |
| :--- | :--- | :--- | :--- | :--- |
| **Cloudflare R2** | `auto` | `https://<account-id>.r2.cloudflarestorage.com` | `true` | `if-none-match` (default) |
| **AWS S3** | e.g. `eu-central-1` | `https://s3.<region>.amazonaws.com` | `false` (virtual-hosted) | `if-none-match` (default) |
| **MinIO** | `us-east-1` | `http://minio:9000` (non-TLS needs `INKADE_BLOB_S3_ALLOW_INSECURE_HTTP=true`) | `true` | `if-none-match` |
| **Legacy / custom S3 gateways** | provider-specific | custom | usually `true` | `head-fallback` only if the endpoint rejects `If-None-Match: *` |

```env
INKADE_BLOB_DRIVER=s3
INKADE_BLOB_S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
INKADE_BLOB_S3_BUCKET=inkade-blobs
INKADE_BLOB_S3_REGION=auto
INKADE_BLOB_S3_ACCESS_KEY_ID=<key-id>
INKADE_BLOB_S3_SECRET_ACCESS_KEY=<secret>
INKADE_BLOB_S3_FORCE_PATH_STYLE=true
# INKADE_BLOB_S3_PREFIX=tenant-a/          # optional key prefix inside the bucket
# INKADE_BLOB_S3_TIMEOUT_MS=15000          # 1..300000
# INKADE_SYNC_STAGING_DIR=./data/sync-staging
```

Notes and hard rules:

- The bucket credentials need `PutObject` / `GetObject` / `HeadObject` / `DeleteObject` on the
  configured prefix. Grant nothing else; `head-fallback` is a **non-atomic** HEAD-then-PUT fallback
  and exists only for endpoints without conditional-write support.
- `INKADE_BLOB_S3_ENDPOINT` must not embed credentials, a query string, or an IP literal when
  `FORCE_PATH_STYLE=false`; production requires `https://` unless
  `INKADE_BLOB_S3_ALLOW_INSECURE_HTTP=true`.
- `INKADE_SYNC_STAGING_DIR` (default `<dataDir>/sync-staging`) holds short-lived, per-actor Sync V4
  chunk staging. Keep it on **local NVMe inside the data volume** — never S3, NFS, or a network
  share: it is read/written in tight per-chunk loops and is pruned by age.
- `sync-blobs/` is the legacy unscoped staging directory. Startup is **fail-closed** while it is
  non-empty (`services.syncBlobStore.assertLegacyStagingDrained()`): drain or delete its contents
  before upgrading a pre-`sync-staging` deployment.
- Litestream (Section 10) replicates SQLite only; it never uploads `attachments/`. With
  `INKADE_BLOB_DRIVER=local` you must `tar` that directory separately, which is another reason to
  use S3 in combination with WAL replication.
- Switching from `local` to `s3` does not move existing files. Upload the current
  `<dataDir>/attachments` tree to the bucket with your own tooling **before** flipping the driver,
  otherwise older attachments return `404`.

---

## 10. Litestream (Apache-2.0) Continuous WAL Backup

Litestream is an optional **external** sidecar (it is not bundled in the Inkade image; see
`THIRD-PARTY-NOTICES.md`) that tails `inkade.db-wal` and ships LTX frames to S3/R2/MinIO. It gives a
~1 s recovery point objective without stopping the container.

### Hard preconditions

1. **`INKADE_SQLITE_WAL_CLEANUP=false` is mandatory.** It keeps the database in WAL mode and leaves
   `-wal`/`-shm` on disk on shutdown. Without it, Inkade legitimately switches the journal back to
   `DELETE` and retires the sidecars on a clean exit; Litestream only reads WAL mode, so that
   shutdown looks like a database reset — it has to re-enable WAL and re-snapshot to guarantee
   consistency.
2. **Litestream only replicates SQLite.** It never copies `<dataDir>/attachments/` or
   `<dbDir>/backups/pre-migrate-*.db`. In production either set `INKADE_BLOB_DRIVER=s3`
   (Section 9) or `tar` the attachments directory on its own schedule. The pre-migration
   `VACUUM INTO` hot backups are local safety nets, not off-site backups; keep them in the volume
   and prune them, do not point Litestream at them.
3. **The replicator must run as the owning UID.** The image runs as `USER bun` (`1000:1000`), and
   Litestream needs to read the WAL and write its local `.inkade.db-litestream/` metadata next to
   the database. Run the sidecar with `user: "1000:1000"` and mount the same data volume; a
   root-owned container leaves root-owned files that break the next boot.
4. **Blob storage and SQLite replicas drift independently.** A database snapshot older than the
   object store leaves orphan blobs (safe, reclaimable), but an object store rolled back *behind* the
   database leaves rows pointing at missing blobs. Use bucket versioning / point-in-time snapshots on
   both sides, or pause writes during a combined restore.

### `litestream.yml` template (Litestream v0.5 schema)

The checked-in template is [`deploy/litestream.yml.example`](../deploy/litestream.yml.example). Copy it
and fill in the bucket/endpoint for your provider:

```bash
cp deploy/litestream.yml.example deploy/litestream.yml
```

| Field | Value for Inkade | Why it matters |
| :--- | :--- | :--- |
| `dbs[0].path` | `/data/inkade.db` | Must be the same file as `INKADE_DB_PATH` inside the container; never point it at a directory, or the local `backups/pre-migrate-*.db` files would be replicated as separate databases. |
| `replica.type` / `bucket` / `path` | `s3` + bucket + key prefix | R2, AWS S3, and MinIO all speak the same S3 replica. |
| `replica.endpoint` / `region` / `force-path-style` | see the table in the template | R2 uses `auto` + path style; AWS S3 uses the regional endpoint + virtual-hosted style; MinIO uses `us-east-1` + path style. |
| `replica.sync-interval` | `1s` | Upper bound on the replication RPO window (Litestream is asynchronous). |
| `snapshot.interval` / `retention` | `1h` / `24h` | Shorter snapshot intervals shorten restore replay time on write-heavy instances; retention must be longer than the interval. |

Validate the parsed configuration (`doctor` checks unknown/duplicate keys; `databases` lists
resolved DBs and replicas):

```bash
docker run --rm -v "$PWD/deploy/litestream.yml:/etc/litestream/litestream.yml:ro" \
  litestream/litestream:latest doctor -config /etc/litestream/litestream.yml
docker run --rm -v "$PWD/deploy/litestream.yml:/etc/litestream/litestream.yml:ro" \
  litestream/litestream:latest databases -config /etc/litestream/litestream.yml
```

Optional compose service (deliberately **not** part of the default `docker-compose.yml`, which must
stay single-container; supply credentials scoped to your Litestream backup bucket rather than
reusing a blob-only key):

```yaml
services:
  litestream:
    image: litestream/litestream:latest # Apache-2.0 · pin a version or digest in production
    restart: unless-stopped
    user: "1000:1000" # must match the Dockerfile `USER bun` owner of /data
    command: ["replicate", "-config", "/etc/litestream/litestream.yml"]
    environment:
      AWS_ACCESS_KEY_ID: ${LITESTREAM_S3_ACCESS_KEY_ID}
      AWS_SECRET_ACCESS_KEY: ${LITESTREAM_S3_SECRET_ACCESS_KEY}
    volumes:
      - inkade_data:/data
      - ./deploy/litestream.yml:/etc/litestream/litestream.yml:ro
```

Shut down the database writer **first** so the final frames reach the replica, then the replicator:

```bash
docker compose stop inkade
docker compose stop litestream
```

### Restore runbook

```bash
# 0) Never restore onto a live database or a running replicator.
cd /srv/inkade
docker compose stop inkade
docker compose stop litestream

# Resolve the actual Docker volume name (Compose prefixes named volumes with `<project>_`, e.g.
# `inkade_inkade_data`; inspect with `docker volume ls | grep inkade_data`).
DATA_VOL="$(docker volume ls --format '{{.Name}}' | grep -E '(^|_)inkade_data$' | head -n 1)"
test -n "$DATA_VOL"

# 1) Preserve the broken set inside the named volume so it can be inspected afterwards.
STAMP="$(date +%F-%H%M)"
docker run --rm -v "$DATA_VOL:/data" -e STAMP="$STAMP" busybox sh -eu -c '
  [ -f /data/inkade.db ] && mv /data/inkade.db "/data/inkade.db.broken-$STAMP" || true
  [ -f /data/inkade.db-wal ] && mv /data/inkade.db-wal "/data/inkade.db.broken-$STAMP.wal" || true
  [ -f /data/inkade.db-shm ] && mv /data/inkade.db-shm "/data/inkade.db.broken-$STAMP.shm" || true
  rm -f /data/inkade.db.restoring
'

# 2) Restore the newest replica into the named volume with Litestream bucket credentials.
#    Drop `-integrity-check full` for very large databases (it scans every page).
docker run --rm --user "1000:1000" \
  -e AWS_ACCESS_KEY_ID="$LITESTREAM_S3_ACCESS_KEY_ID" \
  -e AWS_SECRET_ACCESS_KEY="$LITESTREAM_S3_SECRET_ACCESS_KEY" \
  -v "$DATA_VOL:/data" -v "$PWD/deploy:/etc/litestream:ro" \
  litestream/litestream:latest restore -force \
  -config /etc/litestream/litestream.yml -integrity-check full -o /data/inkade.db /data/inkade.db

# 3) Fix ownership for the `USER bun` runtime (1000:1000).
docker run --rm -v "$DATA_VOL:/data" --user 0 busybox chown -R 1000:1000 /data
docker run --rm -v "$DATA_VOL:/data" --user 0 busybox ls -l /data

# 4) Restart the writer, then the replicator.
docker compose up -d inkade
curl -fsS http://127.0.0.1:3456/api/v1/health
docker compose up -d litestream
```

Notes for a clean recovery:

- `-force` overwrites an existing database and removes stale `-wal`/`-shm` sidecars; Step 1 still
  preserves the broken set first for postmortem inspection.
- If the path now holds a database that did **not** come from this replica (for example a ZIP export
  or another host), run `litestream reset -config /etc/litestream/litestream.yml /data/inkade.db`
  before starting the replicator so it stops trusting its local offset metadata and takes a fresh
  snapshot.
- A restored database is older than the live one, so every client sees a sync-epoch mismatch and
  rebootstrap its local replica cache automatically while keeping its outbox (see Section 6).
- Non-empty `<dbDir>/corrupted/` or a leftover `inkade.db.restoring` makes the server refuse to
  initialise an empty database; clean those up deliberately, never leave them behind.
- **Durability window (honest limits):** two independent windows stack up. Inkade opens SQLite with
  `synchronous=NORMAL`, so a machine power loss can drop the last committed transactions that were
  not yet fsynced out of the WAL (no fixed bound — typically well under a second, and never a
  corrupt database). Litestream then replicates asynchronously (`sync-interval: 1s` in the template),
  so a crash before the next sync leaves the replica at most one interval behind. A normal
  `SIGTERM`/`docker stop` of the writer drains SQLite, and the final frames reach the replica once
  Litestream runs again.
- **Disk headroom:** the pre-migration backup uses `VACUUM INTO`, i.e. a full second copy of the
  database (`<dbDir>/backups/pre-migrate-*.db`), so keep at least 2× the database size free inside
  the data volume.

---

## 11. Dual-Process Split (`docker-compose.split.yml`) & Horizontal Scaling

The stock `docker-compose.yml` stays a single-container deployment (`INKADE_WORKER_MODE=embedded`).
When PDF extraction and FTS tokenization should not compete with HTTP/SSE traffic, use
`docker-compose.split.yml` to split the system along the three-plane boundary:

| Plane | Process | Scaling | Responsibilities |
| :--- | :--- | :--- | :--- |
| **Control & State** | `inkade-api` | **Exactly one active replica** | Sole SQLite WAL writer, `CommandPipeline`, `SseHub`, search index, schedulers, auth/token scope, AI/embedding keys, `/internal/worker/*` gateway |
| **Compute** | `inkade-worker` | **1..N replicas** (`--scale inkade-worker=N`) | Stateless PDF extraction and FTS tokenization. Zero `/data` volume, zero published ports, no SQLite handle, no AI/S3 credentials; talks to the API only through `/internal/worker/*` |
| **Storage** | `BlobObjectStore` (`local` or `s3`) + SQLite volume | — | Durable blobs and the single SQLite database (optionally replicated by Litestream) |

> **Honest boundary:** SQLite WAL allows many readers but only one active writer. Never scale
> `inkade-api` above one replica against the same `/data` volume — only `inkade-worker` replicas
> scale horizontally. The workers are stateless; killing any worker mid-task is safe because its
> lease expires and another replica (or a restarted one) reclaims the job.

### Step 1: Generate the shared worker secret

`INKADE_WORKER_SECRET` authenticates every `/internal/worker/*` request. It must be at least 32
characters; generate one and add it to `.env` next to `INKADE_AUTH_SECRET`:

```bash
openssl rand -hex 32
# then in .env:
# INKADE_WORKER_SECRET=<paste-the-64-char-hex-secret>
```

`inkade-api` runs with `INKADE_WORKER_MODE=remote`; `inkade-worker` connects to
`http://inkade-api:3456` over the private Compose network. Missing or short secrets fail closed at
startup (and Compose refuses to render the file without the variable).

### Step 2: Start the API + worker(s)

```bash
docker compose -f docker-compose.split.yml up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
docker compose -f docker-compose.split.yml logs -f inkade-worker
```

Horizontal scaling needs no code or volume change (the worker service deliberately has no fixed
`container_name`, no `ports`, and no `volumes`):

```bash
docker compose -f docker-compose.split.yml up -d --scale inkade-worker=3
```

Each replica accepts the task kinds listed in `INKADE_WORKER_KINDS` (default
`fts_tokenize,blob_extract_pdf`), renews leases on `INKADE_WORKER_LEASE_MS` (default `30000`, min
`10000`), and long-polls `/internal/worker/claim` for `INKADE_WORKER_CLAIM_WAIT_MS` (default
`15000`, max `15000`). By default `inkade-worker` enables automatic RSS high-water mark recycling
via `INKADE_WORKER_MAX_RSS_MB` (empty passthrough in `docker-compose.split.yml` so `worker.ts`
applies the profile defaults `512/768/1536` MiB for `micro`/`standard`/`large` automatically; `0`
disables) so replicas gracefully drain in-flight work and exit `0` for clean container restart
(see Section 13).

### Optional: Litestream continuous backup

When running the `litestream` profile, **you must set `INKADE_SQLITE_WAL_CLEANUP=false`** in `.env`
so Inkade keeps WAL mode and leaves `-wal`/`-shm` in place on shutdown (see Section 10). Copy the
template, fill in the backup bucket, and supply dedicated credentials:

```bash
cp deploy/litestream.yml.example deploy/litestream.yml
# .env:
# INKADE_SQLITE_WAL_CLEANUP=false
# LITESTREAM_S3_ACCESS_KEY_ID=<backup-bucket-key-id>
# LITESTREAM_S3_SECRET_ACCESS_KEY=<backup-bucket-secret>
docker compose -f docker-compose.split.yml --profile litestream up -d
```

The replicator runs as `user: "1000:1000"` (matching the image's `USER bun`), mounts the same
`inkade_data:/data` volume read-write (it needs the WAL and its local Litestream metadata), and
reads `./deploy/litestream.yml` read-only. Use keys scoped to the backup bucket only — never reuse
the blob-store keys.

### Optional: local MinIO for development/testing

The `minio` profile starts a single-node S3-compatible server on ports `9000`/`9001`. It is
**development/testing only** (default credentials, no TLS); production deployments should use R2
or AWS S3 with scoped keys.

```bash
docker compose -f docker-compose.split.yml --profile minio up -d
# .env for local S3 blob trials:
# INKADE_BLOB_DRIVER=s3
# INKADE_BLOB_S3_ENDPOINT=http://minio:9000
# INKADE_BLOB_S3_BUCKET=inkade-blobs
# INKADE_BLOB_S3_REGION=us-east-1
# INKADE_BLOB_S3_ACCESS_KEY_ID=inkade
# INKADE_BLOB_S3_SECRET_ACCESS_KEY=inkade-dev-only-password
# INKADE_BLOB_S3_FORCE_PATH_STYLE=true
# INKADE_BLOB_S3_ALLOW_INSECURE_HTTP=true
```

### Graceful shutdown order

Drain the compute plane first, then the SQLite writer, and finally the replicator so the last WAL
frames reach the backup replica:

```bash
# 1) Workers stop claiming immediately; in-flight jobs finish or their leases expire.
docker compose -f docker-compose.split.yml stop inkade-worker
# 2) API drains HTTP/SSE and checkpoints SQLite (keeps WAL when WAL cleanup is disabled).
docker compose -f docker-compose.split.yml stop inkade-api
# 3) Litestream (only when the profile is enabled) flushes its final frames.
docker compose -f docker-compose.split.yml stop litestream
```

Both `inkade-api` and `inkade-worker` set `stop_grace_period: 30s`: `inkade-api` drains active
HTTP/SSE connections and checkpoints SQLite before exit, while `inkade-worker` immediately stops
claiming and aborts pending long-polls/in-flight downloads (any abandoned lease expires and is
reclaimed cleanly once a worker starts again). A hard `SIGKILL` of a worker never affects the API
or the database.

### Public proxy boundary

`/internal/*` is an internal-only surface authenticated with `INKADE_WORKER_SECRET`. It is mounted
at the root path (never under `INKADE_BASE_PATH`) and must **never** be reachable from the public
internet: keep the Nginx `location /internal/ { return 404; }` / Caddy `respond @internal 404`
rules from Section 8 in front of `inkade-api`, and do not publish the API port directly to the
public network. Verify:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://notes.example.com/internal/worker/claim  # 404
curl -fsS http://127.0.0.1:3456/api/v1/health
```

---

## 12. Memory Profiles & `--smol` Auto-Passthrough

`INKADE_MEMORY_PROFILE` (`auto` default, `micro`, `standard`, `large`) governs compute-plane
concurrency, vector-index budgets, and whether the container entrypoint enables Bun's `--smol`
compact heap flag. Invalid explicit or env values fail closed at application startup.

### Profile Tiers

| Profile | Memory Trigger (`auto`) | Docker Resource Example | `--smol` & JIT Policy | Compute Concurrency (`total / bg / reserved`) | Vector Index / Centroid Budget |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`micro`** | `<= 1536 MiB` (`1.5 GiB`) or unreadable fallback | `1C/1G + 2G swap` (`cpus: 1`, `mem_limit: 1g`, `memswap_limit: 3g`) | `bun --smol` auto-inserted; **full-speed JIT stays enabled** | `1 / 1 / 0` | `64 MiB` / `64` entries |
| **`standard`** | `> 1536 MiB` and `< 6 GiB` (primary tier) | `2C/2G`–`2C/4G` (`cpus: 2`, `mem_limit: 2g`, `memswap_limit: 2g`) | No `--smol`; full-speed JIT | `2 / 1 / 1` (1 foreground interactive slot always reserved) | `256 MiB` / `256` entries |
| **`large`** | `>= 6 GiB` | `>= 6g` RAM | No `--smol`; full-speed JIT | `4 / 3 / 1` (1 foreground interactive slot always reserved) | `1024 MiB` / `1024` entries |

> **Why full-speed JIT remains enabled on `micro`**: disabling DFG/FTL JIT caused severe vector-scan
> and Markdown-parse latency regressions in benchmarks, so Inkade never sets `BUN_JSC_useJIT=0` by
> default on any tier. On `standard` and `large`, reserving 1 interactive compute slot prevents
> background PDF/FTS/import jobs from starving foreground saves, sync pushes, or MCP writes.

### Detection Order & `docker-entrypoint.sh` Passthrough Contract

Both [`apps/server/src/lib/memory-profile.ts`](../apps/server/src/lib/memory-profile.ts) and
[`deploy/docker-entrypoint.sh`](../deploy/docker-entrypoint.sh) (`/usr/local/bin/docker-entrypoint.sh`
in the container image) resolve memory limits in strict priority order:

1. **Explicit `INKADE_MEMORY_PROFILE`** (trimmed, case-insensitive): `micro`, `standard`, or `large`
   takes precedence immediately; `auto` or empty proceeds to probe limits.
2. **cgroup v2** (`/sys/fs/cgroup/memory.max`): ignores `"max"`, non-numeric strings, `<= 0`, and
   values `>= 1 PiB` (`1125899906842624` bytes).
3. **cgroup v1** (`/sys/fs/cgroup/memory/memory.limit_in_bytes`): ignores non-numeric strings, `<= 0`,
   and unlimited sentinels `>= 1 PiB` (such as Linux `PAGE_COUNTER_MAX` ~`9223372036854771712`).
4. **Host RAM**: `os.totalmem()` in Bun, or `MemTotal:` (KiB) in `/proc/meminfo` inside
   `docker-entrypoint.sh`.
5. **Conservative fallback**: defaults to `micro` if none of the probes yield a valid positive cap.

`deploy/docker-entrypoint.sh` is strictly **passthrough** (`exec` as PID 1 so `SIGTERM` reaches
the target process directly):

- It inserts `--smol` (`shift; exec bun --smol "$@"`) **only** when `$1` is `bun`, `--smol` is not
  already in the remaining arguments, and the resolved profile is `micro`.
- Both `inkade` (`CMD ["bun", "apps/server/dist/index.js"]`) and `inkade-worker`
  (`command: ["bun", "apps/server/dist/worker.js"]`) preserve their original command contracts.
- `standard`/`large`, non-`bun` commands (`sh`, etc.), commands already containing `--smol`, and
  invalid `INKADE_MEMORY_PROFILE` values execute verbatim (`exec "$@"`) so the Bun server/worker
  performs fail-closed validation itself.

---

## 13. Token Counting & Split Worker RSS Recycling

### `INKADE_TOKEN_COUNTING_MODE` (`estimate` | `bpe`)

Configured in [`apps/server/src/lib/token-counting-config.ts`](../apps/server/src/lib/token-counting-config.ts):

- **`estimate`** (default): calibrated zero-vocabulary estimator for Context Pack, Guidance, and Ask
  RAG assembly/truncation with zero tokenizer dictionary RAM overhead.
- **`bpe`**: verifies resolvability of `gpt-tokenizer/encoding/cl100k_base` at boot without eagerly
  loading tables, then lazily loads `cl100k_base` on the first actual token-count or truncation
  call. `chunkEntityContent` stays `estimate`-only regardless of this setting so short-lived
  vector-chunking subprocesses never pay vocabulary load cost.
- **Single-binary (`$bunfs`) fallback**: in compiled Desktop sidecar runtimes without external
  `node_modules`, `bpe` logs a warning and safely falls back to `estimate` instead of crashing; in
  standard Node/Bun/Docker runtimes, an unresolvable `bpe` dependency fails closed at startup.

### Split Worker RSS High-Water Mark (`INKADE_WORKER_MAX_RSS_MB`)

In split topology (`docker-compose.split.yml`), long-lived `inkade-worker` processes recycle
themselves gracefully when RSS climbs after heavy PDF extractions:

- **Defaults by profile** (when `INKADE_WORKER_MAX_RSS_MB` is unset or empty, including in
  `docker-compose.split.yml`): `micro: 512` MiB, `standard: 768` MiB, `large: 1536` MiB.
- **Overrides**: set any integer in `128..65536` (MiB), or set `0` to disable automatic RSS
  recycling (`null`). Any other value fails closed at worker startup.
- **Graceful `beginDrain()` cycle**: when `RemoteWorkerRunner` samples `process.memoryUsage.rss()`
  (at the top of each `runLoop()` iteration and in each task's `finally` block) at or above the
  threshold, it calls `beginDrain()` — immediately stopping new `/internal/worker/claim`
  polls without aborting in-flight tasks, waits for all in-flight tasks to `/complete` or `/fail`,
  logs `"inkade-worker drained cleanly for restart"`, and exits `0` so Docker's
  `restart: unless-stopped` brings up a fresh low-memory replica.

---

## 14. Explicit Failure Semantics

Inkade fails explicitly and preserves retryability or completeness diagnostics rather than silently
truncating content, dropping structures, or faking success:

| Surface | Condition | Wire / Artifact Behavior |
| :--- | :--- | :--- |
| **Compute & Parse HTTP / MCP** | `COMPUTE_RESOURCE_LIMIT` (e.g. unsegmentable Markdown exceeding bounded parse limits), `COMPUTE_BUSY`, `COMPUTE_QUEUE_TIMEOUT`, `COMPUTE_EXEC_TIMEOUT`, `COMPUTE_ABORTED`, `COMPUTE_UNAVAILABLE` | Mapped via `mapComputeJobError()` to HTTP **`503 SERVICE_UNAVAILABLE`** with `details.retryable: true` (`COMPUTE_OOM` maps to HTTP `503 SERVICE_UNAVAILABLE` with `retryable: false`; `COMPUTE_INVALID_REQUEST` maps to `400 VALIDATION_ERROR`). |
| **Sync Push (`/api/v1/sync/push`)** | Oversize / `COMPUTE_OOM` single item or atomic group rollback | Unrecoverable per-item payload failures reject and dead-letter with `PAYLOAD_TOO_LARGE` without poisoning unrelated items in a mixed batch; transient compute limits return `SERVICE_UNAVAILABLE`. When any member of an atomic `groupId` fails, the transaction rolls back and innocent siblings receive **`GROUP_ABORTED`** (`permanentSyncRejection: false`, retried by `@inkade/sync-engine`). |
| **Full Workspace ZIP Export** | Missing attachment blobs, restricted token scope, unexported built-ins, or truncated relations | Emits `_inkade/backup-manifest.json` with **`completeness: "partial"`** plus explicit `warnings` and `missingAttachments` diagnostics; import surfaces `partial` / manifest diagnostics explicitly. |
| **Streaming Uploads & Body Limits** | Exceeding `SYNC_JSON_BODY_MAX_BYTES`, `DOCUMENT_WRITE_JSON_MAX_BYTES`, `SYNC_BLOB_CHUNK_MAX_BYTES`, or attachment/import caps | Enforced mid-stream (`readRequestBytesWithLimit` returns **`413 PAYLOAD_TOO_LARGE`**; `streamUploadToTempFile` / `streamMultipartToTempFile` cleans up `0600` temp files and returns **`400 VALIDATION_ERROR`** or **`413 PAYLOAD_TOO_LARGE`**), and sets **`Connection: close`** (RFC 9112 §9.6) to prevent HTTP/1.1 keep-alive desynchronization. |

---

## 15. Memory & Runtime Troubleshooting Runbook

### 1. Verify Resolved Profile & Startup Flags

Check server and worker boot logs immediately after container start:

```bash
docker compose logs inkade | grep -E "Resolved server memory profile|without recommended --smol"
docker compose -f docker-compose.split.yml logs inkade-worker | grep -E "inkade-worker starting|drained cleanly|RSS high-water mark"
```

Confirm `memoryProfile`, `source` (`env` / `cgroup-v2` / `cgroup-v1` / `os-totalmem`),
`hasSmolFlag`, `tokenCountingMode`, `maxConcurrentComputeTotal`, `maxConcurrentBackgroundCompute`,
and `reservedInteractiveComputeSlots` match your provisioned container limits.

### 2. Query Admin Memory Diagnostics

With an authenticated owner/admin session or full-privilege admin API token, inspect live process
RSS/anon memory, cgroup peak counters, compute queue wait/depth metrics, and fallback/degradation
reasons via:

```bash
curl -fsS -H "Authorization: Bearer <admin-token>" \
  http://127.0.0.1:3456/api/v1/admin/memory-diagnostics
```

### 3. Inspect Container cgroup Peak & Swap Usage

```bash
# cgroup v2 inside the container (or host container cgroup dir)
docker compose exec inkade sh -c \
  'for f in memory.current memory.peak memory.max memory.swap.current memory.swap.max; do [ -r "/sys/fs/cgroup/$f" ] && printf "%s: %s\n" "$f" "$(cat "/sys/fs/cgroup/$f")"; done'

# cgroup v1 fallback
docker compose exec inkade sh -c \
  'for f in memory.usage_in_bytes memory.max_usage_in_bytes memory.limit_in_bytes; do [ -r "/sys/fs/cgroup/memory/$f" ] && printf "%s: %s\n" "$f" "$(cat "/sys/fs/cgroup/memory/$f")"; done'
```

If `memory.peak` hits `memory.max` on a `1g` container, verify `memswap_limit: 3g` is set for
`1C/1G + 2G swap` (`micro` profile) or step up to `standard` (`2C/2G`).

### 4. Check SQLite WAL Growth & Checkpoint State

```bash
docker compose exec inkade ls -lh /data/inkade.db*
```

- Large `/data/inkade.db-wal` files indicate sustained write activity or an external reader holding a
  WAL snapshot; clean `SIGTERM` shutdown with `INKADE_SQLITE_WAL_CLEANUP=true` (default) runs
  `PRAGMA wal_checkpoint(TRUNCATE)` automatically.
- Pre-migration `VACUUM INTO` hot backups (`<dbDir>/backups/pre-migrate-v*.db`) require roughly 2×
  the database file size in free disk space.

### 5. Desktop Single-Binary Sidecar Lock & `--smoke` Verification

- **Lock & discovery files**: the desktop sidecar guards `<dataDir>` against split-brain SQLite
  writers with `<dataDir>/sidecar.lock` (PID-checked; live holders abort with `SIDECAR_LOCKED`,
  crashed stale locks are reclaimed) and writes `~/.config/inkade/local-server.json` (`0600`),
  removing both on clean shutdown.
- **Compiled sidecar verification**: run the full `--smoke` probe after building the Web SPA to
  verify static/runtime `--compute-job` module isolation (`serverEntryLoaded=false`, peak RSS
  `<= 320 MiB`, no `sidecar.lock` created by compute children), HTTP/SPA/CSRF checks, FTS5 indexing,
  clean WAL/lock cleanup, and restart persistence (`PRAGMA quick_check`):

```bash
bun run build:web
bun run build:sidecar -- --smoke
```
