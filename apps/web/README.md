# `@inkade/web`

React 19 + Vite + TanStack Router / Query + Zustand (`inkade:preferences:v1`) + Tailwind v4 + Control UI (`@inkade/ui`, 10 skins + Solar Icons) + Tiptap (`@inkade/editor`) workspace and responsive PWA.

## Core Routes & Capabilities

- **Daily Outliner (`/daily`, `/daily/$date`)**: Node-stable outliner (`fractional-indexing`), inline `AdeThreadChip` session pills, one-click ADE dispatch, Focus rail, contextual related surfacing, and voice-to-skeleton quick capture.
- **Library & Spaces (`/library`, `/spaces/$spaceId`)**: 5 view modes — **List**, **PowerTable** (TanStack Table with typed Space Properties & Saved Views), **Grid**, **Board**, and **Global Highlights Feed** — plus bulk multi-document closed-book Ask AI and on-demand Knowledge Health Audit.
- **Document Studio (`/docs/new`, `/docs/$docId`)**: Flicker-free lazy draft creation (`article` & `outline`), split-pane editing (`SplitPaneHeader`), V9 inline metadata strip, 3-tab right-rail Inspector (`Properties` · `Relations` · `Activity`), inline Track Changes diff review, batch Marginalia review queue, Dual-Origin Interactive Artifacts, dynamic `inkade-view` query blocks, 16:9 Presentation Mode with isolated speaker notes, PDF viewer/annotations, and DOCX/Markdown/HTML export.
- **Tasks (`/tasks`)**: Unifies outline todos (`outline_nodes`) and Markdown `- [ ]` checkboxes (`document_tasks`) across **List**, **Board** (Schedule or Priority Kanban), and **Agenda** (FullCalendar timeline + read-only external ICS subscriptions) with Saved Views and natural-language scheduling.
- **Inbox (`/inbox`), Threads (`/threads`), Ask AI (`/ask`), Knowledge Graph (`/graph`), Trash (`/trash`)**: 8-kind unified capture/digest triage queue, ADE conversation control tower with steering/approval cards, strict closed-book cited Q&A, WebGL Sigma graph (`[[wikilinks]]`, Outline Mirrors, semantic edges), and soft-delete recovery.
- **Connect AI (`/connect`) & Settings (`/settings/$section`)**: Scoped token presets, one-click MCP configs for 9 hosts (`Claude Code`, `Cursor`, `Codex`, `Antigravity`, `GitHub Copilot`, `OpenCode`, `Pi`, `BB / Paseo`, generic HTTP), token-metered Context Packs, bridge diagnostics, and 14 organized Settings sections (including 10 switchable Control UI skins).
- **Public & Thin-Host Surfaces**: Read-only Public Shares (`/share/$token`), Digital Garden sites (`/site/$slug`, `/site/$slug/$docSlug`), Clipper pairing (`/clipper/pair`), chromeless Quick Capture (`/quick-capture?chromeless=1`), and host iframe embed mode (`?embed=1` via `inkade.embed.v1`).
