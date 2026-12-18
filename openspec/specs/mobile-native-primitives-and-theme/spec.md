# mobile-native-primitives-and-theme Specification

## Purpose

TBD - created by archiving change mobile-v2-3-full-redesign. Update Purpose after archive.

## Requirements

### Requirement: Single Inkade Native Theme System (Retire 10 Mobile Skins)
`apps/mobile/src/theme/` SHALL retire all 10 Web Control UI skins (`uiSkinId`, `SkinPickerSheet`, `skin-swatch-catalog`, `resolveSkinRadii`) and render one locked Inkade Native visual grammar with fixed radii (`10/14/16/24/999`), spacing (`screenX=18`, `sectionGap=28`), and four-domain surfaces (`canvas`, `groupedCanvas`, `trough`, `elevated`, `glass`).

#### Scenario: User configures mobile appearance via 3 orthogonal controls
- **WHEN** a user opens Mobile Settings -> Appearance or Reading Typography
- **THEN** only Surface (4 shades + Follow System), Accent presets, and Reading Paper/Typography appear, with no 10-skin selector anywhere in `apps/mobile`

#### Scenario: Preference sync and editor-host ignore Web uiSkinId
- **WHEN** remote preferences contain a Web `uiSkinId`
- **THEN** `preferences-sync-adapter.ts` ignores `uiSkinId` without overwriting it and `packages/editor-host` uses canonical `inkade` base styling plus synced mobile surface/accent/paper/typography

### Requirement: Consolidated 22-Primitive Native UI Library
`apps/mobile/src/components/native/index.ts` SHALL be the single canonical mobile UI primitive export (capped at 22 primitives, adding `MobileScreen`, `InsetGroup`, `MobileCard`, `MobileInput`, `MobileSwitch`, `MobileBanner`, `ScrollEdgeMask`, `MobileProgressBar`, `MobileSkeleton`) with unified press scale, haptics, and touch targets.

#### Scenario: MobileRow composes inside containers without negative margins
- **WHEN** `MobileRow` (defaulting to `inset="none"`) renders inside `InsetGroup`, `MobileCard`, or `MobileBottomSheet`
- **THEN** the container owns padding and radius with zero negative `marginHorizontal` overrides anywhere in `apps/mobile`

#### Scenario: Single top banner arbitration (Budget = 1)
- **WHEN** multiple alert states occur simultaneously (offline, sync conflict, waiting ADE thread)
- **THEN** `MobileBanner` renders at most one highest-priority banner while healthy sync shows only a quiet green dot

### Requirement: ESLint Mobile Primitive Architecture Guards
`scripts/eslint-plugins/architecture/rules-ui-primitives.ts` and `eslint.config.mjs` SHALL enforce CI rules in `apps/mobile/src/features/**` and `apps/mobile/app/**` (excluding tests) banning direct `TextInput`/`Switch`/`Alert` imports from `react-native`, negative `marginHorizontal` around `MobileRow`, and hardcoded hex colors outside `apps/mobile/src/theme/**`.

#### Scenario: Feature file imports raw TextInput, Switch, or Alert
- **WHEN** a feature file imports `TextInput`, `Switch`, or `Alert` from `react-native`
- **THEN** `bun run lint` fails with an `inkade-arch` error pointing to `@/components/native`
