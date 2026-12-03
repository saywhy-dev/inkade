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
