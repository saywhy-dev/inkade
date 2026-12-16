import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { zhCN } from "./locales/zh-CN.ts";
import { createInkadeI18nRuntime, type InkadeLocaleSwitchResult } from "./runtime.ts";

const STORAGE_KEY = "inkade:locale";
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

type RuntimeOptions = NonNullable<Parameters<typeof createInkadeI18nRuntime>[1]>;
type LocaleBundleLoader = NonNullable<RuntimeOptions["loadLocaleBundle"]>;

let stored: Map<string, string>;
let documentLang: string;

function restoreGlobal(name: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) {
    Object.defineProperty(globalThis, name, descriptor);
  } else {
    Reflect.deleteProperty(globalThis, name);
  }
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

function lazyRuntime(loadLocaleBundle: LocaleBundleLoader) {
  return createInkadeI18nRuntime({ "zh-CN": { translation: zhCN } }, { loadLocaleBundle });
}

describe("lazy locale failure keeps the rendered locale, <html lang> and stored preference in sync", () => {
  beforeEach(() => {
    stored = new Map();
    documentLang = "zh-CN";
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        localStorage: {
          getItem: (key: string) => stored.get(key) ?? null,
          setItem: (key: string, value: string) => {
            stored.set(key, value);
          },
        },
      },
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {
        documentElement: {
          get lang() {
            return documentLang;
          },
          set lang(value: string) {
            documentLang = value;
          },
        },
      },
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: { language: "en-US" },
    });
  });

  afterEach(() => {
    restoreGlobal("window", originalWindow);
    restoreGlobal("document", originalDocument);
    restoreGlobal("navigator", originalNavigator);
  });

  it("keeps zh-CN as the effective locale when the en-US chunk fails on boot", async () => {
    const runtime = lazyRuntime(() => Promise.reject(new Error("chunk load failed")));

    runtime.initInkadeI18n("en-US");
    expect(documentLang).toBe("zh-CN");

    const error = await rejectionOf(runtime.ensureInkadeLocaleLoaded("en-US"));
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("chunk load failed");
    expect(runtime.getInkadeLocale()).toBe("zh-CN");
    expect(runtime.i18n.language).toBe("zh-CN");
    expect(documentLang).toBe("zh-CN");
    expect(stored.has(STORAGE_KEY)).toBe(false);
  });

  it("clears the failed in-flight load so a retry applies en-US and syncs lang/storage", async () => {
    let offline = true;
    const runtime = lazyRuntime(async (_locale, instance) => {
      if (offline) throw new Error("offline");
      const { enUS } = await import("./locales/en-US.ts");
      instance.addResourceBundle("en-US", "translation", enUS, true, true);
    });

    const error = await rejectionOf(runtime.ensureInkadeLocaleLoaded("en-US"));
    expect((error as Error).message).toContain("offline");
    expect(documentLang).toBe("zh-CN");

    offline = false;
    const applied = await runtime.ensureInkadeLocaleLoaded("en-US");
    expect(applied).toBe("en-US");
    expect(runtime.getInkadeLocale()).toBe("en-US");
    expect(documentLang).toBe("en-US");
    expect(stored.get(STORAGE_KEY)).toBe("en-US");
  });

  it("rejects cleanly when the lazy module resolves without a usable catalog", async () => {
    const runtime = lazyRuntime(() => Promise.resolve());

    const error = await rejectionOf(runtime.ensureInkadeLocaleLoaded("en-US"));
    expect((error as Error).message).toContain("empty or missing");
    expect(runtime.getInkadeLocale()).toBe("zh-CN");
    expect(documentLang).toBe("zh-CN");
    expect(stored.has(STORAGE_KEY)).toBe(false);
  });

  it("reports a failed explicit switch via the result callback without mutating state", async () => {
    const runtime = lazyRuntime(() => Promise.reject(new Error("network down")));
    let result: InkadeLocaleSwitchResult | undefined;

    runtime.setInkadeLocale("en-US", (next) => {
      result = next;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(result?.ok).toBe(false);
    expect(result?.stale).not.toBe(true);
    expect(runtime.getInkadeLocale()).toBe("zh-CN");
    expect(documentLang).toBe("zh-CN");
    expect(stored.has(STORAGE_KEY)).toBe(false);
  });
});
