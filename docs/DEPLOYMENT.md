# Inkade Self-Hosting & Deployment Guide

> [Back to README](../README.md) · [简体中文主文档](../README.zh-CN.md)

Inkade is designed to run as a **zero-external-dependency single container** for individuals and small teams, while preserving clean architectural seams (`packages/db` repository ports and workspace isolation) for future multi-tenant scaling.

---

## 1. Runtime Footprint (What Runs in the Container)

A single `bun apps/server/src/index.ts` process serves all subsystems on `PORT` (default `3456`):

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
| **SQLite + Blobs** | `INKADE_DB_PATH` & `INKADE_DATA_DIR` | SQLite WAL + FTS5 + single-source Drizzle baseline (`0000_enterprise_kernel.sql` + `0001_fts5.sql`) tables and attachment/sync blob staging on persistent disk |

On `SIGINT` / `SIGTERM`, the server stops accepting new traffic, cleanly closes active SSE & request handlers, and runs `PRAGMA wal_checkpoint(TRUNCATE)` before exit.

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

Never copy `inkade.db` with plain `cp` while writes are happening in WAL mode. Use SQLite's online backup API or **Litestream**:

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

Schema migrations run automatically on server startup from the Drizzle SQL files (`packages/db/drizzle/*.sql`). The baseline (`0000_enterprise_kernel.sql`, `0001_fts5.sql`, `meta/0000_snapshot.json`) is **permanently frozen**; future schema changes must be appended strictly as incremental `idx >= 2` migrations. CI enforces this via `bun run check:drizzle-immutability` (verifying frozen SHA-256 hashes, journal append-only ordering, `migrations-inline.ts` parity, and an in-memory SQLite incremental upgrade probe with `PRAGMA foreign_key_check = 0` and preserved baseline rows).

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
