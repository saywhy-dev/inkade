import { describe, expect, it } from "bun:test";
import {
  ensureInkadeLocaleLoaded,
  getInkadeLocale,
  inkadeEagerResources,
  initInkadeI18n,
  setInkadeLocale,
  t,
} from "./lazy.ts";

describe("@inkade/i18n/lazy deferred locale loading", () => {
  it("ships only the default catalog inline and resolves the rest on demand", () => {
    expect(Object.keys(inkadeEagerResources)).toEqual(["zh-CN"]);
  });

  it("loads and applies a locale that was not bundled", async () => {
    initInkadeI18n("zh-CN");
    expect(getInkadeLocale()).toBe("zh-CN");

    const applied = await ensureInkadeLocaleLoaded("en-US");
    expect(applied).toBe("en-US");
    expect(getInkadeLocale()).toBe("en-US");
    expect(t("outline.rolloverBanner", { count: 2 })).toContain("2 unfinished");
  });

  it("is idempotent and keeps the eager default locale translated", async () => {
    await ensureInkadeLocaleLoaded("en-US");
    await ensureInkadeLocaleLoaded("en-US");
    expect(getInkadeLocale()).toBe("en-US");

    await ensureInkadeLocaleLoaded("zh-CN");
    expect(getInkadeLocale()).toBe("zh-CN");
    expect(t("outline.rolloverBanner", { count: 2 })).toContain("2");

    // Synchronous switching stays available once the bundle has been loaded.
    setInkadeLocale("en-US");
    expect(t("outline.rolloverBanner", { count: 2 })).toContain("2 unfinished");
    setInkadeLocale("zh-CN");
  });
});
