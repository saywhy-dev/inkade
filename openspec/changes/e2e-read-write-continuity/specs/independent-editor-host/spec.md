# independent-editor-host Delta Specification

## MODIFIED Requirements

### Requirement: Hardened WebView bridge trust boundary and cold-load KaTeX hydration
`EditorBridgeContract` and `packages/editor-host` SHALL enforce strict CSP, Mermaid `securityLevel: "strict"`, KaTeX `trust: false`, strict Zod schemas, origin binding, unconditional `sessionToken` checks, silent zero-response drops on untrusted origins and `__INKADE_MOBILE_CANVAS_RECEIVE__`, bounded native recovery on mismatch or mounted `flush_now` ack timeout, and dynamic KaTeX hydration outside the boot closure.

#### Scenario: Untrusted origin or missing sessionToken is rejected while offline native WebViews succeed
- **WHEN** an untrusted origin or tokenless message is posted to the bridge (or via `__INKADE_MOBILE_CANVAS_RECEIVE__` with a wrong token), or an offline Android (`https://appassets.androidplatform.net`) / iOS (`inkade-app://localhost`) WebView loads a math/Mermaid document with a valid `sessionToken`
- **THEN** untrusted origins and invalid receive-hook calls are dropped fail-closed with zero `postMessage` response, offline Android/iOS native WebViews operate normally with strict Mermaid and `trust: false` KaTeX, and cold-loaded math renders cleanly after dynamic chunk hydration without entering the static boot closure

#### Scenario: Trusted-origin mismatch or foreground mounted flush ack timeout triggers bounded native session rebuild
- **WHEN** a trusted-origin `MessageEvent` fails `sessionToken` validation (`bridge_auth_mismatch`) OR a foreground mounted WebView's eligible `flush_now` injection (`done_edit`, `doc_switch`, `session_fence_doc_switch`, `appstate_resume_retry`, or `dirty_probe`) times out without teardown cancellation (`settleAll`)
- **THEN** the bridge rejects payload mutation fail-closed, the native host persists the latest known draft snapshot and performs at most one WebView session rebuild with a fresh token before displaying an explicit unsaved-state warning banner, while teardown/exit/background flushes (`navigate_back`, `appstate_background`, `crash_draft_background`, `unmount`) persist the draft without rebuilding or blocking navigation
