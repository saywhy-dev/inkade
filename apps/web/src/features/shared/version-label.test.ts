import { describe, expect, test } from "bun:test";
import { initInkadeI18n, t } from "@inkade/i18n";
import { formatVersionSummaryLabel } from "./version-label.ts";

describe("formatVersionSummaryLabel", () => {
  test("localizes canonical 'Initial version' summary in zh-CN and en-US", () => {
    initInkadeI18n("zh-CN");
    expect(formatVersionSummaryLabel("Initial version", t)).toBe("初始版本");
    expect(formatVersionSummaryLabel("  Initial version  ", t)).toBe("初始版本");

    initInkadeI18n("en-US");
    expect(formatVersionSummaryLabel("Initial version", t)).toBe("Initial version");
  });

  test("passes user-authored summaries and prototype keys through untouched", () => {
    initInkadeI18n("zh-CN");
    expect(formatVersionSummaryLabel("Polish intro paragraph", t)).toBe("Polish intro paragraph");
    expect(formatVersionSummaryLabel("constructor", t)).toBe("constructor");
    expect(formatVersionSummaryLabel("__proto__", t)).toBe("__proto__");
  });

  test("returns undefined for nullish or blank summaries", () => {
    initInkadeI18n("zh-CN");
    expect(formatVersionSummaryLabel(null, t)).toBeUndefined();
    expect(formatVersionSummaryLabel(undefined, t)).toBeUndefined();
    expect(formatVersionSummaryLabel("", t)).toBeUndefined();
    expect(formatVersionSummaryLabel("   ", t)).toBeUndefined();
  });
});
