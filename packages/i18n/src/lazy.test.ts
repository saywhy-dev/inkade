import { describe, expect, it } from "bun:test";
import { createInkadeI18nRuntime } from "./runtime.ts";
import {
  ensureInkadeLocaleLoaded,
  getInkadeLocale,
  inkadeEagerResources,
  initInkadeI18n,
  setInkadeLocale,
  t,
  zhCN,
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

  it("loads an unbundled locale automatically when switched via setInkadeLocale and ignores stale switches", async () => {
    const holder: { resolveEn: (() => Promise<void>) | null } = { resolveEn: null };
    const runtime = createInkadeI18nRuntime(
      { "zh-CN": { translation: zhCN } },
      {
        loadLocaleBundle: (locale, instance) =>
          new Promise<void>((resolve) => {
            holder.resolveEn = async () => {
              const { enUS } = await import("./locales/en-US.ts");
              instance.addResourceBundle(locale, "translation", enUS, true, true);
              resolve();
            };
          }),
      },
    );

    runtime.initInkadeI18n("zh-CN");
    runtime.setInkadeLocale("en-US");
    // Before the lazy chunk resolves, switch back to zh-CN: stale en-US load must not win.
    runtime.setInkadeLocale("zh-CN");
    await holder.resolveEn?.();
    await Promise.resolve();
    expect(runtime.getInkadeLocale()).toBe("zh-CN");

    // Now switch to en-US and let the already-loaded bundle take effect immediately.
    runtime.setInkadeLocale("en-US");
    expect(runtime.getInkadeLocale()).toBe("en-US");
    expect(runtime.t("outline.rolloverBanner", { count: 2 })).toContain("2 unfinished");

    // Also prove a fresh runtime switches to an unbundled locale via setInkadeLocale alone.
    const runtime2 = createInkadeI18nRuntime(
      { "zh-CN": { translation: zhCN } },
      {
        loadLocaleBundle: async (locale, instance) => {
          const { enUS } = await import("./locales/en-US.ts");
          instance.addResourceBundle(locale, "translation", enUS, true, true);
        },
      },
    );
    runtime2.initInkadeI18n("zh-CN");
    runtime2.setInkadeLocale("en-US");
    await new Promise((r) => setTimeout(r, 20));
    expect(runtime2.getInkadeLocale()).toBe("en-US");
    expect(runtime2.t("outline.rolloverBanner", { count: 2 })).toContain("2 unfinished");
  });

  it("handles rejected changeLanguage calls in commit and fallback paths without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const commitErr = new Error("commit changeLanguage boom");
      const commitRuntime = createInkadeI18nRuntime(
        { "zh-CN": { translation: zhCN } },
        {
          loadLocaleBundle: async (locale, instance) => {
            const { enUS } = await import("./locales/en-US.ts");
            instance.addResourceBundle(locale, "translation", enUS, true, true);
          },
        },
      );
      commitRuntime.initInkadeI18n("zh-CN");
      commitRuntime.i18n.changeLanguage = () => Promise.reject(commitErr);

      const commitResult = await new Promise<{ ok: boolean; error?: unknown }>((resolve) => {
        commitRuntime.setInkadeLocale("en-US", resolve);
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(commitResult.ok).toBe(false);
      expect(commitResult.error).toBe(commitErr);

      const loadErr = new Error("lazy bundle load boom");
      const fallbackErr = new Error("fallback changeLanguage boom");
      const fallbackRuntime = createInkadeI18nRuntime(
        { "zh-CN": { translation: zhCN } },
        {
          loadLocaleBundle: () => Promise.reject(loadErr),
        },
      );
      fallbackRuntime.initInkadeI18n("zh-CN");
      fallbackRuntime.i18n.changeLanguage = () => Promise.reject(fallbackErr);

      const fallbackResult = await new Promise<{ ok: boolean; error?: unknown }>((resolve) => {
        fallbackRuntime.setInkadeLocale("en-US", resolve);
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(fallbackResult.ok).toBe(false);
      expect(fallbackResult.error).toBe(loadErr);
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
