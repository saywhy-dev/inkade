# Daily note and outline editor

Daily note and outline editor lets a user capture structured bullets in today's `/daily` outline, nest and unnest child nodes with keyboard shortcuts, toggle task checkboxes, and keep stable server `nod_*` node IDs across reloads.

## Sub-features

- `daily-open` opens today's `/daily` workspace with a live ProseMirror outliner.
- `daily-node-create` creates a new root node via the `新建节点` button and assigns a server `nod_*` ID.
- `daily-indent-outdent` indents a sibling node under its parent with `Tab` and outdents with `Shift+Tab`.
- `daily-todo-toggle` converts a node into a todo with `Mod+Enter` and persists checked state across reload and REST API.

## How to get to it (user POV)

- Navigate to `/` (redirects to `/daily`) or directly to `/daily`.
- Jump to a specific date via `/daily/YYYY-MM-DD` or type `today` in the `Mod+k` command palette.

## Driving it with control-inkade

Preconditions:

- `control-inkade doctor` reports `ok: true` and `zh-CN` locale.
- Set `CTRL=".agents/skills/verify-inkade/scripts/control-inkade"`.

- **Open Daily outliner.** Navigate to `/daily` and wait for the outliner editor. Run `$CTRL browser goto /daily` and `$CTRL browser wait --selector ".inkade-pm-outliner .ProseMirror"`. Today's Daily Studio and outliner are visible.
- **Create parent node.** Click `新建节点` and type parent text. Run `$CTRL browser click --role button --name "新建节点"`, `$CTRL browser type "中文父节点-Verify"`, and `$CTRL browser wait --selector '.inkade-pm-outliner [data-outline-item][data-node-id^="nod_"]' --timeout 10000`. The new item renders and receives a server-assigned `nod_*` ID.
- **Create and nest child node.** Press `Enter`, type child text, and indent with `Tab`. Run `$CTRL browser press Enter`, `$CTRL browser type "中文子节点-Verify"`, and `$CTRL browser press Tab`. The child item appears nested inside `.inkade-pm-content > [data-outline-item]` under the parent item.
- **Toggle todo state.** Press `Mod+Enter` to convert the focused child node into a task checkbox. Run `$CTRL browser press "Mod+Enter"` and `$CTRL browser wait --selector '.inkade-pm-outliner [data-outline-item][data-checked="false"]'`. The nested child displays an unchecked task checkbox (`data-checked="false"`).
- **Confirm server persistence across reload.** Look up today's daily document via API (`YYYY-MM-DD` in `Asia/Shanghai`), fetch its nodes, and reload `/daily`. Run `$CTRL api GET "/api/v1/documents/daily/$(TZ=Asia/Shanghai date +%F)"`, `$CTRL api GET "/api/v1/documents/<dailyDocId>/nodes"`, `$CTRL browser reload`, and `$CTRL browser wait --text "中文子节点-Verify"`. Both the API `nodes` array (with `parentNodeId` set and `checked: false`) and the reloaded outliner preserve the parent-child tree.
- **Proof.** Capture ARIA snapshot, screenshot, and zero-error check. Run `$CTRL browser snapshot --path daily-and-outline/daily.aria.txt`, `$CTRL browser screenshot --path daily-and-outline/daily.png`, and `$CTRL browser errors`. Both artifacts show the nested outline tree and `count: 0` errors.

## Gotchas

- `Asia/Shanghai` is the server and browser verification timezone; compute `today` with `TZ=Asia/Shanghai date +%F` when querying `/api/v1/documents/daily/<date>` near midnight UTC.
- Outline batch saves flush asynchronously; wait for `data-node-id^="nod_"` (or poll `/api/v1/documents/<dailyDocId>/nodes`) before reloading.
- Clicking a todo checkbox in ProseMirror handles `mousedown`; if `click` is intercepted by ProseMirror selection, verify `data-checked` changed after interaction. In `zh-CN`, the checkbox `aria-label` toggles between `标记待办为已完成` (unchecked) and `取消待办完成状态` (checked).
