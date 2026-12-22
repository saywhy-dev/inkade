# Third-Party Notices & Open-Source Icon Attributions

Inkade is committed to clean permissive licensing across all workspace code, dependencies, and design assets. This document records attribution for open-source icon sets and UI assets used in the application.

---

## Solar Icons Artwork (CC BY 4.0)

- **Artwork Author**: 480 Design
- **Source**: [Solar Icon Set (GitHub)](https://github.com/480-Design/Solar-Icon-Set) · [Figma Community](https://www.figma.com/community/file/1166831539721848736)
- **License**: Creative Commons Attribution 4.0 International (**CC BY 4.0**) — [https://creativecommons.org/licenses/by/4.0/](https://creativecommons.org/licenses/by/4.0/)
- **Wrapper Packages**: `@solar-icons/react` and `@solar-icons/react-native` (authored by Saoudi Hakim, MIT License)
- **Notice of Modifications**: Vector glyphs are consumed programmatically via `@solar-icons/react` and `@solar-icons/react-native` using Inkade design tokens (`currentColor`, `--solar-stroke-width`, and `--solar-secondary-opacity`) without altering underlying copyright attribution. A small set of typography/domain glyphs absent from the upstream catalog (e.g., heading levels, Sigma math symbol, case toggle, outline tree emblem, webhook tri-node, bare slash/at-sign/return keystrokes) is authored independently in `packages/ui/src/icons/SolarCustomIcons.tsx`.

---

## Kubai Icons (MIT)

- **Author**: kubai087
- **Source**: [kubai-icons](https://github.com/kubai087/kubai-icons) (`kubai-icons`, `kubai-icons-react`)
- **License**: **MIT License**
- **Usage**: Powers animated layered and duotone Space icons (`SpaceIcon`, `SpaceIconPicker`) in `packages/ui/src/primitives/space-icon.tsx`.

---

## Lobe Icons — Static SVG (MIT)

- **Author**: LobeHub
- **Source**: [lobe-icons](https://github.com/lobehub/lobe-icons) (`@lobehub/icons-static-svg`)
- **License**: **MIT License**
- **Usage**: Brand logo components in `packages/ui/src/icons/BrandIcons.tsx` for supported AI coding agents and protocol hosts (Claude Code, Codex, Cursor, Antigravity, GitHub Copilot, OpenCode, Pi, Gemini, and MCP).

---

## Lucide Icons (ISC)

- **Author**: Lucide Contributors
- **Source**: [lucide](https://github.com/lucide-icons/lucide) (`lucide-react` `1.87.0`)
- **License**: **ISC License**
- **Usage**: Optional semantic icon pack (`packages/ui/src/icons`), lazy-loaded as a separate icon pack chunk.

## Phosphor Icons (MIT)

- **Author**: Phosphor Icons Contributors
- **Source**: [Phosphor Icons](https://github.com/phosphor-icons/react) (`@phosphor-icons/react` `2.1.10`)
- **License**: **MIT License**
- **Usage**: Optional semantic icon pack (`packages/ui/src/icons`), lazy-loaded as a separate icon pack chunk.

## Pixelarticons (MIT)

- **Author**: Gerrit Halfmann
- **Source**: [pixelarticons](https://github.com/halfmage/pixelarticons) (`pixelarticons` `2.4.2`)
- **License**: **MIT License**
- **Usage**: Optional pixel-art semantic icon pack (`packages/ui/src/icons`), lazy-loaded as a separate icon pack chunk.

## Excalifont (SIL Open Font License 1.1)

- **Author**: Excalidraw / Ján Filípek (DizajnDesign), based on Virgil by Your Own Font Foundry
- **Source**: [Excalifont](https://github.com/excalidraw/excalidraw) — embedded in `packages/ui/src/vendor/skins/sketch/excalifont.css`
- **License**: **SIL Open Font License, Version 1.1 (OFL-1.1)** — full license text is retained in the vendored CSS header.
- **Usage**: Optional Sketch skin handwriting font, declared via `@font-face` and never sold separately.

## XP.css & 98.css Retro System Font (MIT)

- **Author**: Adam Hammad, Jordan Scales (XP.css / 98.css)
- **Source**: [XP.css](https://github.com/botoxparty/XP.css) · [98.css](https://github.com/jdan/98.css) — vendored in `packages/ui/src/vendor/skins/retro-system-font.css`, `xp/*`, and `windows-98/*`
- **License**: **MIT License** (copyright notice and permission text retained in the vendored CSS header)
- **Usage**: Optional XP and Windows 98 skins plus the embedded "Control UI MS Sans Serif" pixel font.

## Server Object Storage Client: `aws4fetch` (MIT)

- **Author**: Michael Hart
- **Source**: [aws4fetch](https://github.com/mhart/aws4fetch) (`aws4fetch` `1.0.20`, zero runtime dependencies)
- **License**: **MIT License**
- **Usage**: AWS Signature V4 request signing for the optional S3-compatible blob store
  (`apps/server/src/services/blob/s3-object-store.ts`). It signs requests only; it does not bundle
  any AWS SDK, credential chain, or vendor documentation.

## Optional External Service: Litestream (Apache-2.0)

- **Author**: Ben Johnson and contributors
- **Source**: [Litestream](https://github.com/benbjohnson/litestream)
- **License**: **Apache License 2.0**
- **Usage**: **Optional, not bundled and not distributed with Inkade.** Operators may run the
  upstream Litestream container or binary next to `inkade-api` to continuously replicate
  `inkade.db` into S3/R2/MinIO. Inkade only ships configuration templates and a runbook
  (`deploy/litestream.yml.example` and `docs/DEPLOYMENT.md`), plus honouring
  `INKADE_SQLITE_WAL_CLEANUP=false` so the SQLite WAL stays available to the replicator.

## Rust / Tauri Desktop Dependencies (`apps/desktop/src-tauri/Cargo.lock`)

The Tauri v2 desktop shell is built from Rust crates locked in `apps/desktop/src-tauri/Cargo.lock`
and audited by `bun run check:licenses` against `packaging/cargo-licenses.json`:

- **MPL-2.0 (5 explicitly human-approved file-level crates)**: `cssparser 0.38.0`,
  `cssparser-macros 0.7.1`, `dtoa-short 0.3.5`, `selectors 0.41.0`, and `option-ext 0.2.0`
  (transitive Tauri CSS/selector parser and directory-extension dependencies; source files remain
  available under MPL-2.0 and no other crate in `Cargo.lock` uses MPL-2.0).
- **Unicode-3.0**: ICU4X internationalization crates (`icu_collections`, `icu_locale_core`,
  `icu_normalizer`, `icu_normalizer_data`, `icu_properties`, `icu_properties_data`, `icu_provider`,
  plus `litemap`, `potential_utf`, `tinystr`, `writeable`, `yoke`, `yoke-derive`, `zerofrom`,
  `zerofrom-derive`, `zerotrie`, `zerovec`, `zerovec-derive`, and `unicode-ident`'s
  `(MIT OR Apache-2.0) AND Unicode-3.0` expression).
- **OFL-1.1**: Excalifont vendored in `packages/ui/src/vendor/skins/sketch/excalifont.css`
  (see above; not a Rust crate).
- All remaining Rust crates in `Cargo.lock` are permissive MIT / Apache-2.0 / BSD / ISC / Zlib /
  MPL-compatible alternatives (e.g. `r-efi` `MIT OR Apache-2.0 OR LGPL-2.1-or-later`, resolved via
  its permissive branches).
