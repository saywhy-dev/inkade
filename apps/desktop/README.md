# `apps/desktop`

Tauri v2 light desktop wrapper around `apps/web`:
- Global quick-capture shortcut (`apps/web` `/quick-capture?chromeless=1` route)
- System tray waiting-input badge (`useAppShellLifecycle` + `@inkade/desktop/bridge`)
- `inkade://` deep links to jump straight into bound external agent threads or views

## Local Standalone Sidecar mode

The desktop app supports a first-class **Local Standalone Sidecar** mode for offline-first, single-machine use without a separately deployed server:

- **Lifecycle & bridge**: Native sidecar supervision lives in `apps/desktop/src-tauri/src/sidecar/` (spawn, readiness beacon, health/shutdown, cloud-sync directory guard, binary/web-dist discovery), with the renderer IPC bridge in `apps/desktop/src/sidecar-bridge.ts`.
- **Build & smoke verification**: `scripts/build-sidecar.ts` compiles `apps/server/src/index.ts` into a standalone binary; `bun run scripts/build-sidecar.ts --smoke` verifies packaged inline migrations, HTTP/auth boundaries, FTS5 search, clean shutdown, and restart persistence.
- **Loopback & locking**: Binds `127.0.0.1:3456` and falls back to an ephemeral `:0` port when `3456` is occupied; concurrent launches are guarded by `<dataDir>/sidecar.lock`.
- **Secret & discovery**: Passes a runtime-generated `INKADE_SIDECAR_SECRET` (plus `INKADE_SANDBOX_SAME_SITE=true` / local auto-auth) and writes `~/.config/inkade/local-server.json` (`0600`, `XDG_CONFIG_HOME` aware) on startup for `@inkade/cli` and external ADE auto-discovery; removes it on clean shutdown.
- **Backups**: The sidecar enables pre-migration `VACUUM INTO` hot backups (`backupBeforeMigration: true`) and rotates startup hot backups under `<dataDir>/backups/`.
- **Data portability**: Supports resumable Local -> Remote migration (`apps/desktop/src/migration-engine.ts`) and real-directory Markdown escape mirroring (`apps/desktop/src/markdown-mirror.ts` + `apps/desktop/src/mirror-tauri-fs.ts`).

## Remote Hosted mode

The desktop wrapper can also connect to a user-configured remote Inkade server URL (for example a self-hosted VPS instance) and run the same Web workspace over the network.

> Note: Cross-platform release packaging, code signing/notarization, and auto-update (`tauri-plugin-updater`) are not yet wired into CI.
