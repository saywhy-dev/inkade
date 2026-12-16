# Proposal — Pkg C · Mobile Secondary Flows Polish

## Why

With Pkg A (visual foundation, top navigation, Settings Hub) and Pkg B (document reader & editor ergonomics) landed, the remaining secondary mobile surfaces still have rough edges identified in our Inspicado benchmark (Notion, Bear, Craft, Superlist) and codebase audit:

1. **Barren Search Empty State**: Opening `/search` with an empty query renders a blank placeholder screen instead of showing recent searches and recency-grouped recent documents for immediate re-entry.
2. **Duplicated Capture Target Selector & Heavy 2-Layer Dock**: `/capture` displays a top dropdown pill (`⌄`) that silently cycles targets on tap AND duplicates all 3 target chips in a tall 2-layer ~100dp bottom dock, wasting vertical writing space.
3. **Read-Only Due Date in Task Quick Sheet**: `MobileTaskQuickSheet` lets users reschedule `scheduledDate` in 1 tap, but displays `dueDate` as static read-only text.
4. **High-Friction Connect Setup**: First-time setup and server switching require typing long LAN/Tailscale URLs manually without clipboard URL detection or actionable failure guidance.
5. **Dead-End Secondary Empty States**: Threads, Inbox, and Tasks zero-data states show bare titles without descriptive guidance or a single clear next-step CTA.

## What Changes

- **Search Recents & Persisted Recent Searches (`apps/mobile/app/search.tsx`, `src/features/search/**`, `src/storage/{keys,session-purge}.ts`)**:
  - Persist up to 8 clearable recent searches in `MOBILE_KV_KEYS.recentSearches` (wiped in `purgeMobileUserKvData()`).
  - Render Recent Searches chips and Today / This Week / Earlier grouped recent documents when `trimmedQuery.length === 0`, honoring kind filters and offline data cleanly.
- **Quick Capture Target Deduplication & Single-Layer Dock (`apps/mobile/app/capture.tsx`, `src/features/capture/**`)**:
  - Replace the silently-cycling top chevron pill with an explicit 3-option header target control (`daily | inbox | clip`).
  - Remove the duplicated bottom target chip row and collapse the 2-layer dock into a slim single-layer glass accessory toolbar (`capture-single-layer-dock`).
- **Tasks Quick Sheet Due Date Actions (`apps/mobile/src/features/tasks/{MobileTaskQuickSheet,NativeTasksListParts,useMobileTaskActions}.ts(x)`)**:
  - Add 1-tap Due Date chips (`Today | Tomorrow | Next Week | Clear`) backed by `updateTaskDueDate` with 5s Undo toast, keeping `scheduledDate` and `dueDate` strictly orthogonal.
- **Connect Clipboard URL Detection & Recovery Guidance (`apps/mobile/app/connect.tsx`, `src/api/useConnectForm.ts`, `src/features/connect/ConnectFormFields.tsx`)**:
  - Safely detect valid `http(s)://` server URLs on the clipboard and offer a 1-tap apply banner (`connect-clipboard-url-banner`) without overwriting existing input or disturbing `EditText` ordering.
  - Add concise actionable recovery hints beneath connection errors.
- **Secondary Empty States & Symmetric i18n (`apps/mobile/app/threads.tsx`, `app/(tabs)/inbox.tsx`, `src/features/inbox/InboxTriageList.tsx`, `src/features/tasks/{NativeTasksList,NativeTasksListParts}.tsx`, `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts`)**:
  - Upgrade Threads, Inbox, and Tasks empty states with contextual descriptions and single primary CTAs.
  - Maintain 100% `zh-CN`/`en-US` key symmetry and full static/lint/typecheck/test/smoke-contract gates.

## Impact

- Affected packages/apps: `apps/mobile`, `packages/i18n`.
- Zero DB migrations, zero Sync V3 changes, zero `packages/editor-host` changes, zero `apps/server` or `apps/web` changes, zero new third-party dependencies.