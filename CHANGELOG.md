# Changelog

All notable changes to Inkade are documented here. The project follows [Semantic Versioning](https://semver.org/) and aligns every workspace, desktop, mobile, clipper, ADE plugin, and runtime version surface to the root `package.json` / `INKADE_VERSION`.

## [0.1.0] - 2026-12-16

First public pre-release (v1.0 readiness remediation).

### Added
- **Desktop packaging chain**: `bun run build:sidecar`, `bun run build:desktop`, bundled `web-dist` resources in Tauri config, macOS Hardened Runtime entitlements, HTTPS sandbox frame CSP support, and a loopback-pinned sidecar `HOST=127.0.0.1`.
- **Docker distribution**: ADE plugin zip (`dist/ade-plugins/inkade-ade-plugins.zip`), `LICENSE`, and `THIRD-PARTY-NOTICES.md` in the runtime image; `INKADE_BASE_PATH`-aware healthcheck; full `.env.example` env forwarding in `docker-compose.yml`; bind-mount UID guidance.
- **First-run setup**: `bun run init:env` creates `.env` with a generated 64-character `INKADE_AUTH_SECRET`; README quick starts updated for first-copy-paste Docker Compose boots.
- **Release engineering**: `.github/workflows/release.yml` for `v*` tags (GHCR image, GitHub Release, Clipper/CLI/ADE artifacts, `SHA256SUMS`), `CHANGELOG.md`, and `bun run check:version-parity` across root/workspaces/Tauri/Cargo/Mobile/Clipper/ADE plugins/`INKADE_VERSION`.
- **Compliance & privacy gates**: `bun run check:privacy-hygiene` (personal paths, internal thread references, private hostnames), Cargo.lock license audit against `packaging/cargo-licenses.json` with 5 documented Tauri MPL-2.0 approvals plus Unicode-3.0, and vendored asset attribution audit in `check:licenses`.
- **Sync V3 & integration docs**: rewrote `docs/INTEGRATION-GUIDE.md` around Sync V3 (`protocolVersion = 3`), 40 MCP tools, 49 `ID_PREFIXES`, 27 `CORE_ENTITY_TYPES`, and accurate private-workspace distribution guidance.

### Changed
- Firefox Clipper adds AMO `gecko.data_collection_permissions: { required: ["none"] }`, `clipper@inkade.app`, and version parity at `0.1.0`.
- Mobile editor WebView shows a retryable 10-second handshake timeout/error overlay; iOS adds local-network usage description and ATS local networking, plus explicit `buildNumber`/`versionCode`.
- CI runs on `dev` and `workflow_dispatch`; Android CI verifies packaged APK `web-dist` parity via `--apk`.
- Release ratchet-lock baseline resolver handles release tag pushes and initial `main` pushes via parent commit instead of self-comparison.

### Fixed
- Scrubbed personal absolute paths, internal thread references, and private hostnames from public docs and shipped skill prompts.
- Fixed version drift across Clipper (`0.2.0` → `0.1.0`), desktop/mobile/Cargo/Tauri/ADE plugin manifests, and `INKADE_VERSION`.
- Hardened sidecar `--smoke` to reject the standalone fallback HTML and prove a real bundled SPA asset serves.
