# Create and edit a document

Create and edit a document lets a user open a zero-modal draft at `/docs/new`, materialize an article or outline only once they type real content, keep zero ghost documents when leaving untouched, and verify that title and body persist across reloads and in `/library`.

## Sub-features

- `doc-untouched-zero-leak` leaves `/docs/new` without typing and creates zero empty documents on the server.
- `doc-create-article` types a title and body in `/docs/new`, promotes the URL to `/docs/doc_*`, and persists content.
- `doc-reload-and-library` confirms persisted title and body after a hard reload, in `/library`, and via read-only REST API.
- `doc-create-outline` switches the `/docs/new` starter strip to outline mode and materializes an outline document with a `nod_*` node.

## How to get to it (user POV)

- Navigate directly to `/docs/new` (or click the new-document entry in the workspace sidebar/header).
- Open `/docs/new?draftKey=<key>` and click the outline starter (`starter-outline-doc`) for an outline document.
- Return to `/library` to locate and reopen any saved document.

## Driving it with control-inkade

Preconditions:

- `control-inkade doctor` reports `ok: true` with `spacesCount >= 1` and `zh-CN` locale.
- Set `CTRL=".agents/skills/verify-inkade/scripts/control-inkade"`.

- **Untouched draft creates zero documents.** Record existing document count, open `/docs/new`, then leave for `/daily`. Run `$CTRL api GET "/api/v1/documents?limit=200"`, `$CTRL browser goto /docs/new`, `$CTRL browser wait --testid new-doc-starter-strip`, `$CTRL browser goto /daily`, and `$CTRL api GET "/api/v1/documents?limit=200"`. No new non-daily document appears in the second API response.
- **Open article draft and enter title + body.** Open `/docs/new`, focus the inline title, type a unique title, press `Enter`, and type body text. Run `$CTRL browser goto /docs/new`, `$CTRL browser click --testid document-inline-title`, `$CTRL browser type "验证新建文章-Alpha"`, `$CTRL browser press Enter`, and `$CTRL browser type "这是通过真实浏览器输入并落库的正文内容。"`. Both title and body render in the editor.
- **Wait for lazy materialization.** Wait for URL promotion from `/docs/new` to `/docs/doc_*`. Run `$CTRL browser wait --url "/docs/doc_" --timeout 10000` and `$CTRL browser url`. The URL contains a `doc_` document ID.
- **Verify server persistence and hard reload.** Query the materialized document ID via API (polling briefly if the 260ms/750ms debounce is still flushing) and reload the browser. Run `$CTRL api GET "/api/v1/documents/<docId>"` and `$CTRL browser reload`, then `$CTRL browser wait --testid document-inline-title` and `$CTRL browser text --testid document-inline-title`. Both API `contentMarkdown` and the reloaded page show `"验证新建文章-Alpha"` and `"这是通过真实浏览器输入并落库的正文内容。"`.
- **Confirm in `/library` second view.** Navigate to `/library` and confirm the document is listed. Run `$CTRL browser goto /library` and `$CTRL browser wait --text "验证新建文章-Alpha"`. The saved document appears in the Library listing.
- **Materialize an outline document from starter strip.** Open a fresh draft, click the outline starter, and type a first node. Run `$CTRL browser goto "/docs/new?draftKey=verify-outline"`, `$CTRL browser click --testid starter-outline-doc`, `$CTRL browser click --selector ".inkade-pm-outliner .ProseMirror"`, `$CTRL browser type "大纲首节点验证"`, and `$CTRL browser wait --url "/docs/doc_" --timeout 10000`. The URL promotes to a distinct `/docs/doc_*` ID and `[data-outline-item][data-node-id^="nod_"]` appears.
- **Proof.** Capture ARIA snapshot, screenshot, and zero-error browser check. Run `$CTRL browser snapshot --path create-and-edit-document/article.aria.txt`, `$CTRL browser screenshot --path create-and-edit-document/article.png`, and `$CTRL browser errors`. Artifacts show Inkade chrome and the saved title/body, and `browser errors` reports `count: 0`.

## Gotchas

- Title saves debounce for 750ms and body saves debounce for 260ms; wait for `/docs/doc_` URL promotion and verify via `api GET /api/v1/documents/<docId>` before concluding a reload lost data.
- Visiting `/docs/new` without a distinct `?draftKey=` reuses the same draft slot if a prior draft was left unsaved in local storage.
- Pressing `Enter` in `document-inline-title` moves focus into the ProseMirror body; do not assume focus remains on the title input.
