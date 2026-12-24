import { describe, expect, it } from "bun:test";
import { clipperResources } from "./clipper.ts";
import { enUS } from "./locales/en-US.ts";
import { zhCN } from "./locales/zh-CN.ts";

function flattenKeys(node: Record<string, unknown>, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(node)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      out.set(full, value);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [nestedKey, nestedVal] of flattenKeys(value as Record<string, unknown>, full)) {
        out.set(nestedKey, nestedVal);
      }
    }
  }
  return out;
}

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g) ?? [];
  return [...new Set(matches.map((m) => m.replace(/^\{\{\s*|\s*\}\}$/g, "")))].sort();
}

const clipperZh = flattenKeys(clipperResources["zh-CN"].translation);
const clipperEn = flattenKeys(clipperResources["en-US"].translation);
const fullZh = flattenKeys(zhCN);
const fullEn = flattenKeys(enUS);

describe("@inkade/i18n/clipper scoped catalog", () => {
  it("keeps zh-CN and en-US keys and interpolation variables 100% symmetric", () => {
    expect([...clipperZh.keys()].sort()).toEqual([...clipperEn.keys()].sort());
    for (const [key, zhValue] of clipperZh.entries()) {
      const enValue = clipperEn.get(key);
      expect(zhValue.trim().length).toBeGreaterThan(0);
      expect(enValue?.trim().length ?? 0).toBeGreaterThan(0);
      expect(extractPlaceholders(zhValue)).toEqual(extractPlaceholders(enValue ?? ""));
    }
  });

  it("is a strict single-source slice of the canonical catalog (no copied or drifted strings)", () => {
    for (const [key, value] of clipperZh.entries()) {
      expect(fullZh.get(key)).toBe(value);
    }
    for (const [key, value] of clipperEn.entries()) {
      expect(fullEn.get(key)).toBe(value);
    }
  });

  it("drops Web/Editor/Graph/Calendar/Mobile namespaces that the extension never renders", () => {
    const droppedNamespaces = [
      "workspace",
      "editor",
      "outline",
      "reader",
      "settings",
      "sync",
      "mobile",
      "shell",
      "daily",
      "document",
    ];
    for (const key of clipperZh.keys()) {
      expect(droppedNamespaces).not.toContain(key.split(".")[0]);
    }
    // Sanity: the full catalog really does carry those namespaces, so the trim is measurable.
    expect(fullZh.size).toBeGreaterThan(clipperZh.size * 2);
  });

  it("keeps the full clipper namespace and only the minimal common/desktop keys used by scoped surfaces", () => {
    const expectedCommonKeys = [
      "common.cancel",
      "common.close",
      "common.undo",
      "common.unknownError",
    ] as const;
    const expectedDesktopKeys = ["desktop.captureSuccessDaily"] as const;
    const expectedExtraKeys = new Set<string>([...expectedCommonKeys, ...expectedDesktopKeys]);

    for (const [key, value] of fullZh.entries()) {
      if (key.startsWith("clipper.")) {
        expect(clipperZh.get(key)).toBe(value);
      } else if (expectedExtraKeys.has(key)) {
        expect(clipperZh.get(key)).toBe(value);
      } else {
        expect(clipperZh.has(key)).toBe(false);
      }
    }
    expect(clipperZh.has("clipper.clipQueuedOffline")).toBe(true);
    expect(clipperZh.has("clipper.clipQueuedAuthRequired")).toBe(true);
    expect(clipperZh.has("common.unknownError")).toBe(true);
    expect(clipperZh.has("desktop.captureSuccessDaily")).toBe(true);
    expect(clipperZh.has("common.save")).toBe(false);
  });
});
