# Inbox triage and quick capture

Inbox triage and quick capture lets a user review incoming clips in a two-pane `/inbox?tab=clips` view with `j`/`k` keyboard navigation, archive an item with `e` and immediately restore it with `撤销`, and open the `新增快记` Quick Capture modal from the workspace.

## Sub-features

- `inbox-two-pane` renders clip cards in the left triage list and the active clip body in the right reader pane.
- `inbox-jk-navigation` moves the active cursor down (`j`) and up (`k`) while updating the reader pane.
- `inbox-archive-undo` archives the active clip with `e`, shows the `已归档出 Inbox` toast, and restores it via `撤销`.
- `quick-capture-open` opens the `新增快记` (`quick-capture-dialog`) modal and detects URL input.

## How to get to it (user POV)

- Navigate to `/inbox?tab=clips` (or click `Inbox` in the sidebar and choose the Clips tab).
- Click the `新增快记` button in the workspace chrome from `/inbox` or `/daily`.

## Driving it with control-inkade

Preconditions:

- `control-inkade doctor` reports `ok: true` and `zh-CN` locale.
- Set `CTRL=".agents/skills/verify-inkade/scripts/control-inkade"`.
- Seed two clip documents in `spc_inbox`:
  `$CTRL api POST /api/v1/documents --data '{"spaceId":"spc_inbox","kind":"clip","title":"Inbox条目一-Verify","contentMarkdown":"# Inbox条目一-Verify\n\n第一条剪藏正文。","tags":["triage"],"sourceUrl":"https://example.org/one"}'`
  `$CTRL api POST /api/v1/documents --data '{"spaceId":"spc_inbox","kind":"clip","title":"Inbox条目二-Verify","contentMarkdown":"# Inbox条目二-Verify\n\n第二条剪藏正文。","tags":["triage"],"sourceUrl":"https://example.org/two"}'`

- **Open Inbox clips triage.** Navigate to `/inbox?tab=clips` and wait for the heading and both cards. Run `$CTRL browser goto "/inbox?tab=clips"`, `$CTRL browser wait --role heading --name "Inbox" --exact`, and `$CTRL browser wait --text "Inbox条目二-Verify"`. Both clips appear in the left pane.
- **Verify `j`/`k` navigation.** Select the top card (`Inbox条目二-Verify`), press `j` to move to `Inbox条目一-Verify`, then press `k` to return. Run `$CTRL browser click --selector 'button:has-text("Inbox条目二-Verify")'`, `$CTRL browser press j`, `$CTRL browser wait --text "第一条剪藏正文。"`, `$CTRL browser press k`, and `$CTRL browser wait --text "第二条剪藏正文。"`. The reader pane updates synchronously with `j`/`k`.
- **Verify `e` archive and `撤销` undo.** Press `e` to archive the active clip, wait for the toast, then click `撤销`. Run `$CTRL browser press e`, `$CTRL browser wait --text "已归档出 Inbox"`, `$CTRL browser click --role button --name "撤销" --exact`, and `$CTRL browser wait --text "Inbox条目二-Verify"`. The archived card disappears on `e` and returns on `撤销`.
- **Open Quick Capture dialog.** Click `新增快记` and paste a URL into the capture field. Run `$CTRL browser click --role button --name "新增快记"`, `$CTRL browser wait --testid quick-capture-dialog`, `$CTRL browser fill --placeholder "https://..." --value "https://example.org/article"`, and `$CTRL browser wait --text "检测到网页链接"`. Quick Capture detects the link and shows the clean-and-clip action.
- **Proof.** Close the dialog with `Escape`, capture ARIA snapshot, screenshot, and zero-error check. Run `$CTRL browser press Escape`, `$CTRL browser snapshot --path inbox-and-quick-capture/inbox.aria.txt`, `$CTRL browser screenshot --path inbox-and-quick-capture/inbox.png`, and `$CTRL browser errors`. Artifacts show both restored clips and `count: 0` errors.

## Gotchas

- `j`, `k`, and `e` only trigger Inbox shortcuts when focus is outside an input or contenteditable field; click a clip card first if shortcuts do not fire.
- Do not click `抓取并清洗正文 Markdown` against real external internet URLs during offline/isolated verification (SSRF guard also rejects loopback URLs); use `e2e/inbox-clipper-scope.spec.ts` when testing the mock fixture HTTP fetcher.
- The `撤销` toast auto-dismisses after a few seconds; trigger the undo click immediately after `browser wait --text "已归档出 Inbox"`.
