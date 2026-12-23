import { describe, expect, test } from "bun:test";
import { HOST_BADGE_TONES } from "../packages/core/src/hosts-pure.ts";
import {
  ACCENT_PRESETS,
  DOCUMENT_KINDS,
  ICON_PACK_PREFERENCES,
  MOTION_PROFILES,
  READER_FONT_FAMILIES,
  READER_MEASURES,
  READER_PAPER_MODES,
  SHELL_STYLES,
  SURFACE_THEMES,
  THEME_PREFERENCES,
  TYPESET_PRESETS,
  UI_SKIN_IDS,
  type ReaderMeasurePref,
} from "../packages/core/src/pure.ts";
import {
  UI_ACCENT_PRESETS,
  UI_MOTION_PROFILES,
  UI_READER_FONTS,
  UI_READER_MEASURES,
  UI_READER_PAPERS,
  UI_SHELL_STYLES,
  UI_SURFACE_THEMES,
  UI_THEME_PREFERENCES,
  UI_TYPESET_PRESETS,
  type UiReaderMeasure,
} from "../packages/ui/src/appearance/appearance-types.ts";
import { INKADE_SKIN_IDS } from "../packages/ui/src/control-ui/skin-ids.ts";
import { INKADE_ICON_PACK_PREFERENCES } from "../packages/ui/src/icons/icon-packs-meta.ts";
import {
  UI_DOCUMENT_KINDS,
  UI_HOST_BADGE_TONES,
} from "../packages/ui/src/primitives/domain-badge-constants.ts";

/** Checks set equality (same distinct members, order-independent). */
function assertSetParity(
  label: string,
  uiValues: readonly string[],
  coreValues: readonly string[],
): void {
  const uiSet = new Set(uiValues);
  const coreSet = new Set(coreValues);
  const onlyInUi = [...uiSet].filter((v) => !coreSet.has(v)).sort();
  const onlyInCore = [...coreSet].filter((v) => !uiSet.has(v)).sort();
  if (onlyInUi.length > 0 || onlyInCore.length > 0 || uiSet.size !== uiValues.length) {
    throw new Error(
      `[${label}] set parity failed: onlyInUi=${JSON.stringify(onlyInUi)} onlyInCore=${JSON.stringify(onlyInCore)} uiDupes=${uiValues.length - uiSet.size}`,
    );
  }
}

/** Checks exact ordered tuple equality (length, members, and index order). */
function assertOrderedParity(
  label: string,
  uiValues: readonly string[],
  coreValues: readonly string[],
): void {
  if (
    uiValues.length !== coreValues.length ||
    uiValues.some((val, idx) => val !== coreValues[idx])
  ) {
    throw new Error(
      `[${label}] ordered parity failed: ui=${JSON.stringify(uiValues)} core=${JSON.stringify(coreValues)}`,
    );
  }
}

/** Checks that UI values are a non-empty subset of the allowed core values. */
function assertSubsetParity(
  label: string,
  uiValues: readonly string[],
  coreAllowed: readonly string[],
): void {
  const coreSet = new Set(coreAllowed);
  const uiSet = new Set(uiValues);
  if (uiSet.size === 0 || uiSet.size !== uiValues.length) {
    throw new Error(`[${label}] subset parity failed: empty or duplicate UI entries`);
  }
  const unexpected = [...uiSet].filter((v) => !coreSet.has(v)).sort();
  if (unexpected.length > 0) {
    throw new Error(
      `[${label}] subset parity failed: unexpected=${JSON.stringify(unexpected)} allowed=${JSON.stringify(coreAllowed)}`,
    );
  }
}

/** Checks an explicit 1:1 bijection map from UI keys to Core values. */
function assertBijectionParity(
  label: string,
  uiKeys: readonly string[],
  coreValues: readonly string[],
  mapping: Readonly<Record<string, string>>,
): void {
  const uiSet = new Set(uiKeys);
  const coreSet = new Set(coreValues);
  const mapKeys = Object.keys(mapping);
  const missingKeys = [...uiSet].filter((k) => !Object.hasOwn(mapping, k)).sort();
  const extraKeys = mapKeys.filter((k) => !uiSet.has(k)).sort();
  const mappedTargets = mapKeys.map((k) => mapping[k] ?? "");
  const targetSet = new Set(mappedTargets);
  const invalidTargets = [...targetSet].filter((v) => !coreSet.has(v)).sort();
  const uncoveredTargets = [...coreSet].filter((v) => !targetSet.has(v)).sort();
  if (
    missingKeys.length > 0 ||
    extraKeys.length > 0 ||
    mappedTargets.length !== targetSet.size ||
    invalidTargets.length > 0 ||
    uncoveredTargets.length > 0
  ) {
    throw new Error(
      `[${label}] bijection parity failed: missingKeys=${JSON.stringify(missingKeys)} extraKeys=${JSON.stringify(extraKeys)} dupTargets=${mappedTargets.length - targetSet.size} invalidTargets=${JSON.stringify(invalidTargets)} uncoveredTargets=${JSON.stringify(uncoveredTargets)}`,
    );
  }
}

const UI_TO_CORE_READER_MEASURE: Readonly<Record<UiReaderMeasure, ReaderMeasurePref>> = {
  narrow: READER_MEASURES.byKey.V65ch,
  default: READER_MEASURES.byKey.V72ch,
  wide: READER_MEASURES.byKey.V88ch,
  full: READER_MEASURES.byKey.Full,
};

describe("packages/ui ↔ @inkade/core/pure mirror parity (13 groups)", () => {
  test("all 10 appearance, skin, and icon-pack mirror sets match @inkade/core/pure exactly", () => {
    expect(() => assertSetParity("THEME_PREFERENCES", UI_THEME_PREFERENCES, THEME_PREFERENCES.values)).not.toThrow();
    expect(() => assertSetParity("SURFACE_THEMES", UI_SURFACE_THEMES, SURFACE_THEMES.values)).not.toThrow();
    expect(() => assertSetParity("ACCENT_PRESETS", UI_ACCENT_PRESETS, ACCENT_PRESETS.values)).not.toThrow();
    expect(() => assertSetParity("SHELL_STYLES", UI_SHELL_STYLES, SHELL_STYLES.values)).not.toThrow();
    expect(() => assertSetParity("MOTION_PROFILES", UI_MOTION_PROFILES, MOTION_PROFILES.values)).not.toThrow();
    expect(() => assertSetParity("TYPESET_PRESETS", UI_TYPESET_PRESETS, TYPESET_PRESETS.values)).not.toThrow();
    expect(() => assertSetParity("READER_PAPER_MODES", UI_READER_PAPERS, READER_PAPER_MODES.values)).not.toThrow();
    expect(() => assertSetParity("READER_FONT_FAMILIES", UI_READER_FONTS, READER_FONT_FAMILIES.values)).not.toThrow();
    expect(() =>
      assertSetParity("ICON_PACK_PREFERENCES", INKADE_ICON_PACK_PREFERENCES, ICON_PACK_PREFERENCES.values),
    ).not.toThrow();
    expect(() => assertSetParity("UI_SKIN_IDS", INKADE_SKIN_IDS, UI_SKIN_IDS.values)).not.toThrow();
  });

  test("UI_HOST_BADGE_TONES matches HOST_BADGE_TONES.values in strict hash order", () => {
    expect(() =>
      assertOrderedParity("HOST_BADGE_TONES", UI_HOST_BADGE_TONES, HOST_BADGE_TONES.values),
    ).not.toThrow();
  });

  test("UI_DOCUMENT_KINDS matches the exact allowed subset of DOCUMENT_KINDS.values", () => {
    expect(() =>
      assertSubsetParity("DOCUMENT_KINDS", UI_DOCUMENT_KINDS, DOCUMENT_KINDS.values),
    ).not.toThrow();
    expect(() =>
      assertSetParity("DOCUMENT_KINDS", UI_DOCUMENT_KINDS, DOCUMENT_KINDS.values),
    ).not.toThrow();
  });

  test("UI_READER_MEASURES maps 1:1 bijectively to READER_MEASURES.values", () => {
    expect(() =>
      assertBijectionParity(
        "READER_MEASURES",
        UI_READER_MEASURES,
        READER_MEASURES.values,
        UI_TO_CORE_READER_MEASURE,
      ),
    ).not.toThrow();
  });

  test("negative checks: parity helpers fail closed on membership drift, order shuffle, and broken bijection", () => {
    // 1. Set membership drift (extra or missing member, duplicate).
    expect(() => assertSetParity("neg-set-extra", [...UI_SHELL_STYLES, "floating"], SHELL_STYLES.values)).toThrow();
    expect(() => assertSetParity("neg-set-missing", UI_SHELL_STYLES.slice(1), SHELL_STYLES.values)).toThrow();
    expect(() => assertSetParity("neg-set-dupe", ["inset", "inset", "flush"], SHELL_STYLES.values)).toThrow();

    // 2. Order shuffle on HOST_BADGE_TONES (set equal, order different -> must FAIL).
    const shuffledTones = [
      UI_HOST_BADGE_TONES[1],
      UI_HOST_BADGE_TONES[0],
      ...UI_HOST_BADGE_TONES.slice(2),
    ];
    expect(() => assertSetParity("neg-order-set-ok", shuffledTones, HOST_BADGE_TONES.values)).not.toThrow();
    expect(() => assertOrderedParity("neg-order-fail", shuffledTones, HOST_BADGE_TONES.values)).toThrow();

    // 3. Subset drift.
    expect(() => assertSubsetParity("neg-subset", ["outline", "pdf"], DOCUMENT_KINDS.values)).toThrow();

    // 4. Broken READER_MEASURES bijection (missing key, extra key, duplicate target, invalid target).
    const { full: _omitted, ...missingKeyMap } = UI_TO_CORE_READER_MEASURE;
    expect(() =>
      assertBijectionParity("neg-bij-missing", UI_READER_MEASURES, READER_MEASURES.values, missingKeyMap),
    ).toThrow();
    expect(() =>
      assertBijectionParity("neg-bij-extra", UI_READER_MEASURES, READER_MEASURES.values, {
        ...UI_TO_CORE_READER_MEASURE,
        huge: "100ch",
      }),
    ).toThrow();
    expect(() =>
      assertBijectionParity("neg-bij-dup-target", UI_READER_MEASURES, READER_MEASURES.values, {
        ...UI_TO_CORE_READER_MEASURE,
        wide: "72ch",
      }),
    ).toThrow();
    expect(() =>
      assertBijectionParity("neg-bij-invalid-target", UI_READER_MEASURES, READER_MEASURES.values, {
        ...UI_TO_CORE_READER_MEASURE,
        full: "100vw",
      }),
    ).toThrow();
  });
});
