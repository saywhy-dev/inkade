import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, asTaskId, CANONICAL_SURFACE_PALETTES } from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import type { OutboxMutationRecord, SyncConflictDetail } from "@inkade/sync-engine";
import {
  buildConflictDiffViewModel,
  buildConflictWebDocUrl,
  buildReaderFontPreferencesPatch,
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

    const lightDimmedCanonical = CANONICAL_SURFACE_PALETTES["light-dimmed"];
    const lightDimmedDot = resolveSurfaceSwatchDot("light-dimmed");
    expect(lightDimmedDot.primary).toBe(lightDimmedCanonical.ground);
    expect(lightDimmedDot.border).toBe(lightDimmedCanonical.border);
    expect(lightDimmedDot.primary).not.toBe(resolveSurfaceSwatchDot("light").primary);

    const lightDimmedPreview = resolveSurfacePreviewTokens("light-dimmed");
    expect(lightDimmedPreview).toEqual({
      ground: lightDimmedCanonical.ground,
      card: lightDimmedCanonical.card,
      foreground: lightDimmedCanonical.foreground,
      border: lightDimmedCanonical.border,
    });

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

  test("exposes only surface, accent, reading, and sync settings options without any skin catalog", async () => {
    expect(SURFACE_OPTIONS).toEqual([
      "system",
      "light",
      "light-dimmed",
      "dark",
      "dark-dimmed",
    ]);
    expect(READER_FONT_OPTIONS).toEqual(["sans", "serif", "mono"]);
    expect(PAPER_OPTIONS).toEqual(["default", "sepia"]);
    const helpers = await import("./settings-helpers.ts");
    expect(helpers && "buildSkinSwatchPreviews" in helpers).toBe(false);
    expect(helpers && "buildUiSkinPreferencesPatch" in helpers).toBe(false);
    expect(helpers && "resolveSkinNameKey" in helpers).toBe(false);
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
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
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

  test("renders generic non-document object.patch conflicts and disables manual merge/duplicate", () => {
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const record: OutboxMutationRecord = {
      mutationId: "om_task_patch_conflict",
      clientId: "cl_mobile_test",
      clientSeq: 2,
      partitionKey: `task:${taskId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        expectedVersion: 1,
        patch: { priority: "p3", title: "Local Mobile Task" },
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: CONFLICT_NOW,
      updatedAt: CONFLICT_NOW,
      conflictDetail: {
        entityId: asDocumentId(taskId),
        serverVersion: 3,
        baseVersion: 1,
        serverContentMarkdown: "",
        localContentMarkdown: "",
        reason: "metadata_version_conflict",
        detectedAt: CONFLICT_NOW,
        serverEntity: {
          id: taskId,
          priority: "p1",
          title: "Server Mobile Task",
          version: 3,
        },
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };
    const fakeT = ((key: string, opts?: Record<string, unknown>) => {
      if (key === "sync.conflictMetaLine") return `${String(opts?.field)}: ${String(opts?.value)}`;
      if (key === "sync.conflictMetaFieldTitle") return "Title";
      if (key === "sync.conflictReasonMetadataVersionConflict") return "Metadata version conflict";
      return key;
    }) as unknown as Parameters<typeof buildConflictDiffViewModel>[1];

    const vm = buildConflictDiffViewModel(record, fakeT);
    expect(vm?.isPatchConflict).toBe(true);
    expect(vm?.allowManualMerge).toBe(false);
    expect(vm?.allowDuplicate).toBe(false);
    expect(vm?.localExcerpt).toContain("priority: p3");
    expect(vm?.serverExcerpt).toContain("priority: p1");
    expect(vm?.localExcerpt).toContain("Title: Local Mobile Task");
    expect(vm?.serverExcerpt).toContain("Title: Server Mobile Task");
    expect(vm?.reason).toBe("Metadata version conflict");
  });
});
