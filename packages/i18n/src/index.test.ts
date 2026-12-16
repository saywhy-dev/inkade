import { afterEach, describe, expect, it } from "bun:test";
import {
  DEFAULT_LOCALE,
  detectInitialLocale,
  getInkadeLocale,
  LOCALE_STORAGE_KEY,
  normalizeInkadeLocale,
  setInkadeLocale,
} from "./index.ts";

const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window");
const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

function restoreGlobals() {
  if (origWindowDesc) {
    Object.defineProperty(globalThis, "window", origWindowDesc);
  } else {
    delete (globalThis as Record<string, unknown>).window;
  }
  if (origNavigatorDesc) {
    Object.defineProperty(globalThis, "navigator", origNavigatorDesc);
  } else {
    delete (globalThis as Record<string, unknown>).navigator;
  }
  setInkadeLocale(DEFAULT_LOCALE);
}

describe("@inkade/i18n locale normalization and SecurityError storage fallback", () => {
  afterEach(() => {
    restoreGlobals();
  });

  it("normalizeInkadeLocale maps English/Chinese variants and falls back to DEFAULT_LOCALE", () => {
    expect(normalizeInkadeLocale("en")).toBe("en-US");
    expect(normalizeInkadeLocale("en-GB")).toBe("en-US");
    expect(normalizeInkadeLocale("  EN-us  ")).toBe("en-US");
    expect(normalizeInkadeLocale("zh")).toBe("zh-CN");
    expect(normalizeInkadeLocale("zh-TW")).toBe("zh-CN");
    expect(normalizeInkadeLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(normalizeInkadeLocale("ja-JP")).toBe(DEFAULT_LOCALE);
    expect(normalizeInkadeLocale("")).toBe(DEFAULT_LOCALE);
    expect(normalizeInkadeLocale(null)).toBe(DEFAULT_LOCALE);
    expect(normalizeInkadeLocale(undefined)).toBe(DEFAULT_LOCALE);
  });

  it("detectInitialLocale and setInkadeLocale degrade gracefully when localStorage throws SecurityError", () => {
    const securityErr = Object.assign(new Error("Access is denied for this document"), {
      name: "SecurityError",
    });

    // Case 1: accessing window.localStorage getter itself throws SecurityError (e.g. sandboxed iframe)
    const hostileWindow = {};
    Object.defineProperty(hostileWindow, "localStorage", {
      configurable: true,
      get() {
        throw securityErr;
      },
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: hostileWindow,
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: { language: "en-GB" },
    });

    expect(() => detectInitialLocale()).not.toThrow();
    expect(detectInitialLocale()).toBe("en-US");

    expect(() => setInkadeLocale("en-US")).not.toThrow();
    expect(getInkadeLocale()).toBe("en-US");

    // Case 2: localStorage.getItem / setItem throw SecurityError (quota or private browsing restriction)
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        localStorage: {
          getItem: () => {
            throw securityErr;
          },
          setItem: () => {
            throw securityErr;
          },
        },
      },
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: { language: "fr-FR" },
    });

    expect(detectInitialLocale()).toBe(DEFAULT_LOCALE);
    expect(() => setInkadeLocale("zh-CN")).not.toThrow();
    expect(getInkadeLocale()).toBe("zh-CN");

    // Case 3: valid stored locale overrides navigator.language
    const storageMap = new Map<string, string>([[LOCALE_STORAGE_KEY, "en-US"]]);
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        localStorage: {
          getItem: (k: string) => storageMap.get(k) ?? null,
          setItem: (k: string, v: string) => {
            storageMap.set(k, v);
          },
        },
      },
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: { language: "zh-CN" },
    });

    expect(detectInitialLocale()).toBe("en-US");
    setInkadeLocale("zh-CN");
    expect(storageMap.get(LOCALE_STORAGE_KEY)).toBe("zh-CN");
  });
});
