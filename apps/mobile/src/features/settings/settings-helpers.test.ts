import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import type { OutboxMutationRecord, SyncConflictDetail } from "@inkade/sync-engine";
import {
  buildConflictDiffViewModel,
  buildConflictWebDocUrl,
  buildReaderFontPreferencesPatch,
  buildSkinSwatchPreviews,
  isOutlineConflictRecord,
  PAPER_OPTIONS,
  READER_FONT_OPTIONS,
  resolvePaperLabelKey,
  resolveReaderFontLabelKey,
  resolveServerHostLabel,
  resolveSettingsSheetFromSection,
  resolveSurfacePreviewTokens,
  resolveSurfaceSwatchDot,
  SURFACE_OPTIONS,
} from "./settings-helpers.ts";

function resolveKey(catalog: Record<string, unknown>, dotted: string): unknown {
  let cursor: unknown = catalog;
  for (const part of dotted.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

describe("settings-helpers appearance swatches and paper labels", () => {
  test("maps paper modes to canonical mobile.settings.paper* keys present in both locales", () => {
    expect(PAPER_OPTIONS).toEqual(["default", "sepia"]);
    expect(resolvePaperLabelKey("default")).toBe("mobile.settings.paperDefault");
    expect(resolvePaperLabelKey("sepia")).toBe("mobile.settings.paperSepia");

    for (const paper of PAPER_OPTIONS) {
      const key = resolvePaperLabelKey(paper);
      expect(typeof resolveKey(zhCN, key)).toBe("string");
      expect(typeof resolveKey(enUS, key)).toBe("string");
    }
  });

  test("returns split swatch for system and distinct colors for all surface modes", () => {
    const systemDot = resolveSurfaceSwatchDot("system");
    expect(systemDot.isSplit).toBe(true);
    expect(systemDot.secondary).toBeDefined();

    const nonSystemPrimaries = SURFACE_OPTIONS.filter((s) => s !== "system").map(
      (surface) => resolveSurfaceSwatchDot(surface).primary,
    );
    expect(new Set(nonSystemPrimaries).size).toBe(4);

    const lightDimmedDot = resolveSurfaceSwatchDot("light-dimmed");
    expect(lightDimmedDot.primary).toBe("#EDE4D0");
    expect(lightDimmedDot.border).toBe("#B8A484");
    expect(lightDimmedDot.primary).not.toBe(resolveSurfaceSwatchDot("light").primary);

    const zhHapticsDesc = resolveKey(zhCN, "mobile.settings.hapticsDesc");
    const enHapticsDesc = resolveKey(enUS, "mobile.settings.hapticsDesc");
    expect(typeof zhHapticsDesc).toBe("string");
    expect(typeof enHapticsDesc).toBe("string");
    expect((zhHapticsDesc as string).length).toBeLessThanOrEqual(18);
  });

  test("maps reader fonts into localized labels and schema-valid preference patches", () => {
    expect(READER_FONT_OPTIONS).toEqual(["sans", "serif", "mono"]);
    expect(resolveReaderFontLabelKey("sans")).toBe("mobile.settings.readerFontSans");
    expect(resolveReaderFontLabelKey("serif")).toBe("mobile.settings.readerFontSerif");
    expect(resolveReaderFontLabelKey("mono")).toBe("mobile.settings.readerFontMono");

    for (const font of READER_FONT_OPTIONS) {
      const key = resolveReaderFontLabelKey(font);
      expect(typeof resolveKey(zhCN, key)).toBe("string");
      expect(typeof resolveKey(enUS, key)).toBe("string");
    }
    expect(buildReaderFontPreferencesPatch("sans")).toEqual({ reader: { fontFamily: "sans" } });
    expect(buildReaderFontPreferencesPatch("mono")).toEqual({ reader: { fontFamily: "mono" } });
  });

  test("resolves surface preview tokens, server host and deep-linked settings sheets", () => {
    const systemPreview = resolveSurfacePreviewTokens("system");
    expect(systemPreview.split).toBeDefined();
    expect(systemPreview.ground).not.toBe(systemPreview.split?.ground);

    const darkPreview = resolveSurfacePreviewTokens("dark");
    expect(darkPreview.split).toBeUndefined();
    expect(darkPreview.ground).toBe("#0a0b0c");
    expect(darkPreview.foreground).toBe("#eeeeef");

    expect(resolveServerHostLabel("https://notes.example.com:3456/path?q=1")).toBe(
      "notes.example.com:3456",
    );
    expect(resolveServerHostLabel("http://192.168.1.10:3456/")).toBe("192.168.1.10:3456");
    expect(resolveServerHostLabel("  ")).toBe("");

    expect(resolveSettingsSheetFromSection("appearance")).toBe("appearance");
    expect(resolveSettingsSheetFromSection("reading")).toBe("reading");
    expect(resolveSettingsSheetFromSection("workspace")).toBe("workspace");
    expect(resolveSettingsSheetFromSection("sync")).toBe("sync");
    expect(resolveSettingsSheetFromSection("deadletter")).toBe("sync");
    expect(resolveSettingsSheetFromSection("CONFLICTS")).toBe("conflicts");
    expect(resolveSettingsSheetFromSection("unknown")).toBeNull();
    expect(resolveSettingsSheetFromSection(undefined)).toBeNull();
  });

  test("builds 10 distinctive skin previews with visual accents and retro chrome bars", () => {
    const lightSwatches = buildSkinSwatchPreviews(false);
    expect(lightSwatches).toHaveLength(10);

    const win98 = lightSwatches.find((s) => s.id === "windows-98");
    const xp = lightSwatches.find((s) => s.id === "xp");
    const sketch = lightSwatches.find((s) => s.id === "sketch");

    expect(win98?.chromeHeaderBg).toBe("#000080");
    expect(win98?.radiusScale).toBe(0);
    expect(xp?.chromeHeaderBg).toBe("#245edb");
    expect(sketch?.borderWidth).toBeGreaterThanOrEqual(1.5);

    const uniqueSignatures = new Set(
      lightSwatches.map(
        (s) => `${s.ground}|${s.card}|${s.accentBar}|${s.chromeHeaderBg ?? "none"}|${s.radiusScale}`,
      ),
    );
    expect(uniqueSignatures.size).toBe(10);
  });
});

const CONFLICT_NOW = "2026-12-09T09:00:00.000Z";

function buildConflictRecord(
  kind: "prose.patch" | "outline.batch",
  detailOverrides: Partial<SyncConflictDetail> = {},
): OutboxMutationRecord {
  const documentId = asDocumentId("doc_conflict_1");
  const detail: SyncConflictDetail = {
    entityId: documentId,
    serverVersion: 7,
    baseVersion: 5,
    serverContentMarkdown: "server line\nshared line",
    localContentMarkdown: "local line\nshared line",
    reason: "overlapping_edit",
    detectedAt: CONFLICT_NOW,
    ...detailOverrides,
  };
  const op: OutboxMutationRecord["op"] =
    kind === "outline.batch"
      ? { op: "outline.batch", entityId: documentId, operations: [] }
      : {
          op: "prose.patch",
          documentId,
          baseVersion: 5,
          baseContentSha256: "b".repeat(64),
          contentSha256: "a".repeat(64),
          contentMarkdown: detail.localContentMarkdown,
          referencedAttachmentIds: [],
        };
  return {
    mutationId: "om_conflict_1",
    clientId: "cl_mobile_test",
    clientSeq: 1,
    partitionKey: "pk_doc_conflict_1",
    dependsOn: [],
    op,
    status: "conflict",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: CONFLICT_NOW,
    updatedAt: CONFLICT_NOW,
    conflictDetail: detail,
  };
}

describe("settings-helpers conflict classification & Web escalation pricing", () => {
  test("marks outline op conflicts as outline and exposes the conflicted node id", () => {
    const nodeId = asOutlineNodeId("ond_conflict_1");
    const record = buildConflictRecord("outline.batch", { nodeId });
    const vm = buildConflictDiffViewModel(record);

    expect(isOutlineConflictRecord(record)).toBe(true);
    expect(vm?.isOutline).toBe(true);
    expect(vm?.nodeId).toBe(nodeId);
  });

  test("keeps article conflicts non-outline with no node id", () => {
    const record = buildConflictRecord("prose.patch");
    const vm = buildConflictDiffViewModel(record);

    expect(isOutlineConflictRecord(record)).toBe(false);
    expect(vm?.isOutline).toBe(false);
    expect(vm?.nodeId).toBeNull();
    expect(vm?.documentId).toBe("doc_conflict_1");
  });

  test("builds the Web main-canvas URL, deep-linking the outline node when present", () => {
    expect(buildConflictWebDocUrl("https://inkade.test/", { documentId: "doc_1" })).toBe(
      "https://inkade.test/docs/doc_1",
    );
    expect(
      buildConflictWebDocUrl("https://inkade.test", { documentId: "doc_1", nodeId: "ond_1" }),
    ).toBe("https://inkade.test/docs/doc_1?nodeId=ond_1");
    expect(buildConflictWebDocUrl("https://inkade.test", { documentId: " doc_1 " })).toBe(
      "https://inkade.test/docs/doc_1",
    );
  });

  test("never fabricates a Web URL without a reachable origin or document", () => {
    expect(buildConflictWebDocUrl("", { documentId: "doc_1" })).toBeNull();
    expect(buildConflictWebDocUrl("   ", { documentId: "doc_1" })).toBeNull();
    expect(buildConflictWebDocUrl("https://inkade.test", { documentId: "  " })).toBeNull();
  });
});
