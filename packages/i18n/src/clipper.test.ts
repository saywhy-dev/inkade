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

  it("keeps the whole clipper and common namespaces so scoped surfaces never render raw keys", () => {
    // `check:i18n` statically verifies every `t("...")` reference against these canonical
    // namespaces; the scoped entry ships both of them in full, plus no unrelated namespace.
    for (const [key, value] of fullZh.entries()) {
      if (key.startsWith("clipper.") || key.startsWith("common.")) {
        expect(clipperZh.get(key)).toBe(value);
      }
    }
    expect(clipperZh.has("clipper.clipQueuedOffline")).toBe(true);
    expect(clipperZh.has("common.unknownError")).toBe(true);
  });
});
