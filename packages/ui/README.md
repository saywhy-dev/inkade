# `@inkade/ui`

Pure MIT-licensed UI component and theme layer for Inkade (`apps/web`, `apps/clipper`, and embedded surfaces). Zero dependency on `@inkade/core`, `@inkade/sdk`, or router packages — all user-facing strings go through `@inkade/i18n`.

## Three-Layer Structure

- **Control UI Facade (`src/control-ui/`)**: Channel 3 integration around `@ctrl-ui/react` (`@base-ui/react` + Tailwind CSS v4), on-demand CSS recipe bundles (`control-ui.css` for Web, lean `control-ui-clipper.css` for browser extensions), `<InkadeSkinBoundary>` (`data-skin` scoped to the content subtree, never `<html>`), and **10 switchable pure-CSS skins**: `inkade`, `refined`, `modern-apple`, `linear`, `sketch`, `cuicui`, `mastra`, `rig`, `xp`, and `windows-98`.
- **Primitives (`@inkade/ui/primitives`)**: Lightweight barrel for extensions and thin hosts (buttons, inputs, dialogs, popovers, selects, badges, segmented controls, Solar Icons & brand icons — zero editor or heavy runtime dependencies).
- **Composites (`@inkade/ui/composites`)**: 13 zero-business pure UI composites (including `OptionalSelect`, `BoardLane` / `BoardTrack`, `EditorPopoverSurface`, `MonoPreviewBlock`, and form helpers).

High-level adapters (`CodeDiff`, `Resizable*`, `Timeline*`) are exported only from the root `@inkade/ui` entrypoint so `@inkade/clipper` stays under its extension CSS budget.

> Rich text editors (`ProseMirrorOutlineEditor`, `ArticleReader`, `ArticleEditor`, `RichMarkdownComposer`, `InkadeRichText`, `AdeThreadChip`, Shiki, Mermaid, KaTeX) live in [`packages/editor`](../editor).

See [`docs/UX-DESIGN-SYSTEM.md`](../../docs/UX-DESIGN-SYSTEM.md) and [`docs/INTEGRATION-GUIDE.md`](../../docs/INTEGRATION-GUIDE.md).
