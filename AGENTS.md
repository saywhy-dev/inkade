# AGENTS.md

Repository working rules for coding agents collaborating on **Inkade**.

## Mission & Non-Negotiable Constraints

1. **Permissive Licenses Only**: Every new dependency or vendored component must be MIT, Apache-2.0, BSD, or ISC (file-level MPL-2.0 requires explicit human approval). **Never introduce AGPL/GPL/BSL code** into the repository.
2. **Single Source of Truth**: Domain types, validation schemas, and scope authorization rules live in `packages/core`. Do not duplicate entity shapes or permission checks inside `apps/*` or external host integrations.
3. **Server-Enforced Scope Boundary**: Agent permission scoping (`spaceIds`, `tagAllowlist`, `allowedKinds`, `permission`, `denyHardDelete`) must be enforced in server/core business logic (including SQL-level Scope Pushdown in `DocumentRepo` and `SearchConfigRepo.searchFts`) for REST, `/mcp`, `/events`, and `/sync/:docId`. System prompts are guidance only, never a security boundary.
4. **Repository Ports & Layer Purity**: `@inkade/db` exposes `StorageDialect`, `TransactionRunner`, and 23 narrow repository port interfaces (`InkadeRepositories` in `packages/db/src/repositories/ports/index.ts`) backed by single-source Drizzle SQLite migrations (`drizzle/0000_init.sql` [42 tables] + `0001_fts5.sql` [`search_fts` FTS5 virtual table]). `apps/server/src/routes/**` and `apps/server/src/services/**` must never import `drizzle-orm` or `InkadeSqliteDb` directly (enforced by ESLint). List endpoints default to lightweight `DocumentSummary` (omitting `contentMarkdown`, `contentJson`, `contentText`).
5. **Dual-Engine Write Integrity**:
   - `outline` documents mutate through stable `nodeId` operations — never overwrite an entire outline with raw text in a way that drops `AdeThreadBinding` references.
   - `article` and `clip` documents keep clean Markdown as canonical content with revision snapshots on update.
6. **ADE-Agnostic Core & External Host Adapters**: Keep Inkade's domain, API transport, UI modules, and embed protocol completely host-neutral inside `packages/*` and `apps/*`. Host-specific ADE plugins (e.g., standalone Cursor, Claude Code, Codex, OpenCode, or custom host integrations) live in independent repositories or built manifests (`dist/ade-plugins`) consuming Inkade via `/mcp`, Web embed + `inkade.embed.v1`, or `@inkade/ade-kit` + `@inkade/sdk/react` (see `docs/INTEGRATION-GUIDE.md`).
7. **Mandatory Internationalization (`@inkade/i18n`)**: Every user-facing string in `packages/ui`, `packages/editor`, `apps/web`, `apps/clipper`, `apps/desktop`, and `apps/mobile` (JSX text, `placeholder`, `title`, `aria-label`, `label`, `description`, and Toast notifications) MUST use `@inkade/i18n` (`useInkadeTranslation` / `t(...)`), never hardcoded Chinese or English literals. Both `zh-CN` and `en-US` catalogs must stay 100% key-symmetric and verified by `bun run lint` and `bun run check:i18n`.

## Package Dependency Direction

```text
packages/core        (zero internal deps, zero IO)
packages/i18n        (zero internal deps; i18next + react-i18next; zh-CN & en-US catalogs)
packages/clipper-core (extractor + markdown + liquidjs templates; shared by clipper & server)
  ├── packages/db       (core + drizzle)
  ├── packages/sdk      (core + fetch/SSE + zero-DOM react hooks + ./embed + ./offline + ./sync)
  ├── packages/ade-kit  (core + sdk)
  ├── packages/cli      (core + sdk + ade-kit)
  ├── packages/ui       (i18n + Base UI + Tailwind v4 pure primitives; zero @inkade/core or @inkade/sdk)
  └── packages/editor   (core + i18n + ui + tiptap + shiki + mermaid)
        ├── apps/server    (core + clipper-core + db)
        ├── apps/web       (core + desktop + editor + i18n + sdk + ui + ade-kit)
        ├── apps/desktop   (core; Tauri v2 thin shell + bridge)
        ├── apps/clipper   (core + clipper-core + i18n + sdk + ui)
        ├── apps/mobile    (core + i18n + sdk)
        └── external hosts (consume /mcp, Web embed + inkade.embed.v1, or @inkade/ade-kit + @inkade/sdk/react)
```

Never import `apps/*` from `packages/*`.

## Control UI Component Layer (Channel 3)

`@inkade/ui` is the single UI source of truth and mixes three layers:

- `src/control-ui/` — Control UI integration facade: `control-ui.css` / `control-ui-clipper.css`
  (on-demand recipe closure, never `styles/index.css`), `skin.tsx` (`InkadeSkinBoundary`,
  `INKADE_SKIN_IDS`), `labels.ts`, and `adapters/` (Inkade→Control UI prop mapping).
  High-level adapters (`CodeDiff`, `Resizable*`, `Timeline*`) are exported only from the main
  `@inkade/ui` entry, never from `primitives`/`composites`, so clipper stays lean.
- `src/primitives/` — the lightweight single barrel (`@inkade/ui/primitives`) for extensions and
  thin hosts. It must stay free of editor/heavy dependencies.
- `src/composites/` — 11 zero-business pure UI composites (`@inkade/ui/composites`). Forbidden
  imports: `@inkade/core`, `@inkade/sdk`, `@tanstack/react-router`; all user-facing copy must go
  through `@inkade/i18n`.
- `src/vendor/skins/` — vendored pure-CSS skins (`modern-apple`, `linear`); `refined` ships with
  the npm package. `data-skin` is applied only to the app content subtree by
  `<InkadeSkinBoundary>`, never to `<html>`, and the skin object never carries `colorScheme` or
  `motion`.
- `patches/@ctrl-ui+react@0.15.0.patch` (with root `package.json` `patchedDependencies`) strips
  `lucide-react` fallbacks from Control UI; `INKADE_SKIN_ICONS` covers 100% of the consumed keys.

## Commands

```bash
bun install             # Install workspace dependencies
bun run check:licenses  # Enforce 100% permissive dependency licenses
bun run check:i18n      # Verify zh-CN / en-US dictionary symmetry & interpolation vars
bun run check:motion    # Verify UI motion primitive usage
bun run lint            # Enforce ESLint architecture boundaries, i18n, and UI rules
bun run typecheck       # Typecheck all TypeScript packages
bun test                # Run unit and integration tests
bun run build:plugins   # Build multi-ADE plugin bundles (dist/ade-plugins)
bun run db:reset        # Drop and recreate clean Drizzle SQLite baseline schema
```

## Documentation Discipline

- Architecture blueprint: `docs/ARCHITECTURE.md`
- Technology ADRs: `docs/TECH-STACK.md`
- Self-hosting & deployment runbook: `docs/DEPLOYMENT.md`
- Open host integration guide: `docs/INTEGRATION-GUIDE.md`
- Design system & architecture docs: `docs/UX-DESIGN-SYSTEM.md`, `docs/CLIPPER-ARCHITECTURE.md`
- Update `docs/` whenever changing core data models, scope semantics, or ADE adapter contracts.
