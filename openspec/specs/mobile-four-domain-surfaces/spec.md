# mobile-four-domain-surfaces Specification

## Purpose

TBD - created by archiving change mobile-v2-3-full-redesign. Update Purpose after archive.

## Requirements

### Requirement: Four-Domain Surface Differentiation Across Mobile Routes
Mobile routes SHALL apply four distinct visual surface domains aligned with Doop canvas `V-xSpE8n34`: Daily uses paper + `trough` focus tray; Tasks & Inbox use open lists with F-style inset hairlines and `28px` section gaps; Library/SpaceHub/Project use `groupedCanvas` + `InsetGroup`; Doc/Settings use pure paper and `InsetGrouped` stacks.

#### Scenario: Tasks header and Agenda screen have zero duplicate actions or dock collisions
- **WHEN** a user opens the Tasks tab in List or Agenda mode
- **THEN** only the contextual floating `+` FAB creates tasks and Agenda `未排` lives in the top segmented switch without colliding with `FloatingCapsuleTabBar`

#### Scenario: Daily separates scheduling from free writing
- **WHEN** a user opens Daily
- **THEN** Today Focus and Yesterday Rollover sit inside a single `InsetGroup surface="trough"` while the Daily outline stream renders borderless on paper below

### Requirement: Document Reader Ergonomics and ScrollEdge Protection
Document Read mode SHALL sink the title into body `H1`, slim the top bar to `< 返回` and `[🔍 | ✎ 编辑 | ⋯]`, render a `1.5px` reading progress track above a `28px ScrollEdgeMask` bottom bar, and expose a Settings toggle to pin the reader toolbar.

#### Scenario: Floating reader dock never bleeds scrolling text underneath
- **WHEN** a user scrolls through a long document in Read mode
- **THEN** the `28px ScrollEdgeMask` cleanly masks prose above the capsule and zero clipped text appears beneath the bottom bar

### Requirement: Seamless Read-to-Edit Continuity and Tactile Format Matrix
Switching Read ↔ Edit SHALL keep the primary CTA in the same top-right capsule slot (`编辑` ↔ accent `完成 ✓`), preserve vertical scroll anchor, and expose the 3-row Bear-style tactile format keycap matrix supporting both Article blocks and Outline indent/outdent/focus.

#### Scenario: Entering and leaving Edit mode preserves reading position
- **WHEN** a user taps `编辑` mid-document and later taps `完成 ✓`
- **THEN** the primary CTA remains anchored top-right and the viewport stays at the same vertical reading anchor

### Requirement: Native Stack Sub-Routes for Settings
`apps/mobile/app/settings.tsx` SHALL migrate its 7 `<Modal>` overlays to native `expo-router` Stack routes under `apps/mobile/app/settings/` (each shell `<= 220` lines) covering Appearance (2×2 Surface grid + Follow System + Accent), Reading Paper/Typography, Sync Health, and Workspaces.

#### Scenario: Navigating into Appearance Settings uses native Stack push
- **WHEN** a user taps Appearance in Settings
- **THEN** the app pushes `/settings/appearance` with a 2×2 Surface grid, Follow System toggle, and Accent presets with zero skin picker
