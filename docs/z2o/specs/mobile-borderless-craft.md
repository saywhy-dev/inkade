# Living Spec · Style 1 Borderless Paper & Air Mobile Craft (`mobile-borderless-craft`)

- **Approved Visual Direction**: **Style 1 · 纯粹无框白纸** (anchored on real shipped **Things 3**, **Apple Notes**, and **Amie iOS** dark mode; approved by user on `2026-12-08`)
- **Gate**: `G5_verify_compound` **PASSED** (`18/18` Android 15 Release APK screens `PASS (0 P0 / 0 P1 / 0 P2)`, Zero-AI-Slop Human Authenticity **`9.4 / 10`**, `1,750/1,750` unit, `103/103` Playwright E2E + WCAG AA, `9/9` static gates; `mobile_ios` honestly `blocked` pending Xcode host)
- **Branch**: `feat/mobile-borderless-craft` (off `main@c15c3e31`)
- **Upstream References**: `docs/z2o/specs/mobile-native-first.md`, `docs/DEVELOPMENT-STANDARDS.md` §5, `ew-impeccable/reference/craft-floor.md`

## 1. Anti-AI-Slop Design Constitution (Hard Bans)

1. **Zero Card Soup / Zero Nested Cards**: Primary canvases (`Daily`, `Inbox`, `Library`, `Threads`, `Reader`, `Search`) are **borderless full-bleed surfaces** (`#FFFFFF` light / `#141517` matte charcoal dark) separated by generous whitespace and `0.5px` (`StyleSheet.hairlineWidth`) inset hairlines — never rectangular boxed cards stacked on gray ground.
2. **Zero Colored Left Accent Stripes (`border-left > 1px`)**: Strictly removed from all thread rows, cards, and callouts (exception: Things-style thin `2px` time-tick inside calendar/schedule inline lines, never card borders).
3. **Zero Glowing Dark Borders / Decorative Glass Blur / Alternating Row Striping**: Dark mode uses quiet matte charcoal tonal separation (`#141517` canvas, `#1C1D20` soft surface strip, `#26282D` hairline dividers) with identical layout topology between light and dark modes (no search bar teleportation, no accidental alternating row bands).
4. **Zero Badge Soup**: List rows use **bare semantic text** (e.g., Things 3 coral-red `今日` text without a pill box; bare blue `审查` text link with `>=48dp` hitSlop) instead of stacked colored pill badges.
5. **Zero Duplicate Chrome & Zero Overlapping Badges**: Reader top bar carries `<` + Search + bare blue `编辑` text (zero duplicate `Aa`/`编辑` in bottom bar); bottom bar shows clean inline `批注 10` count instead of overlapping corner pills; AI Quick View collapses into a single borderless disclosure row (`▸ AI 速览`).
6. **WCAG 2.1 AA Enforced in Light & Dark**:
   - Light secondary text `>= 4.8:1` (`#646B75` on `#FFFFFF`); unchecked checkbox stroke `>= 3.3:1` (`#8E8E93`).
   - Dark interactive accent blue **`#60A5FA` (`> 7.2:1` on `#141517`)** — never dim `#2B72F6` on dark charcoal; dark secondary text `#9DA3AF` (`> 6.5:1`); dark status icons `#9CA3AF`; dark coral today flag `#F87171`.
7. **Things 3 Signature Accent & Tactile Physics**:
   - Default `mono` accent on mobile adopts Style 1's quiet signature: crisp sky-blue (`#2563EB` light / `#60A5FA` dark) strictly reserved for active tab, Magic Plus `+` orb, and bare primary text actions (`编辑`, `审查`, `保存`); user-selected custom accents (`indigo`, `sage`, `terracotta`) continue to be respected cleanly.
   - Tactile spring press scale (`0.97`) on FAB, buttons, chips, and segmented underline transitions with Haptics (`respecting effectiveReducedMotion`).

## 2. Verification Contract (`must_haves`)

1. All 4 native tabs (`Daily`, `Inbox`, `Library`, `Threads`), `Reader`/`Editor`, `Capture`, `Search`, and `Settings` render borderless light `#FFFFFF` and matte dark `#141517` identically structured with `0` nested cards, `0` colored left stripes, and `0` badge-on-icon collisions.
2. Threads list rows separate metadata and `审查` action cleanly without narrow-screen collision (`>= 48dp` touch target), zero alternating row stripes in dark mode, and `> 7:1` dark link readability.
3. Bridge v2 `Aa` Format Matrix IME suppression (`mInputShown: true -> false -> false`), Outline trailing `[••• N]` pill (`0px` sibling drift), and Web ↔ Mobile parity (`sync:web-dist`, 103/103 Playwright E2E + WCAG AA, 1,745+ unit tests, 9/9 `check:static`) stay 100% green.
4. Real Android 15 ARM64 Release APK live QA + independent anti-AI-slop `ux-adversary` visual audit converges to **`PASS (0 P0 / 0 P1 / 0 P2)`** with zero logcat crashes.
