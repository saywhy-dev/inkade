import { describe, expect, it } from "bun:test";
import {
  ensureInkadeLocaleLoaded,
  getInkadeLocale,
  inkadeEagerResources,
  inkadeI18n,
  setInkadeLocale,
  t,
} from "./lazy-all.ts";

describe("@inkade/i18n/lazy-all deferred locale loading", () => {
  it("starts with no bundled catalog", () => {
    expect(Object.keys(inkadeEagerResources)).toEqual([]);
    expect(inkadeI18n.hasResourceBundle("zh-CN", "translation")).toBe(false);
    expect(inkadeI18n.hasResourceBundle("en-US", "translation")).toBe(false);
  });

  it("loads only the requested catalog and leaves the other one untouched", async () => {
    const applied = await ensureInkadeLocaleLoaded("en-US");
    expect(applied).toBe("en-US");
    expect(getInkadeLocale()).toBe("en-US");
    expect(inkadeI18n.hasResourceBundle("en-US", "translation")).toBe(true);
    expect(inkadeI18n.hasResourceBundle("zh-CN", "translation")).toBe(false);
    expect(t("outline.rolloverBanner", { count: 2 })).toContain("2 unfinished");
  });

  it("dynamically loads the other catalog on a runtime locale switch", async () => {
    await new Promise<void>((resolve, reject) => {
      setInkadeLocale("zh-CN", (result) => {
        if (result.ok) resolve();
        else reject(result.error instanceof Error ? result.error : new Error("zh-CN switch failed"));
      });
    });

    expect(getInkadeLocale()).toBe("zh-CN");
    expect(inkadeI18n.hasResourceBundle("zh-CN", "translation")).toBe(true);
    expect(t("outline.rolloverBanner", { count: 2 })).toContain("2");
    expect(t("outline.rolloverBanner", { count: 2 })).not.toContain("2 unfinished");
  });
});
