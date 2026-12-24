import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentRecord,
  type DocumentSummary,
  type EntityCommentRecord,
  type OutlineNode,
} from "@inkade/core";
import {
  parseMobileHostMessage,
  type MobileCanvasSelectionState,
  type MobileHostToCanvasMessage,
} from "@inkade/core/pure";
import { mobileCanvasThemePayloadSchema } from "@inkade/core/mobile-bridge";
import { enUS, zhCN } from "@inkade/i18n";
import {
  extractDocumentQuickSummary,
  findMobileWorkspaceDocByTarget,
  READER_CHROME_HIDE_SCROLL_Y,
  resolveDocumentHeaderSyncStatus,
  shouldHideReaderChrome,
  toMobileCanvasDocumentUpdateMessage,
  toMobileCanvasInitMessage,
} from "../editor/editor-canvas-mappers.ts";
import {
  buildInjectHostMessageScript,
  buildMobileEditorUrl,
  buildThemePayloadFromMobileTheme,
  dispatchMobileCanvasToHostMessage,
  MOBILE_EDITOR_PRELOAD_DOC_ID,
  resolveEditorToolbarSpec,
} from "../editor/editor-canvas-protocol.ts";
import { resolveKeyboardStickyView } from "../editor/keyboard-sticky-adapter.ts";
import { buildMobileTheme } from "../theme/tokens.ts";

function resolveNestedCatalogValue(catalog: Record<string, unknown>, dottedKey: string): unknown {
  let cursor: unknown = catalog;
  for (const segment of dottedKey.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

function makeSampleDocument(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  const base: DocumentRecord = {
    id: asDocumentId("doc_editor_01"),
    workspaceId: asWorkspaceId("ws_test"),
    spaceId: asSpaceId("spc_main"),
    kind: "article",
    title: "Mobile Native Editor Spec",
    slug: "mobile-native-editor-spec",
    dailyDate: null,
    excerpt: "Offline-first editor canvas bridge architecture with zero white flash.",
    tags: ["mobile", "architecture"],
    version: 3,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T10:00:00.000Z",
    contentMarkdown: "# Mobile Native Editor Spec\n\nBody content with [[Design System]].",
    contentText: "Mobile Native Editor Spec Body content with Design System.",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
  };
  return { ...base, ...overrides };
}

describe("buildMobileEditorUrl & zero-flash theme query encoding", () => {
  test("builds /mobile-editor/$docId URLs with canonical theme parameters across bundled and remote origins", () => {
    const theme = buildThemePayloadFromMobileTheme(
      buildMobileTheme({
        preference: "dark-dimmed",
        accentPreset: "terracotta",
        paperMode: "sepia",
        readerFont: "serif",
        fontSize: "lg",
        typesetPreset: "relaxed",
        motionProfile: "reduced-pulse",
      }),
    );

    const androidUrl = buildMobileEditorUrl(
      "https://appassets.androidplatform.net/",
      "doc_abc 123",
      { ...theme, fontScale: 1.25 },
    );
    const parsed = new URL(androidUrl);
    expect(parsed.origin).toBe("https://appassets.androidplatform.net");
    expect(parsed.pathname).toBe("/mobile-editor/doc_abc%20123");
    expect(parsed.searchParams.get("surface")).toBe("dark-dimmed");
    expect(parsed.searchParams.get("accent")).toBe("terracotta");
    expect(parsed.searchParams.get("paper")).toBe("sepia");
    expect(parsed.searchParams.get("font")).toBe("serif");
    expect(parsed.searchParams.get("size")).toBe("lg");
    expect(parsed.searchParams.get("typeset")).toBe("relaxed");
    expect(parsed.searchParams.get("motion")).toBe("reduced-pulse");
    expect(parsed.searchParams.get("skin")).toBeNull();
    expect(parsed.searchParams.get("scale")).toBe("1.25");

    const iosPreloadUrl = buildMobileEditorUrl("inkade-app://localhost", MOBILE_EDITOR_PRELOAD_DOC_ID, {
      ...theme,
      fontScale: 2.5,
    });
    expect(iosPreloadUrl.startsWith("inkade-app://localhost/mobile-editor/preload?")).toBe(true);
    expect(new URL(iosPreloadUrl).searchParams.get("scale")).toBe("1.6");

    const internalPreload = buildMobileEditorUrl("https://notes.example.com///", "__preload__", theme);
    expect(new URL(internalPreload).pathname).toBe("/mobile-editor/preload");
  });
});

describe("buildInjectHostMessageScript & Bridge v2 host message serialization", () => {
  test("serializes host messages safely with HTML/line-separator escaping and trailing true", () => {
    const msg: MobileHostToCanvasMessage = {
      kind: "insert_at_trigger",
      text: "[[Spec]] </script><script>\u2028\u2029",
      replaceFrom: 4,
      replaceTo: 10,
    };

    const script = buildInjectHostMessageScript(msg);
    expect(script.endsWith("; true;")).toBe(true);
    expect(script).toContain("window.__INKADE_MOBILE_CANVAS_RECEIVE__");
    expect(script).toContain("window.postMessage");
    expect(script).not.toContain("</script>");
    expect(script).not.toContain("\u2028");
    expect(script).not.toContain("\u2029");

    const jsonMatch = /var msg=(\{.*?\});if\(typeof/.exec(script);
    expect(jsonMatch?.[1]).toBeDefined();
    const roundtripped = parseMobileHostMessage(jsonMatch?.[1] ?? "");
    expect(roundtripped).toEqual(msg);
  });

  test("maps the single locked MobileTheme into schema-valid canvas payloads without emitting Web skin data", () => {
    for (const preference of ["light", "dark-dimmed"] as const) {
      const mobileTheme = buildMobileTheme({
        preference,
        accentPreset: "sage",
        paperMode: "sepia",
        readerFont: "mono",
        fontSize: "sm",
        typesetPreset: "compact",
        motionProfile: "comfort",
      });
      const payload = buildThemePayloadFromMobileTheme(mobileTheme);
      const parsed = mobileCanvasThemePayloadSchema.safeParse(payload);
      expect(parsed.success).toBe(true);
      expect(Object.hasOwn(payload, "uiSkinId")).toBe(false);
      expect(payload.surface).toBe(preference);
      expect(payload.accent).toBe("sage");
      expect(payload.paperMode).toBe("sepia");
      expect(payload.readerFont).toBe("mono");
      expect(payload.fontSize).toBe("sm");
      expect(payload.typeset).toBe("compact");
      expect(payload.motionProfile).toBe("comfort");
    }
  });

  test("converts SDK DocumentRecord + OutlineNodes + Comments + Bindings into valid init and update messages", () => {
    const doc = makeSampleDocument({ kind: "outline" });
    const theme = buildThemePayloadFromMobileTheme(buildMobileTheme({ preference: "light" }));
    const node: OutlineNode = {
      id: asOutlineNodeId("nod_1"),
      documentId: doc.id,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Ship Wave 2 Slice B",
      contentText: "Ship Wave 2 Slice B",
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: "2026-12-07T08:00:00.000Z",
      updatedAt: "2026-12-07T08:00:00.000Z",
      deletedAt: null,
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    };
    const comment: EntityCommentRecord = {
      id: asEntityCommentId("cmt_1"),
      workspaceId: doc.workspaceId,
      spaceId: doc.spaceId,
      targetType: "document",
      targetId: doc.id,
      parentId: null,
      anchorKind: "text_quote",
      color: "emerald",
      anchor: {
        quote: "zero white flash",
        prefixContext: "with ",
        suffixContext: " on cold start",
        anchorStatus: "anchored",
      },
      bodyMarkdown: "Verified in Android WebView",
      authorType: "human",
      authorId: null,
      authorName: "Alice",
      trustTier: "owner_authored",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      status: "open",
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: "2026-12-07T08:00:00.000Z",
      updatedAt: "2026-12-07T08:00:00.000Z",
      deletedAt: null,
    };
    const binding: AdeThreadBinding = {
      id: asThreadBindingId("thr_1"),
      workspaceId: doc.workspaceId,
      spaceId: doc.spaceId,
      target: { entityType: "document", entityId: doc.id },
      targetTitle: doc.title,
      adeKind: "claude-code",
      externalWorkspaceId: null,
      externalThreadId: "ext_1",
      title: "Mobile Slice B",
      status: "running",
      deepLink: "https://example.com/thread/1",
      lastSummary: "Implementing WebView host",
      unreadResult: false,
      lastSyncedAt: "2026-12-07T08:00:00.000Z",
      createdAt: "2026-12-07T08:00:00.000Z",
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
      activities: [],
      anchor: null,
      createdByTokenId: null,
      tokenScopeSummary: null,
      runningSince: null,
      parentBindingId: null,
      progressSteps: [],
      pendingApproval: null,
      steeringQueue: [],
    };

    const initMsg = toMobileCanvasInitMessage({
      document: doc,
      theme,
      mode: "edit",
      bindings: [binding],
      comments: [comment],
      outlineNodes: [node],
    });
    const parsedInit = parseMobileHostMessage(JSON.stringify(initMsg));
    expect(parsedInit?.kind).toBe("init");
    if (parsedInit?.kind === "init") {
      expect(parsedInit.documentId).toBe(doc.id);
      expect(parsedInit.outlineNodes).toHaveLength(1);
      expect(parsedInit.comments).toHaveLength(1);
      expect(parsedInit.bindings).toHaveLength(1);
    }

    const updateMsg = toMobileCanvasDocumentUpdateMessage({
      document: { ...doc, version: 4 },
      bindings: [binding],
      comments: [comment],
      outlineNodes: [node],
    });
    const parsedUpdate = parseMobileHostMessage(JSON.stringify(updateMsg));
    expect(parsedUpdate?.kind).toBe("document_update");
    if (parsedUpdate?.kind === "document_update") {
      expect(parsedUpdate.version).toBe(4);
      expect(parsedUpdate.outlineNodes?.[0]?.id).toBe(node.id);
    }
  });
});

describe("resolveEditorToolbarSpec dual-mode ergonomic layout", () => {
  const articleSelection: MobileCanvasSelectionState = {
    activeMarks: ["bold", "code"],
    activeBlock: "taskList",
    isOutline: false,
    canIndent: false,
    canOutdent: false,
    canMoveUp: true,
    canMoveDown: true,
    canUndo: true,
    canRedo: false,
    zoomBreadcrumb: [],
    isDirty: true,
  };

  const outlineSelection: MobileCanvasSelectionState = {
    activeMarks: [],
    activeBlock: "outlineItem",
    isOutline: true,
    canIndent: true,
    canOutdent: false,
    canMoveUp: false,
    canMoveDown: true,
    canUndo: true,
    canRedo: true,
    zoomBreadcrumb: [
      { id: "__root__", label: "Daily" },
      { id: "nod_1", label: "Work" },
    ],
    isDirty: false,
  };

  test("returns Article / Clip toolbar order with live active formatting highlights and pinned dismiss", () => {
    for (const kind of ["article", "clip"] as const) {
      const spec = resolveEditorToolbarSpec(kind, articleSelection);
      expect(spec.mode).toBe("article");
      expect(spec.scrollableItems.map((i) => i.id)).toEqual([
        "formatMatrix",
        "blockMenu",
        "wikilink",
        "heading",
        "taskList",
        "blockquote",
        "code",
        "bold",
        "italic",
      ]);
      expect(spec.dismissItem.id).toBe("dismissKeyboard");
      expect(spec.dismissItem.pinnedRight).toBe(true);
      expect(spec.items.map((i) => i.id)).toEqual([
        "formatMatrix",
        "blockMenu",
        "wikilink",
        "heading",
        "taskList",
        "blockquote",
        "code",
        "bold",
        "italic",
        "dismissKeyboard",
      ]);

      expect(spec.items.find((i) => i.id === "bold")?.active).toBe(true);
      expect(spec.items.find((i) => i.id === "italic")?.active).toBe(false);
      expect(spec.items.find((i) => i.id === "code")?.active).toBe(true);
      expect(spec.items.find((i) => i.id === "taskList")?.active).toBe(true);
    }
  });

  test("prioritizes Outline structural controls (outdent/indent/moveUp/moveDown/zoomIn) and reflects capability flags", () => {
    const spec = resolveEditorToolbarSpec("outline", outlineSelection);
    expect(spec.mode).toBe("outline");
    expect(spec.scrollableItems.map((i) => i.id)).toEqual([
      "outdent",
      "indent",
      "moveUp",
      "moveDown",
      "taskList",
      "zoomIn",
      "wikilink",
      "blockMenu",
      "formatMatrix",
    ]);
    expect(spec.dismissItem.id).toBe("dismissKeyboard");

    expect(spec.items.find((i) => i.id === "outdent")?.disabled).toBe(true);
    expect(spec.items.find((i) => i.id === "indent")?.disabled).toBe(false);
    expect(spec.items.find((i) => i.id === "moveUp")?.disabled).toBe(true);
    expect(spec.items.find((i) => i.id === "moveDown")?.disabled).toBe(false);
    expect(spec.items.find((i) => i.id === "zoomIn")?.active).toBe(true);

    // Every labelKey exists in both zh-CN and en-US catalogs
    for (const item of spec.items) {
      expect(typeof resolveNestedCatalogValue(zhCN, item.labelKey)).toBe("string");
      expect(typeof resolveNestedCatalogValue(enUS, item.labelKey)).toBe("string");
    }
  });
});

describe("dispatchMobileCanvasToHostMessage Bridge v2 routing & safety", () => {
  test("routes all valid Bridge v2 canvas events cleanly and rejects malformed or unsafe payloads", () => {
    const received: string[] = [];

    const handlers = {
      onReady: (docId: string) => received.push(`ready:${docId}`),
      onSaveMarkdown: (p: { readonly documentId: string; readonly expectedVersion: number }) =>
        received.push(`save:${p.documentId}:v${p.expectedVersion}`),
      onSelectionState: (s: MobileCanvasSelectionState) =>
        received.push(`sel:${s.isOutline ? "outline" : "article"}`),
      onTriggerOpen: (tr: { readonly kind: string; readonly query: string }) =>
        received.push(`trigger_open:${tr.kind}:${tr.query}`),
      onTriggerClose: () => received.push("trigger_close"),
      onTocUpdated: (p: { readonly headings: readonly unknown[] }) =>
        received.push(`toc:${p.headings.length}`),
      onScrollDirection: (p: { readonly direction: string; readonly scrollY: number }) =>
        received.push(`scroll:${p.direction}:${p.scrollY}`),
      onScrollProgress: (progress: number) => received.push(`progress:${progress}`),
      onDirtyState: (p: { readonly dirty: boolean }) => received.push(`dirty:${p.dirty}`),
      onNavigateWikilink: (target: string) => received.push(`wiki:${target}`),
      onOpenAdeBinding: (p: { readonly bindingId: string }) => received.push(`ade:${p.bindingId}`),
      onOpenMarginaliaSheet: (p: { readonly commentId?: string | undefined }) =>
        received.push(`marg:${p.commentId ?? "none"}`),
      onDispatchSelection: (p: { readonly quote: string }) => received.push(`quote:${p.quote}`),
      onCopyText: (text: string) => received.push(`copy:${text}`),
      onOpenExternalUrl: (url: string) => received.push(`ext:${url}`),
    };

    const validMessages: readonly unknown[] = [
      JSON.stringify({ kind: "ready", documentId: "doc_1" }),
      JSON.stringify({
        kind: "save_markdown",
        documentId: "doc_1",
        markdown: "Updated",
        expectedVersion: 3,
      }),
      {
        kind: "selection_state",
        state: {
          activeMarks: ["bold"],
          activeBlock: "paragraph",
          isOutline: false,
          canIndent: false,
          canOutdent: false,
          canMoveUp: false,
          canMoveDown: false,
          canUndo: true,
          canRedo: false,
          zoomBreadcrumb: [],
          isDirty: true,
        },
      },
      { kind: "trigger_open", trigger: { kind: "wikilink", query: "Spec", from: 2, to: 8 } },
      { kind: "trigger_close" },
      {
        kind: "toc_updated",
        documentId: "doc_1",
        headings: [{ id: "intro", level: 2, text: "Intro" }],
      },
      { kind: "scroll_direction", direction: "down", scrollY: 120 },
      { kind: "scroll_progress", progress: 0.5 },
      { kind: "dirty_state", documentId: "doc_1", dirty: true },
      { kind: "navigate_wikilink", target: "Architecture" },
      { kind: "open_ade_binding", bindingId: "thr_9", deepLink: null },
      { kind: "open_marginalia_sheet", documentId: "doc_1", commentId: "cmt_7" },
      { kind: "dispatch_selection", documentId: "doc_1", quote: "Key passage" },
      { kind: "copy_text", text: "inkade://doc/doc_1" },
      { kind: "open_external_url", url: "https://inkade.app" },
    ];

    for (const msg of validMessages) {
      expect(dispatchMobileCanvasToHostMessage(msg, handlers)).not.toBeNull();
    }

    expect(received).toEqual([
      "ready:doc_1",
      "save:doc_1:v3",
      "sel:article",
      "trigger_open:wikilink:Spec",
      "trigger_close",
      "toc:1",
      "scroll:down:120",
      "progress:0.5",
      "dirty:true",
      "wiki:Architecture",
      "ade:thr_9",
      "marg:cmt_7",
      "quote:Key passage",
      "copy:inkade://doc/doc_1",
      "ext:https://inkade.app",
    ]);

    // Unsafe or malformed messages are strictly dropped without firing handlers
    const countBefore = received.length;
    expect(
      dispatchMobileCanvasToHostMessage(
        { kind: "open_external_url", url: "javascript:alert(1)" },
        handlers,
      ),
    ).toBeNull();
    expect(
      dispatchMobileCanvasToHostMessage(
        JSON.stringify({ kind: "open_external_url", url: "data:text/html,<h1>x</h1>" }),
        handlers,
      ),
    ).toBeNull();
    expect(dispatchMobileCanvasToHostMessage("{not-json", handlers)).toBeNull();
    expect(dispatchMobileCanvasToHostMessage({ kind: "unknown_event" }, handlers)).toBeNull();
    expect(received.length).toBe(countBefore);
  });
});

describe("Document detail screen helpers (wikilinks, reader chrome, sync status, quick summary)", () => {
  test("resolves workspace wikilinks by id, slug, case-insensitive title, anchor, and alias", () => {
    const docs: readonly DocumentSummary[] = [
      {
        ...makeSampleDocument({
          id: asDocumentId("doc_arch"),
          title: "Architecture Spec",
          slug: "architecture-spec",
        }),
      },
      {
        ...makeSampleDocument({
          id: asDocumentId("doc_untitled"),
          title: "",
          slug: "untitled-note",
          excerpt: "Fallback First Line",
        }),
      },
    ];

    expect(findMobileWorkspaceDocByTarget(docs, "doc_arch")?.id).toBe(asDocumentId("doc_arch"));
    expect(findMobileWorkspaceDocByTarget(docs, "architecture-spec")?.id).toBe(
      asDocumentId("doc_arch"),
    );
    expect(findMobileWorkspaceDocByTarget(docs, "ARCHITECTURE SPEC#Overview|Arch")?.id).toBe(
      asDocumentId("doc_arch"),
    );
    expect(findMobileWorkspaceDocByTarget(docs, "Fallback First Line")?.id).toBe(
      asDocumentId("doc_untitled"),
    );
    expect(findMobileWorkspaceDocByTarget(docs, "Nonexistent Doc")).toBeUndefined();
  });

  test("auto-hides reader chrome only in read mode past threshold and resolves sync status priority", () => {
    expect(shouldHideReaderChrome("down", READER_CHROME_HIDE_SCROLL_Y + 1, "read")).toBe(true);
    expect(shouldHideReaderChrome("down", READER_CHROME_HIDE_SCROLL_Y, "read")).toBe(false);
    expect(shouldHideReaderChrome("up", 200, "read")).toBe(false);
    expect(shouldHideReaderChrome("down", 200, "edit")).toBe(false);

    expect(
      resolveDocumentHeaderSyncStatus({
        isDirty: true,
        isSaving: false,
        isOnline: true,
        conflictCount: 1,
      }).status,
    ).toBe("conflicts");

    expect(
      resolveDocumentHeaderSyncStatus({
        isDirty: true,
        isSaving: false,
        isOnline: false,
      }),
    ).toEqual({ status: "syncing", labelKey: "mobile.doc.saving" });

    expect(
      resolveDocumentHeaderSyncStatus({
        isDirty: false,
        isSaving: false,
        isOnline: false,
      }),
    ).toEqual({ status: "offline", labelKey: "mobile.common.offline" });

    expect(
      resolveDocumentHeaderSyncStatus({
        isDirty: false,
        isSaving: false,
        isOnline: true,
        pendingCount: 2,
      }),
    ).toEqual({ status: "syncing", labelKey: "mobile.common.syncing" });

    expect(
      resolveDocumentHeaderSyncStatus({
        isDirty: false,
        isSaving: false,
        isOnline: true,
        syncPhase: "idle",
      }),
    ).toEqual({ status: "synced", labelKey: "mobile.doc.saved" });

    // Document-scoped status overrides global conflictCount / pendingCount so unrelated docs never pollute header.
    expect(
      resolveDocumentHeaderSyncStatus({
        isDirty: false,
        isSaving: false,
        isOnline: true,
        documentSyncStatus: "synced",
        conflictCount: 3,
        pendingCount: 5,
      }),
    ).toEqual({ status: "synced", labelKey: "mobile.doc.saved" });

    expect(
      resolveDocumentHeaderSyncStatus({
        isDirty: false,
        isSaving: false,
        isOnline: true,
        documentSyncStatus: "conflict",
        conflictCount: 0,
      }),
    ).toEqual({ status: "conflicts", labelKey: "mobile.common.conflicts" });
  });

  test("extracts quick summary prioritizing properties.summary, sourceMeta.summary, then non-duplicate excerpt", () => {
    const withProp = makeSampleDocument({
      properties: { summary: "Concise AI summary of the spec." },
    });
    expect(extractDocumentQuickSummary(withProp)).toBe("Concise AI summary of the spec.");

    const withSource = makeSampleDocument({
      properties: null,
      sourceMeta: { summary: "Clipped article TL;DR summary." },
    });
    expect(extractDocumentQuickSummary(withSource)).toBe("Clipped article TL;DR summary.");

    const duplicateExcerpt = makeSampleDocument({
      title: "Short Title",
      excerpt: "Short Title",
      contentMarkdown: "",
    });
    expect(extractDocumentQuickSummary(duplicateExcerpt)).toBeNull();
    expect(resolveKeyboardStickyView()).toBeNull();
  });

  test("routes session_token_rotated ack and embeds mode + sourceUrl into document_update", () => {
    const events: string[] = [];
    const rotated = dispatchMobileCanvasToHostMessage(
      JSON.stringify({
        kind: "session_token_rotated",
        requestId: "rot_42",
        ok: true,
        protocolVersion: 2,
      }),
      {
        onSessionTokenRotated: (ack) => events.push(`${ack.requestId}:${ack.ok}`),
      },
    );
    expect(rotated?.kind).toBe("session_token_rotated");
    expect(events).toEqual(["rot_42:true"]);

    const doc = makeSampleDocument({
      id: asDocumentId("doc_clip_9"),
      kind: "clip",
      sourceUrl: "https://inkade.dev/clip",
    });
    const updateMsg = toMobileCanvasDocumentUpdateMessage({
      document: doc,
      mode: "read",
    });
    expect(updateMsg.mode).toBe("read");
    expect(updateMsg.sourceUrl).toBe("https://inkade.dev/clip");
    expect(parseMobileHostMessage(updateMsg)).toEqual(updateMsg);
  });
});
