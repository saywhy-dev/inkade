# `apps/desktop`

Tauri v2 light desktop wrapper around `apps/web`:
- Global quick-capture shortcut (`apps/web` `/quick-capture?chromeless=1` route)
- System tray waiting-input badge (`useAppShellLifecycle` + `@inkade/desktop/bridge`)
- `inkade://` deep links to jump straight into bound external agent threads or views

> Note: Bundling an embedded `apps/server` sidecar is currently deferred; the desktop wrapper connects to a configured Inkade server URL (default `http://127.0.0.1:3456`).
