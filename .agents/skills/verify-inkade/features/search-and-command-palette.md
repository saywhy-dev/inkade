# Search and command palette

Search and command palette lets a user press `Mod+k` (or click the topbar search trigger) to run millisecond FTS5 queries across titles and bodies—including 1/2/3+ character Chinese queries and super filters (`#tag`, `space:`, `kind:`)—jump to natural dates, open matching documents, and get identical results via `/mcp`.

## Sub-features

- `search-palette-open` opens the Super Command Palette from the toolbar button or `Mod+k`.
- `search-cjk-fts5` matches 1-character, 2-character, and 3+-character Chinese queries across document title and body.
- `search-super-filters` filters matches with `#tag space:<slug> kind:<kind>` syntax pills.
- `search-date-jump` offers a daily-note jump entry when typing `today`.
- `search-open-result` navigates to the selected document and renders its content.
- `search-mcp-parity` returns the same matching document through `/mcp` `search_documents`.

## How to get to it (user POV)

- Click the topbar button whose full accessible name is `搜索或运行命令… ⌘K` on any workspace page (matches `--role button --name '搜索或运行命令… ⌘K' --exact`).
- Press `Mod+k` anywhere in the workspace (`Meta+k` on macOS, `Control+k` on Linux/Windows).
- Call the MCP tool `search_documents` over `/mcp`.

## Driving it with control-inkade

Preconditions:

- `control-inkade doctor` reports `ok: true` and `zh-CN` locale.
- Set `CTRL=".agents/skills/verify-inkade/scripts/control-inkade"`.
- Seed one searchable article in `spc_research` (or create one through `/docs/new`):
  `$CTRL api POST /api/v1/documents --data '{"spaceId":"spc_research","kind":"article","title":"龙猫增量索引测试","contentMarkdown":"# 龙猫增量索引测试\n\n验证毫秒级中文全文检索。","tags":["research"]}'`

- **Open palette via keyboard.** Go to `/daily` and press `Mod+k`. Run `$CTRL browser goto /daily`, `$CTRL browser press "Mod+k"`, and `$CTRL browser wait --placeholder "搜索文档、大纲节点，或运行快捷命令…"`. The command dialog opens with focus in the search input.
- **Verify 1-char and 2-char CJK FTS5 search.** Fill `"龙"` then `"龙猫"`. Run `$CTRL browser fill --placeholder "搜索文档、大纲节点，或运行快捷命令…" --value "龙"` and `$CTRL browser wait --role option --name "龙猫增量索引测试"`, then fill `"龙猫"` and wait for the same option. The seeded article appears in the result listbox.
- **Verify super filters.** Fill `"#research space:research kind:article 龙猫"`. Run `$CTRL browser fill --placeholder "搜索文档、大纲节点，或运行快捷命令…" --value "#research space:research kind:article 龙猫"` and `$CTRL browser wait --role option --name "龙猫增量索引测试"`. Filter chips (`#research`, `space:Research`, `kind:article`) and the matching option appear.
- **Verify natural date jump and open a match.** Fill `"today"` to verify the daily jump option (`跳转每日大纲：`), then fill `"龙猫增量索引测试"` and click the option. Run `$CTRL browser fill --placeholder "搜索文档、大纲节点，或运行快捷命令…" --value "today"`, `$CTRL browser wait --text "跳转每日大纲："`, `$CTRL browser fill --placeholder "搜索文档、大纲节点，或运行快捷命令…" --value "龙猫增量索引测试"`, `$CTRL browser click --role option --name "龙猫增量索引测试"`, and `$CTRL browser wait --url "/docs/doc_"`. The dialog closes and opens the matching article.
- **Cross-check via MCP.** Run `$CTRL mcp initialize` to obtain `sessionId`, then `$CTRL mcp tools/call --session "<sessionId>" --params '{"name":"search_documents","arguments":{"q":"龙猫"}}'`. Response status is `200` and includes `"龙猫增量索引测试"`.
- **Proof.** Capture ARIA snapshot, screenshot, and zero-error check. Run `$CTRL browser snapshot --path search-and-command-palette/opened.aria.txt`, `$CTRL browser screenshot --path search-and-command-palette/opened.png`, and `$CTRL browser errors`. Artifacts show the opened match with `count: 0` errors.

## Gotchas

- Command palette queries debounce briefly before querying `/api/v1/search`; always use `browser wait --role option` rather than a blind sleep.
- If the seeded document was created in another space, adjust `space:<slug>` in the super-filter query to match that space's slug.
- Pressing `Escape` closes the dialog; reopen with `Mod+k` before testing another query.
