import { describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { ADE_STATUS_META, getAdeStatusLabel } from "./ade-status.ts";
import { formatDocumentKindLabel, getDocumentKindLabelMap } from "./document-kind-labels.ts";
import {
  BoundedLruCache,
  deriveExtractedDocTitle,
  findWorkspaceDocByTarget,
  formatAdeKindLabel,
  formatCompactTimeHm,
  formatIsoDatePrefix,
  parseTableCellNumber,
} from "./editor-formatters.ts";
import { normalizeExternalUrl, normalizeImageUrl, parseInternalDocumentHref } from "./url-utils.ts";

describe("core/editor-formatters and domain helpers", () => {
  it("maintains LRU order and evicts the least recently used entry", () => {
    const cache = new BoundedLruCache<string, number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBe(1);
    cache.set("c", 3);
    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
    expect(cache.get("c")).toBe(3);

    cache.set("c", 30);
    expect(cache.size).toBe(2);
    expect(cache.get("c")).toBe(30);
    cache.delete("a");
    expect(cache.size).toBe(1);
    cache.clear();
    expect(cache.size).toBe(0);
  });

  it("enforces optional maxTotalWeight by evicting LRU entries and skipping oversized single entries", () => {
    const cache = new BoundedLruCache<string, string>(10, {
      maxTotalWeight: 10,
      measureWeight: (v) => v.length,
    });
    cache.set("a", "1234");
    cache.set("b", "5678");
    expect(cache.totalWeight).toBe(8);
    // Touch "a" so "b" becomes least recently used.
    expect(cache.get("a")).toBe("1234");
    // Adding weight 4 overflows 10 -> evicts "b" (4), leaving "a" + "c" = 8.
    cache.set("c", "9012");
    expect(cache.has("b")).toBe(false);
    expect(cache.has("a")).toBe(true);
    expect(cache.has("c")).toBe(true);
    expect(cache.totalWeight).toBe(8);

    // Oversized new entry is skipped without wiping healthy cache entries.
    cache.set("huge", "x".repeat(11));
    expect(cache.has("huge")).toBe(false);
    expect(cache.size).toBe(2);
    expect(cache.totalWeight).toBe(8);

    // Updating an existing key with an oversized value removes the stale entry.
    cache.set("a", "y".repeat(11));
    expect(cache.has("a")).toBe(false);
    expect(cache.totalWeight).toBe(4);

    cache.clear();
    expect(cache.totalWeight).toBe(0);
  });

  it("parses numeric table cells uniformly across currency symbols, percent signs, commas, and spaces", () => {
    expect(parseTableCellNumber("  $1,250.50 ")).toBe(1250.5);
    expect(parseTableCellNumber("¥ 9,000")).toBe(9000);
    expect(parseTableCellNumber("€ 42.5")).toBe(42.5);
    expect(parseTableCellNumber("88.5%")).toBe(88.5);
    expect(parseTableCellNumber("-19.2")).toBe(-19.2);
    expect(parseTableCellNumber("")).toBeNull();
    expect(parseTableCellNumber("-")).toBeNull();
    expect(parseTableCellNumber("N/A")).toBeNull();
  });

  it("derives clean extracted document titles and formats timestamps safely", () => {
    expect(deriveExtractedDocTitle("\n\n  ##   Sprint Plan \nBody line")).toBe("Sprint Plan");
    expect(deriveExtractedDocTitle("", "Fallback")).toBe("Fallback");
    expect(deriveExtractedDocTitle("A".repeat(120)).length).toBe(80);

    expect(formatIsoDatePrefix("2026-12-06T08:30:00.000Z")).toBe("2026-12-06");
    expect(formatIsoDatePrefix("2026-12-06")).toBe("2026-12-06");
    expect(formatIsoDatePrefix(null)).toBe("");

    expect(formatCompactTimeHm("2026-12-06T09:05:00.000Z")).toBe("09:05");
    expect(formatCompactTimeHm("partial 14:22 text")).toBe("14:22");
    expect(formatCompactTimeHm(undefined)).toBe("");
  });

  it("matches workspace documents by id, slug, or case-insensitive title", () => {
    const docs = [
      { id: "doc_1", slug: "architecture-spec", title: "Architecture Spec" },
      { id: "doc_2", slug: "daily-notes", title: "Daily Notes" },
    ];
    expect(findWorkspaceDocByTarget(docs, "DOC_1")?.id).toBe("doc_1");
    expect(findWorkspaceDocByTarget(docs, "daily-notes")?.id).toBe("doc_2");
    expect(findWorkspaceDocByTarget(docs, "architecture spec")?.id).toBe("doc_1");
    expect(findWorkspaceDocByTarget(docs, "nonexistent")).toBeUndefined();
  });

  it("provides localized document kind labels, ADE status metadata, and URL helpers", () => {
    initInkadeI18n("en-US");
    const kindMap = getDocumentKindLabelMap(t);
    expect(kindMap.outline).toBe(formatDocumentKindLabel("outline", t));
    expect(kindMap.article).toBe(formatDocumentKindLabel("article", t));
    expect(kindMap.clip).toBe(formatDocumentKindLabel("clip", t));

    expect(ADE_STATUS_META.running.isActive).toBe(true);
    expect(ADE_STATUS_META.completed.isActive).toBe(false);
    expect(getAdeStatusLabel("running", t).length).toBeGreaterThan(0);
    expect(formatAdeKindLabel("any", t)).toBe(t("common.adeAny"));

    expect(parseInternalDocumentHref("/docs/doc_123")).toBe(asDocumentId("doc_123"));
    expect(parseInternalDocumentHref("inkade://doc/doc_456")).toBe(asDocumentId("doc_456"));
    expect(parseInternalDocumentHref("/docs/new")).toBeNull();
    expect(normalizeExternalUrl("example.com/docs")).toBe("https://example.com/docs");
    expect(normalizeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeImageUrl("/assets/pic.png")).toBe("/assets/pic.png");
    expect(normalizeImageUrl("data:text/html;base64,PGI+")).toBeNull();
  });
});
