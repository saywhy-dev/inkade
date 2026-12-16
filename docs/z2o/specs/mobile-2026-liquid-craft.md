# Living Spec · Inkade Mobile 2026 Liquid & Tactile Craft (`mobile-2026-liquid-craft`)

- **Branch**: `feat/mobile-2026-liquid-craft` (off `main@e971a850`)
- **Visual Benchmark**: **Opal × Linear Mobile × Amie × Bear 2** (2025–2026 flagship native craft; explicitly supersedes 2017-era Things 3 full-width bars and detached FAB conventions)
- **Approved Native Materiality Strategy (`Strategy A`)**:
  - **iOS 26+**: Official **`expo-glass-effect@58.0.6`** (`GlassView` / `GlassContainer`, native UIKit `UIGlassEffect`) + `expo-router/native-tabs` / `Stack.Toolbar` capability seam.
  - **iOS < 26**: Official **`expo-blur@58.0.6`** (`BlurView` with native UIKit `systemChromeMaterialLight` / `systemChromeMaterialDark`).
  - **Android 15 (SDK 31+)**: Official **`expo-blur@58.0.6`** (`BlurView` + `<BlurTargetView>` context host using `blurMethod="dimezisBlurViewSdk31Plus"`, native GPU `RenderEffect`) paired with `0.5px` machined specular rims — **zero hand-faked static CSS glass hacks**.
- **License Check**: `expo-glass-effect@58.0.6` (MIT), `expo-blur@58.0.6` (MIT) — 100% permissive (`bun run check:licenses` green).
- **Upstream Contracts**: `docs/z2o/specs/mobile-native-first.md`, `docs/z2o/specs/mobile-borderless-craft.md`, `docs/DEVELOPMENT-STANDARDS.md` §5 (Web ↔ Mobile Co-Verification).

---

## 1. Purpose, Primitives & Locked User Calibration Rules

This upgrade evolves Inkade Mobile from clean borderless minimalism (`9.4/10`) to a **2026 flagship native workspace** across navigation chrome, dark-mode materiality, tactile controls, editor input decks, and metadata density — while honoring **four explicit user design rulings** locked during prototype review (`2026-12-08`):

1. **Zero Left Colored Stripes Anywhere (Callouts & Approval Banners)**:
   - Strictly NO `border-left` / `::before` vertical colored stripes on Callouts, approval prompts, or typography specimen cards (both native RN and mobile WebView CSS).
   - Callouts and approval notices use a quiet translucent surface tint (`5–8%`), `StyleSheet.hairlineWidth` (`0.5px`) subtle perimeter border, and a crisp leading icon + header title.
2. **Genuine Native Glass & GPU Blur Libraries (Zero Fake Flat Glass)**:
   - Centralize floating surfaces through `<NativeGlassCanvasHost>` (`BlurTargetView` ref provider on Android) and `<NativeGlassSurface>` (`expo-glass-effect` `GlassView` when `isLiquidGlassAvailable()`, else `expo-blur` `BlurView` with `blurMethod="dimezisBlurViewSdk31Plus"` + `blurTarget` on Android 15, degrading safely to translucent native tint in Node/Bun unit tests and modal overlays without a target ref).
   - Apply consistently to the **Split Floating Capsule Dock**, **Floating Dual-Action Header Capsules**, **Floating Reader Chrome**, **Floating Bottom Thumb Search Bar**, and **Capture Dual-Rail Floating Toolbar**.
3. **Restrained Circular Swipe Actions (Zero Chunky Blue Bricks)**:
   - Replace large high-saturation rectangular swipe blocks in `MobileRow` with compact **`42×42dp` circular soft-tinted icon buttons** floating directly on the pure canvas cavity (no gray tray seam, no oversized text bricks; icon-only with full `accessibilityLabel` and `48dp` hitSlop, low-saturation semantic surface + crisp icon ink).
4. **Knowledge-Tool List Icons (Zero Chat-Avatar Circles in Inbox/Library)**:
   - Inbox and Library rows represent personal documents, clips, outlines, and sync records — NOT chat messages from teammates.
   - Strip 38dp circular avatar shells and stacked bottom-right dot overlays from document/clip/outline rows; align clean, borderless `17px` linear semantic icons (`LinkRoundIcon`, `DocumentTextIcon`, `ListIcon`) directly to title line 1 (optically aligned with `alignItems: "flex-start"`).
   - Reserve a compact subtle Agent emblem strictly for **AI Agent approval/thread rows** so personal notes vs. agent actions are immediately distinguishable at a glance.

---

## 2. Behavior & Edge Cases (12 Upgraded Components)

| # | Component / Surface | 2026 Native Craft Specification |
| :- | :--- | :--- |
| 01 | **Split Floating Capsule Dock** (`_layout.tsx`, `FloatingCapsuleTabBar.tsx`) | Left floating `<NativeGlassSurface>` capsule (`height: 58dp`, `borderRadius: 29`, `bottom: Math.max(insets.bottom, 10) + 8`) holding 4 tabs (`22px` linear/bold icons, `11px` `600/500` weight hierarchy, concentric inner active pill highlight, tap spring `0.88 -> 1.0`, cleanly offset badge never overlapping icon silhouette). Right (`gap: 10dp`): standalone `54×54dp` circular `<NativeGlassSurface>` Capture (`+`) button (`onPress` Capture, `onLongPress` Voice). Soft SVG bottom edge fade underneath. Auto-hides on keyboard open or read-only `library?view=highlights`. |
| 02 | **Floating Header Capsules & Silent Healthy Sync** (`MobileHeader.tsx`, `DocumentReaderChrome.tsx`) | Suppress `syncStatus === "synced"` by default so healthy root headers share identical clean height (`syncing`/`offline`/`conflicts` surface immediately). Root right actions sit inside a compact merged `<NativeGlassSurface>` capsule (`height: 38dp`, hairline center divider, unified `statusIconForeground` `21px` icons). Reader uses zero solid header bar wall — floating circular `<` back capsule + right merged action capsule. |
| 03 | **4-Step Deep Charcoal Dark Mode & Specular Rim** (`tokens.ts`, `apps/web/src/index.css`) | Dark surface ladder: `#0B0C0E` canvas → `#14161B` subtleSurface → `#1D2026` elevatedControl → native glass/blur + `surfaceRim: rgba(255,255,255,0.10)` `0.5px` rim. Light canvas stays crisp `#FFFFFF` / `#F5F6F8` with `rgba(15,23,42,0.08)` hairline rim. WCAG AA tertiary ink (`#666F7E` light / `#8A93A3` dark) and clear unchecked checkbox borders (`#9BA3B1` light / `#6E7787` dark). Mobile WebView CSS (`html[data-mobile-editor="true"].dark`) matches `#0B0C0E` / `#14161B` with 0 ΔE parity. |
| 04 | **Bear 2 4×6 Tactile Keycap BIU Matrix** (`MobileEditorFormatMatrix.tsx`) | Recessed deck (`#ECEEF2` light / `#111215` dark), cool-gray outer navigation/indent keys (`#DFE2E8` / `#1A1D24`) & crisp inner format keycaps (`#FFFFFF` / `#242730`) with `1.5px` bottom physical bezel + `translateY: 1` press depression. Pure-circle highlight swatches showing an offset outer ring ONLY on the active highlight color, linked to an active tint on the Highlighter keycap. Bridge v2 IME suppression (`set_ime_suppressed`) preserved untouched. |
| 05 | **Linear Dual-Rail Capture Composer** (`capture.tsx`, `CaptureAccessoryToolbar.tsx`) | Top bar compressed to 3 floating `<NativeGlassSurface>` widgets: circular `×`, centered Destination capsule (`今日 / 收件箱 / 剪藏 ▾`), circular `↑` save button (disabled soft tint → active `actionTint`). Borderless title + body canvas. Sticky dual-rail keyboard bar: scrollable property pills rail (Space, Tags, Triggers) above a floating frosted formatting pill rail. |
| 06 | **Inbox & Library Clean Lists + Circular Swipe** (`MobileRow.tsx`, `InboxTriageRow.tsx`, `inbox.tsx`, `library.tsx`) | Linear/Opal soft-pill filter row (`MobileSegmentedControl` `"chips"` variant). Symmetrical `18dp` inset dividers matching reading progress bars. Borderless `17px` doc-type icons aligned to line 1 (zero avatar circles/stacked dots); `6.5dp` unread dot centered to line-1 cap height. Swipe reveals compact `42×42dp` circular soft-tinted icon buttons on pure canvas cavity (zero gray tray seam, zero chunky blue brick). Library space chips tightened to `33dp` with `28dp` SVG right-edge fade. |
| 07 | **26dp Bottom Sheet with Drag-Coupled Backdrop** (`MobileBottomSheet.tsx`, `MobileUndoToast.tsx`) | `26dp` top corners, `30×30dp` circular soft-gray close `×` well locked to line 1 (`alignItems: "flex-start"`), `0.5px` translucent dark top rim, refined grabber, and `backdropOpacity` dynamically linked to downward drag `translateY`! `MobileUndoToast` upgraded to exact concentric `14dp - 5dp = 9dp` radii. |
| 08 | **Amie 7-Day Ribbon, Activity Dots & `← Today` Pill** (`daily.tsx`, `DailyActivityHeatmap.tsx`) | Compact `34×34dp` today rounded-square coral/accent anchor vs neutral soft pill for selected non-today dates; `4dp` presence dots derived from loaded `workspaceDocs` (zero extra API fetches); floating dark `← 回到今天` pill at bottom-left when viewing non-today dates; `actionTint` harmonized heatmap today ring. |
| 09 | **Shared `<MobileTaskCheckbox>`, Radial Progress Ring & Unruled Stream** (`MobileTaskCheckbox.tsx`, `DailyFocusTasksCard.tsx`, `DailyOutlineStream.tsx`, `TaskListRowItem.tsx`) | Single shared `20×20dp` (`borderRadius: 6`) checkbox with `0.84 -> 1.0` spring overshoot + checkmark reveal animation inside a `48dp` hit target. Mini SVG radial progress ring beside Focus Tasks count. Overdue dates show quiet `6dp` coral dot beside date text. Unruled notebook outline stream (zero horizontal rules between peer bullets, `24dp` above / `4dp` below section headers). Recessed concentric quick-append capsule (`r=22, pad=4` → inner `34×34 r=17` spring-pop send arrow). |
| 10 | **Bear 2 3-in-1 Info Sheet & Linear Property Pills** (`DocumentRelationsSheet.tsx`) | Concentric 3-segment pill (`统计 / 目录 / 反链`), 2-column KPI Bento cards (`26px` bold tabular numeral + `14px` muted unit + subtle corner icon), compact task progress ring strip, and wrapping property micro-pills. |
| 11 | **Floating Bottom Thumb Find Bar** (`DocumentInNoteFindBar.tsx`) | Floating `<NativeGlassSurface>` pill (`borderRadius: 22`, horizontal screen margin `14dp`, soft elevation) docked in thumb zone above keyboard/gesture bar with tabular `2/3` counter and crisp `44–48dp` touch targets. |
| 12 | **Editorial Diff, Stripe-Free Approval & Opal Telemetry Card** (`ThreadDiffPreview.tsx`, `ThreadDetailSheet.tsx`, `ThreadBindingCard.tsx`, `settings.tsx`, `HoldConfirmButton.tsx`) | Diff uses regular `400`-weight foreground monospace over subtle tinted rows with `2.5px` colored gutter, split green `+N` / red `-M`, and crisp AA context ink. Approval callout has **zero left stripe** (soft warning tint + `0.5px` border + shield-check icon) and `50dp` (`borderRadius: 16`) pill footer CTAs. Settings packs 5 sync telemetry rows into one `18dp` rounded card (`44dp` rows, live green dot, `28dp` soft icon wells), clean borderless font specimen (zero left stripe), concentric pill controls, and `16dp` Opal charge pill. |

---

## 3. Bounded Vertical Slice Delivery Plan (4 Waves, Exclusive Write Scopes)

### Wave 1 · Foundation, Native Glass Primitives & WebView Parity (`S1-Foundation`)
- **Exclusive Write Scope**:
  - `apps/mobile/src/theme/tokens.ts`, `apps/mobile/src/theme/tokens.test.ts`
  - `apps/mobile/src/components/native/glass-surface-adapter.ts` (new)
  - `apps/mobile/src/components/native/NativeGlassSurface.tsx` (new)
  - `apps/mobile/src/components/native/MobileTaskCheckbox.tsx` (new)
  - `apps/mobile/src/components/native/MobileBottomSheet.tsx`
  - `apps/mobile/src/components/native/MobileSegmentedControl.tsx`
  - `apps/mobile/src/components/native/MobileRow.tsx`
  - `apps/mobile/src/components/native/MobileHeader.tsx`
  - `apps/mobile/src/components/native/MobileUndoToast.tsx`
  - `apps/mobile/src/components/native/MobileChip.tsx`
  - `apps/mobile/src/components/native/native-primitive-helpers.ts`
  - `apps/mobile/src/components/native/native-primitives-polish.test.ts`
  - `apps/mobile/src/components/native/index.ts`
  - `apps/web/src/index.css` (mobile-editor 0-ΔE dark canvas `#0B0C0E`, `#14161B` code/Mermaid + `0.5px` rim, stripe-free mobile blockquote/callout, `6px` checkboxes)
- **Exit Gate**: Targeted `bun test apps/mobile/src/theme apps/mobile/src/components/native` + `bun run --filter @inkade/mobile typecheck` + `bun run lint:changed`.

### Wave 2 · Navigation Dock & Core Tab Surfaces (2 Parallel Slices, Disjoint Scopes)
- **Slice 2A (`S2A-Dock-Daily-Tasks`)**:
  - `apps/mobile/src/shell/FloatingCapsuleTabBar.tsx` (new), `apps/mobile/src/shell/tab-fab-visibility.ts`
  - `apps/mobile/app/(tabs)/_layout.tsx`
  - `apps/mobile/app/(tabs)/daily.tsx`
  - `apps/mobile/src/features/daily/*`
  - `apps/mobile/src/features/tasks/TaskListRowItem.tsx`
- **Slice 2B (`S2B-Inbox-Library-Threads-Settings`)**:
  - `apps/mobile/app/(tabs)/inbox.tsx`, `apps/mobile/src/features/inbox/InboxTriageRow.tsx`, `apps/mobile/src/features/inbox/inbox-polish.test.ts`
  - `apps/mobile/app/(tabs)/library.tsx`
  - `apps/mobile/app/(tabs)/threads.tsx`, `apps/mobile/src/features/threads/*`
  - `apps/mobile/app/settings.tsx`, `apps/mobile/src/components/HoldConfirmButton.tsx`
- **Exit Gate**: Full `bun test apps/mobile/` + `bun run --filter @inkade/mobile typecheck` + `bun run lint:changed`.

### Wave 3 · Reader Chrome, Bear 2 BIU Matrix, Thumb Find, Info Sheet & Linear Capture (`S3-Editor-Capture`)
- **Exclusive Write Scope**:
  - `apps/mobile/app/doc/[id].tsx`
  - `apps/mobile/src/editor/DocumentReaderChrome.tsx`
  - `apps/mobile/src/editor/MobileEditorFormatMatrix.tsx`
  - `apps/mobile/src/editor/DocumentInNoteFindBar.tsx`
  - `apps/mobile/src/editor/DocumentRelationsSheet.tsx`
  - `apps/mobile/app/capture.tsx`
  - `apps/mobile/src/features/capture/CaptureAccessoryToolbar.tsx`
- **Exit Gate**: Web build + `bun run --cwd apps/mobile sync:web-dist` + `bun run check:static` + `bun run typecheck` + `bun run lint` + `bun run test`.

### Wave 4 · Gate 5 Real-Device Android 15 Release APK Self-Loop & Compounding
- Build `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` (verifying `expo-glass-effect` + `expo-blur` autolinking & ProGuard/R8 release packaging).
- Launch ONLY isolated `emulator-5556` (`AVD g1scan -read-only -port 5556 -gpu host`; physical phone `833d282b` untouched).
- Capture 18+ real Android 15 screens covering Light + Dark + Warm Paper + Floating Split Dock over scrolling lists + Swipe circular icon reveal + Bear 2 BIU physical keycap deck + Bridge v2 IME suppression (`mInputShown`) + Bottom Thumb Find + 3-in-1 Info Sheet + Linear Dual-Rail Capture + Threads Approval Sheet (zero left stripe!) + Settings Telemetry Card & Hold-Charge Pill.
- Independent `ux-adversary` Design Director audit across all Android 15 PNGs; run self-loop fix rounds until **`100% PASS (0 P0 / 0 P1 / 0 P2)`** with **0 app crashes**.
- Full repository verification (`check:static` 9/9, `typecheck` 3/3, `lint`, `test`, `test:e2e`, `check-web-bundle-budget`), update `docs/z2o/VERIFICATION.md` & `docs/z2o/z2o-state.yaml`, and compound lessons into BB Evolve.

---

## 4. Verification Contract (`must_haves`)

- **Truths**:
  1. Floating Dock & Header Capsules use real official native libraries (`expo-glass-effect@58.0.6` on iOS 26+, `expo-blur@58.0.6` `BlurView` + `BlurTargetView` `dimezisBlurViewSdk31Plus` on Android 15) with zero fake static CSS glass workarounds.
  2. Zero left colored stripes exist on Callouts, approval alerts, or typography specimen cards across Native RN and WebView CSS.
  3. Swipe triage reveals compact `42dp` circular soft-tinted icon buttons on pure canvas cavity (zero chunky blue rectangular bricks, zero gray tray seam).
  4. Inbox & Library list rows show clean borderless `17px` linear document icons aligned to line 1 (zero 38dp chat-avatar circles or stacked corner dots), while Agent approval items retain an unmistakable compact Agent indicator.
  5. All 18+ live Android 15 ARM64 Release APK screens pass independent `ux-adversary` review (`0 P0 / 0 P1 / 0 P2`, `0` crashes), and all Web ↔ Mobile CI gates (`check:static`, `typecheck`, `lint`, `test`, `test:e2e`) exit `0` fresh.
- **Artifacts**:
  - `apps/mobile/src/components/native/{glass-surface-adapter.ts,NativeGlassSurface.tsx,MobileTaskCheckbox.tsx}`
  - `apps/mobile/src/shell/FloatingCapsuleTabBar.tsx`
  - `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`
  - `docs/z2o/VERIFICATION.md` + `docs/z2o/z2o-state.yaml`
- **Wiring**:
  - `<NativeGlassCanvasHost>` wraps root tab scenes (`app/(tabs)/_layout.tsx`) and Document Reader (`app/doc/[id].tsx`) so every `<NativeGlassSurface>` child receives a live Android `BlurTargetView` ref automatically via React Context.
  - `apps/web/src/index.css` changes are compiled via `bun run --cwd apps/web build` and copied into APK assets via `bun run --cwd apps/mobile sync:web-dist` before `assembleRelease`.

## 5. Decision Log

- `2026-12-08`: User rejected Things 3 as dated (`2017`-era) and selected **Opal × Linear Mobile × Amie × Bear 2** (`2025–2026`) direction after inspecting 24 real screenshots and a `9.3/10` interactive HTML prototype.
- `2026-12-08`: User locked 4 exact micro-craft overrides (no Callout left colored stripe; native `expo-glass-effect` + `expo-blur` Strategy A instead of fake CSS; compact circular swipe icon instead of chunky blue brick; borderless linear doc icons instead of chat-avatar circles in Inbox) and authorized direct `/zero-to-one` native implementation + Android 15 self-loop acceptance.
- `2026-12-08` (**GATE 5 PASSED**): Completed 3-wave native implementation (`262cd605`) + 3-round Android 15 Release APK self-loop (`22f0a9b0`, `31e20a1d`): dual independent `ux-adversary` sign-off converged from `6.8/7.4` → `8.6/9.3` → **`9.6/10` (Batch A) & `9.8/10` (Batch B)** (`24/24 PASS`, `0 P0 / 0 P1 / 0 P2`, `0` app-PID errors); full synchronized CI green (`check:static` 9/9, `typecheck` 3/3, `lint` 0/0, `test` `1,766/1,766`, `test:e2e` `103/103`, `check-web-bundle-budget` PASS). `mobile_ios` stays honestly `blocked` pending signed Xcode host. See `docs/z2o/VERIFICATION.md` §10.
