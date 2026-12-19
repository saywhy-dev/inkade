# pill-skin-token-system Specification

## Purpose

Unify the 18/20/24px Micro-Pill scale, same-layer `@layer components` skin `--pill-radius` tokens, 1px optical semantic border tokens, and Web/Clipper pill primitive parity across all 10 skins.

## Requirements

### Requirement: Three-Tier Micro-Pill Height and Font Scale
`packages/ui/src/theme/tokens.css` SHALL declare `--inkade-pill-h-compact` (18px), `--inkade-pill-h` (20px), `--inkade-pill-h-chip` (24px), `--inkade-pill-text` (11px), and `--inkade-pill-text-chip` (12px). Metadata pill primitives and rows SHALL snap to one of these three tiers without fractional `py-0.5` heights, while TopHeaderBar action pills (`SyncStatusPill`, `ActiveAgentActivityBadge`) align to the 28px (`h-7`) button tier.

#### Scenario: Co-located metadata pills share identical computed heights in Playwright
- **WHEN** a user views a Library Board card, Docs Hero Meta Strip, Task meta row, Command Palette search header, or SyncStatusPill popover
- **THEN** adjacent metadata pills (`Badge`, `TagPill`, `TagList`, `PropertyOptionPill`, `FilterChip`, `AdePlatformBadge`, `AdeThreadChip`) in the same density tier render with identical computed border-box heights (`18px`, `20px`, or `24px`) verified via Playwright `getBoundingClientRect()`, alongside static token contract tests.

### Requirement: Same-Layer L2 Pill Radius Token Preserving Existing Slots
`control-ui-base.css` SHALL declare `--pill-radius: var(--radius-control)` inside `@layer components` `:where(:root, [data-skin])` (never unlayered), overridden inside `@layer components` by all 7 custom/square skins (`cuicui`, `linear`, `mastra`, `sketch`, `xp`, `windows-98`, `rig`). Custom pill primitives SHALL preserve existing `data-slot` attributes, bind `rounded-[var(--nest-radius,var(--pill-radius))]`, and delete dead class `inkade-tinted-tag`.

#### Scenario: Switching skins updates computed --pill-radius and honors embedded --nest-radius
- **WHEN** the active skin switches across `inkade`, `cuicui`, `linear`, `mastra`, `sketch`, `xp`, `windows-98`, and `rig`
- **THEN** computed `--pill-radius` evaluates to each skin's target radius (10/9999/9999/7/4/2/0/0px), `FilterChip shape="rounded"` uses `rounded-[var(--radius-control)]`, `[data-inkade-surface="embedded"]` descendants apply `--nest-radius`, and all existing `data-slot` and `skin.test.tsx` selectors remain green.

### Requirement: Consistent Non-Transparent 1px Badge Optical Rim
`packages/ui/src/control-ui/control-ui-base.css` SHALL bind `--cui-badge-border-color: var(--_badge-color-border)` on `:where([data-control-family="badge"][data-slot="root"][data-variant="default"])` without overriding `--cui-badge-background`, activating all 8 `--badge-*-border` tokens plus primary `--primary` across light and dark modes.

#### Scenario: Filled and outline badges share consistent rim contrast in dark mode
- **WHEN** a filled semantic `Badge` sits beside an `outline` `Badge` inside `SyncStatusPill` or `LibraryGridCard` in dark mode
- **THEN** both render a visible 1px rim matching their semantic color token with consistent edge contrast.

#### Scenario: Priority badges never pair chromatic fill with neutral outline border
- **WHEN** `LibraryBoardColumn` or any task surface renders a priority pill from `task-presenters.ts`
- **THEN** background fill, text, and 1px border derive from the same semantic hue.

### Requirement: Global Badge Height Rules and Skin-Isolated Button/Input Cascade
`control-ui-base.css` (`@layer components`) SHALL define 3 global `:where(...)` `Badge` height/font rules (`sm`/`default`/`lg`), with `xp`/`windows-98` overriding `sm` `--cui-badge-height: 1rem`. Inkade `Button`/`Input` ramps SHALL be scoped to `[data-skin="inkade"]` and `:not([data-skin] *)`; `inkade-input.tsx` SHALL split `padding` (`px-*` only) for `CuInput`/`InputGroup` and keep `box`/`text` only on `nativeInput` (`Autocomplete`).

#### Scenario: Multi-skin Badge, Button, Input, and Autocomplete heights stay intact
- **WHEN** `inkade`, `linear`, `mastra`, `modern-apple`, `xp`, and `windows-98` render `Badge`, `Button`, `Input`, and `Autocomplete`
- **THEN** `Badge` computes to 18/20/24px on `inkade` and 16/20/24px on `xp`/`windows-98`, `Input` honors non-default skin `--cui-field-height`, `windows-98` 16px close buttons and `Autocomplete` heights remain intact, and `e2e/control-ui-acceptance.spec.ts:851-852` passes.

### Requirement: Semantic Status Boundary Tokens
`packages/ui/src/theme/tokens-base.css` and `packages/ui/src/control-ui/control-ui.css` SHALL declare light and dark `--{info,success,warning,destructive}-{border,subtle}` tokens and migrate all 25 `packages/ui` and `apps/web` production files off ad-hoc `border-{semantic}/NN` opacities.

#### Scenario: Semantic callouts and status strips consume shared boundary tokens
- **WHEN** `InlineCallout`, `SettingRow`, `SyncStatusPill`, `GlobalStatusBannerHost`, and warning/error panels render in light or dark mode
- **THEN** they reference `--{info,success,warning,destructive}-{border,subtle}` with zero ad-hoc opacity drift.

### Requirement: Clipper Badge and Control Density Parity
`apps/clipper/src/ui/styles.css` SHALL delete parallel `.ink-badge.*` and `.ink-status.*` rules, migrate all 16 call sites to `@inkade/ui` primitives, replace fixed `block-size` overrides with `--cui-button-height` / `--cui-field-height`, and align highlight palettes across Clipper and PDF viewers.

#### Scenario: Clipper views and extension E2E pass without legacy ink-* styles
- **WHEN** Clipper popup, sidepanel, options views, `e2e/clipper-extension.spec.ts`, and Clipper bundle `verify` run
- **THEN** zero `.ink-badge`/`.ink-status` overrides remain, skin densities apply cleanly, and all Clipper tests pass.
