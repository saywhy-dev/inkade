import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  type DocumentRecord,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { act, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { createActiveHeadingStore } from "./active-heading-store.ts";
import { getUnsavedNavigationBlocker } from "../shell/workspace-shell-store.ts";
import {
  type DocumentConflictState,
  useDocumentDetailMutations,
} from "./useDocumentDetailMutations.ts";
import { useDocumentDetailState } from "./useDocumentDetailState.ts";
import { useDocumentDraftAndAutosave } from "./useDocumentDraftAndAutosave.ts";

function makeDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return makeTestDoc({
    id: asDocumentId("doc_auto_1"),
    title: "Autosave Doc",
    slug: "autosave-doc",
    contentMarkdown: "initial",
    contentText: "initial",
    excerpt: "initial",
    properties: null,
    ...overrides,
  });
}

const DEFAULT_TYPOGRAPHY: ReaderTypographyPrefs = {
  fontFamily: "sans",
  fontSize: "base",
  measure: "72ch",
  paper: "default",
};

describe("useDocumentDraftAndAutosave single-flight & 409 self-heal", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("serializes consecutive saves without concurrent same-version 409s on slow networks", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeDoc({ version: 1, contentMarkdown: "initial" });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);

    const calls: Array<{
      expectedVersion: number | undefined;
      markdown: string | undefined;
      resolve: (d: DocumentRecord) => void;
      reject: (err: unknown) => void;
    }> = [];
    let serverVersion = 1;

    const client = createTestInkadeClient();
    client.documents.update = async (_id, payload) => {
      if (payload.expectedVersion !== undefined && payload.expectedVersion !== serverVersion) {
        throw new InkadeApiError(409, "VERSION_CONFLICT", "Version conflict");
      }
      return await new Promise<DocumentRecord>((resolve, reject) => {
        calls.push({
          expectedVersion: payload.expectedVersion,
          markdown: payload.contentMarkdown,
          resolve: (next) => {
            serverVersion = next.version;
            resolve(next);
          },
          reject,
        });
      });
    };

    let latestApi: {
      handleImmediateSave: (md: string, ver: number) => void;
      setDraft: (md: string) => void;
      getState: () => { hasConflict: boolean; isDirty: boolean; status: string };
    } | null = null;

    function Harness() {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState("initial");
      const latestDraftRef = useRef("initial");
      const [isDirty, setIsDirty] = useState(false);
      const [autosaveStatus, setAutosaveStatus] = useState<
        "idle" | "saving" | "saved" | "unsaved"
      >("idle");
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const hasConflict = Boolean(conflict);
      const [, setViewModeOverride] = useState<"edit" | "read" | null>(null);
      const [, setEditorMode] = useState<"rich" | "source">("rich");
      const [, setFindOpen] = useState(false);
      const [, setSelectedReaderQuote] = useState<string | null>(null);
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null | {
        readonly batchId: never;
        readonly conflicts: never;
      }>(null);
      const primaryScrollRef = useRef<HTMLDivElement | null>(null);
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const editorRef = useRef(null);
      const editorHostRef = useRef<HTMLDivElement | null>(null);
      const tocJumpLockUntilRef = useRef(0);
      const activeHeadingStore = useRef(createActiveHeadingStore()).current;

      const currentDoc =
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc.id)) ?? doc;

      const mutations = useDocumentDetailMutations({
        t,
        documentId: doc.id,
        doc: currentDoc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      const draftHook = useDocumentDraftAndAutosave({
        documentId: doc.id,
        doc: currentDoc,
        editing: true,
        isReadOnly: false,
        draftMarkdown,
        setDraftMarkdown,
        latestDraftRef,
        isDirty,
        setIsDirty,
        setAutosaveStatus,
        conflict,
        setConflict,
        setViewModeOverride,
        setEditorMode,
        setFindOpen,
        setSelectedReaderQuote,
        setShowAgentDiff,
        primaryScrollRef,
        editorRef,
        editorHostRef,
        activeComments: [],
        readerFont: "sans",
        readerMeasure: "72ch",
        tocJumpLockUntilRef,
        activeHeadingStore,
        saveMutation: mutations.saveMutation,
        autosaveDebounceMs: 0,
      });

      latestApi = {
        handleImmediateSave: draftHook.handleImmediateSave,
        setDraft: (md: string) => {
          latestDraftRef.current = md;
          setDraftMarkdown(md);
          setIsDirty(true);
        },
        getState: () => ({ hasConflict, isDirty, status: autosaveStatus }),
      };
      return <div />;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // Trigger first slow save while serverVersion = 1
      await act(async () => {
        latestApi!.setDraft("edit-1");
        latestApi!.handleImmediateSave("edit-1", 1);
        await Promise.resolve();
      });
      expect(calls.length).toBe(1);
      expect(calls[0]!.expectedVersion).toBe(1);

      // While request 1 is STILL in flight, trigger second save (stale expectedVersion 1)
      await act(async () => {
        latestApi!.setDraft("edit-2");
        latestApi!.handleImmediateSave("edit-2", 1);
        await Promise.resolve();
      });
      // Must NOT fire a second concurrent request while request 1 is in flight!
      expect(calls.length).toBe(1);

      // Resolve request 1 -> server version becomes 2
      await act(async () => {
        calls[0]!.resolve(makeDoc({ version: 2, contentMarkdown: "edit-1" }));
        await Promise.resolve();
        await Promise.resolve();
      });

      // Follow-up request must now automatically fire with expectedVersion: 2
      expect(calls.length).toBe(2);
      expect(calls[1]!.expectedVersion).toBe(2);
      expect(calls[1]!.markdown).toBe("edit-2");

      await act(async () => {
        calls[1]!.resolve(makeDoc({ version: 3, contentMarkdown: "edit-2" }));
        await Promise.resolve();
      });

      expect(latestApi!.getState().hasConflict).toBe(false);
      expect(latestApi!.getState().isDirty).toBe(false);
      expect(latestApi!.getState().status).toBe("saved");
    } finally {
      await handle.unmount();
    }
  });

  it("silently aligns version when 409 occurs and server body matches submitted markdown", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeDoc({ version: 1, contentMarkdown: "initial" });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);

    const client = createTestInkadeClient();
    client.documents.update = () =>
      Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "Version conflict"));
    client.documents.get = () =>
      Promise.resolve(makeDoc({ version: 5, contentMarkdown: "same-content" }));

    let api: {
      saveAsync: () => Promise<DocumentRecord>;
      getConflict: () => boolean;
      getStatus: () => string;
    } | null = null;

    function Harness() {
      const { t } = useInkadeTranslation();
      const latestDraftRef = useRef("same-content");
      const [isDirty, setIsDirty] = useState(true);
      const [autosaveStatus, setAutosaveStatus] = useState<
        "idle" | "saving" | "saved" | "unsaved"
      >("unsaved");
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const hasConflict = Boolean(conflict);
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null>(null);
      const primaryContentRef = useRef<HTMLDivElement | null>(null);

      const mutations = useDocumentDetailMutations({
        t,
        documentId: doc.id,
        doc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      api = {
        saveAsync: () =>
          mutations.saveMutation.mutateAsync({
            targetDocId: doc.id,
            markdown: "same-content",
            expectedVersion: 1,
            silent: true,
          }),
        getConflict: () => hasConflict || isDirty,
        getStatus: () => autosaveStatus,
      };
      return <div />;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      let healedVersion: number | undefined;
      await act(async () => {
        const healed = await api!.saveAsync();
        healedVersion = healed.version;
      });

      expect(healedVersion).toBe(5);
      expect(api!.getConflict()).toBe(false);
      expect(api!.getStatus()).toBe("saved");
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc.id))?.version,
      ).toBe(5);
    } finally {
      await handle.unmount();
    }
  });

  it("never advances latestAckVersion or overwrites agent edits when external version bumps while dirty", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docV1 = makeDoc({ version: 1, contentMarkdown: "initial" });
    const docV2Agent = makeDoc({
      version: 2,
      contentMarkdown: "agent edit",
      unreadAgentUpdate: true,
      lastEditedByType: "agent",
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(docV1.id), docV1);

    const updateCalls: Array<{ expectedVersion: number | undefined; markdown: string | undefined }> =
      [];
    const client = createTestInkadeClient();
    client.documents.update = (_id, payload) => {
      updateCalls.push({
        expectedVersion: payload.expectedVersion,
        markdown: payload.contentMarkdown,
      });
      return Promise.resolve(
        makeDoc({
          version: (payload.expectedVersion ?? 2) + 1,
          contentMarkdown: payload.contentMarkdown ?? "",
        }),
      );
    };

    let api: {
      setDoc: (next: DocumentRecord) => void;
      setDraft: (md: string) => void;
      handleImmediateSave: (md: string, ver: number) => void;
      getState: () => {
        hasConflict: boolean;
        conflictVersion: number | null;
        isDirty: boolean;
        draftMarkdown: string;
        status: string;
      };
    } | null = null;

    function Harness() {
      const { t } = useInkadeTranslation();
      const [currentDoc, setCurrentDoc] = useState<DocumentRecord>(docV1);
      const [draftMarkdown, setDraftMarkdown] = useState("initial");
      const latestDraftRef = useRef("initial");
      const [isDirty, setIsDirty] = useState(false);
      const [autosaveStatus, setAutosaveStatus] = useState<
        "idle" | "saving" | "saved" | "unsaved"
      >("idle");
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const hasConflict = Boolean(conflict);
      const conflictServerDoc = conflict?.serverDoc ?? null;
      const [, setViewModeOverride] = useState<"edit" | "read" | null>(null);
      const [, setEditorMode] = useState<"rich" | "source">("rich");
      const [, setFindOpen] = useState(false);
      const [, setSelectedReaderQuote] = useState<string | null>(null);
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null>(null);
      const primaryScrollRef = useRef<HTMLDivElement | null>(null);
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const editorRef = useRef(null);
      const editorHostRef = useRef<HTMLDivElement | null>(null);
      const tocJumpLockUntilRef = useRef(0);
      const activeHeadingStore = useRef(createActiveHeadingStore()).current;
      const onSaveAckRef = useRef<((updated: DocumentRecord) => void) | null>(null);

      const mutations = useDocumentDetailMutations({
        t,
        documentId: docV1.id,
        doc: currentDoc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        onSaveSuccess: (updated) => onSaveAckRef.current?.(updated),
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      const draftHook = useDocumentDraftAndAutosave({
        documentId: docV1.id,
        doc: currentDoc,
        editing: true,
        isReadOnly: false,
        draftMarkdown,
        setDraftMarkdown,
        latestDraftRef,
        isDirty,
        setIsDirty,
        setAutosaveStatus,
        conflict,
        setConflict,
        setViewModeOverride,
        setEditorMode,
        setFindOpen,
        setSelectedReaderQuote,
        setShowAgentDiff,
        primaryScrollRef,
        editorRef,
        editorHostRef,
        activeComments: [],
        readerFont: "sans",
        readerMeasure: "72ch",
        tocJumpLockUntilRef,
        activeHeadingStore,
        saveMutation: mutations.saveMutation,
        onSaveAckRef,
        autosaveDebounceMs: 0,
      });

      api = {
        setDoc: (next) => {
          queryClient.setQueryData(inkadeQueryKeys.document(next.id), next);
          setCurrentDoc(next);
        },
        setDraft: (md) => {
          latestDraftRef.current = md;
          setDraftMarkdown(md);
          setIsDirty(true);
        },
        handleImmediateSave: draftHook.handleImmediateSave,
        getState: () => ({
          hasConflict,
          conflictVersion: conflictServerDoc?.version ?? null,
          isDirty,
          draftMarkdown,
          status: autosaveStatus,
        }),
      };
      return <div />;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // Human edits locally while at v1
      act(() => {
        api!.setDraft("human dirty edit");
      });

      // External SSE/refetch pushes v2 from Agent while human is dirty
      await act(async () => {
        api!.setDoc(docV2Agent);
        await Promise.resolve();
      });

      expect(api!.getState().hasConflict).toBe(true);
      expect(api!.getState().conflictVersion).toBe(2);
      expect(api!.getState().status).toBe("unsaved");
      expect(api!.getState().draftMarkdown).toBe("human dirty edit");

      // Drain 0ms debounce tick: must NOT send expectedVersion: 2 overwrite
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(updateCalls).toHaveLength(0);

      // Explicit conflict resolution ("Keep Mine") passes conflictServerDoc.version (2) and succeeds
      await act(async () => {
        api!.handleImmediateSave("human dirty edit", 2);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(updateCalls).toEqual([{ expectedVersion: 2, markdown: "human dirty edit" }]);
      expect(api!.getState().hasConflict).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  it("keeps unreadAgentUpdate pending until explicit mark-read instead of silently clearing it", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeDoc({
      version: 2,
      contentMarkdown: "agent edit",
      unreadAgentUpdate: true,
      lastEditedByType: "agent",
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: doc.id, limit: 200 }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.revisions(doc.id), []);
    queryClient.setQueryData(inkadeQueryKeys.templates("article"), []);
    queryClient.setQueryData(inkadeQueryKeys.pdfAssetByDocument(doc.id), null);
    queryClient.setQueryData(
      inkadeQueryKeys.threadBindings({ targetType: "document", targetId: doc.id }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({
        entityType: "document",
        scopeType: "space",
        scopeId: doc.spaceId,
      }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);

    let silentAckCalls = 0;
    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (
        url.includes("/bindings") ||
        url.includes("/comments") ||
        url.includes("/bridge-sessions")
      ) {
        return Promise.resolve(
          new Response(JSON.stringify({ bindings: [], threads: [], sessions: [] }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    client.documents.markAgentUpdateRead = () => {
      silentAckCalls += 1;
      return Promise.resolve({ ...doc, unreadAgentUpdate: false });
    };

    let controls: {
      setDirty: (next: boolean) => void;
      setConflict: (next: boolean) => void;
      markRead: () => void;
    } | null = null;

    function StateHarness() {
      const state = useDocumentDetailState({
        documentId: doc.id,
        spaces: [],
        workspaceDocs: [],
      });
      controls = {
        setDirty: state.draft.setIsDirty,
        setConflict: (next: boolean) => state.review.setConflict(next ? { serverDoc: null } : null),
        markRead: () => state.review.markAgentReadMutation.mutate(),
      };
      return <div />;
    }

    const handle = await renderWithApp(<StateHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // Dirty / conflict state transitions and timer ticks must never auto-acknowledge.
      act(() => {
        controls!.setDirty(true);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(silentAckCalls).toBe(0);

      act(() => {
        controls!.setDirty(false);
        controls!.setConflict(true);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(silentAckCalls).toBe(0);

      act(() => {
        controls!.setConflict(false);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(silentAckCalls).toBe(0);

      // Only an explicit mark-read / rollback action clears the unread review flag.
      act(() => {
        controls!.markRead();
      });
      await waitForCondition(() => silentAckCalls === 1, {
        label: "explicit mark-read clears unreadAgentUpdate",
      });
      expect(silentAckCalls).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("handleSaveForLeave returns false immediately when hasConflict is true or when server returns 409", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeDoc({ id: asDocumentId("doc_leave_409"), version: 2, contentMarkdown: "v2" });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);

    let updateCalls = 0;
    const client = createTestInkadeClient();
    client.documents.update = () => {
      updateCalls += 1;
      return Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "Version mismatch"));
    };
    client.documents.get = () =>
      Promise.resolve(makeDoc({ id: doc.id, version: 3, contentMarkdown: "server-diverged" }));

    let setDirtyState!: (next: boolean) => void;
    let setConflictState!: (next: boolean) => void;
    let setDraftText!: (next: string) => void;

    function LeaveHarness() {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState("v2");
      const latestDraftRef = useRef("v2");
      const [isDirty, setIsDirty] = useState(true);
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("unsaved");
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setViewModeOverride] = useState<"edit" | "read" | null>(null);
      const [, setEditorMode] = useState<"rich" | "source">("rich");
      const [, setFindOpen] = useState(false);
      const [, setSelectedReaderQuote] = useState<string | null>(null);
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null>(null);
      const primaryScrollRef = useRef<HTMLDivElement | null>(null);
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const editorRef = useRef(null);
      const editorHostRef = useRef<HTMLDivElement | null>(null);
      const tocJumpLockUntilRef = useRef(0);
      const activeHeadingStore = useRef(createActiveHeadingStore()).current;

      setDirtyState = setIsDirty;
      setConflictState = (next: boolean) => setConflict(next ? { serverDoc: null } : null);
      setDraftText = (next: string) => {
        latestDraftRef.current = next;
        setDraftMarkdown(next);
      };

      const mutations = useDocumentDetailMutations({
        t,
        documentId: doc.id,
        doc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      useDocumentDraftAndAutosave({
        documentId: doc.id,
        doc,
        editing: true,
        isReadOnly: false,
        draftMarkdown,
        setDraftMarkdown,
        latestDraftRef,
        isDirty,
        setIsDirty,
        setAutosaveStatus,
        conflict,
        setConflict,
        setViewModeOverride,
        setEditorMode,
        setFindOpen,
        setSelectedReaderQuote,
        setShowAgentDiff,
        primaryScrollRef,
        editorRef,
        editorHostRef,
        activeComments: [],
        readerFont: "sans",
        readerMeasure: "72ch",
        tocJumpLockUntilRef,
        activeHeadingStore,
        saveMutation: mutations.saveMutation,
        autosaveDebounceMs: 60_000,
      });

      return <div />;
    }

    const handle = await renderWithApp(<LeaveHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // 1. Live 409 conflict during handleSaveForLeave returns false so navigation stays blocked
      act(() => {
        setDraftText("my-local-diverged-edit");
        setDirtyState(true);
      });
      const saveAndLeave1 = getUnsavedNavigationBlocker().options?.onSaveAndLeave;
      expect(saveAndLeave1).toBeDefined();
      let ok1 = true;
      await act(async () => {
        ok1 = await Promise.resolve(saveAndLeave1!());
      });
      expect(ok1).toBe(false);
      expect(updateCalls).toBe(1);

      // 2. While hasConflict is already true, handleSaveForLeave returns false without issuing another PATCH
      act(() => {
        setConflictState(true);
      });
      const saveAndLeave2 = getUnsavedNavigationBlocker().options?.onSaveAndLeave;
      let ok2 = true;
      await act(async () => {
        ok2 = await Promise.resolve(saveAndLeave2!());
      });
      expect(ok2).toBe(false);
      expect(updateCalls).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("treats server metadata-only version bumps as non-conflicting and converges autosave expectedVersion", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docV1 = makeDoc({ version: 1, contentMarkdown: "initial", tags: [] });
    const docV2MetadataOnly = makeDoc({
      version: 2,
      contentMarkdown: "initial",
      tags: ["tagged"],
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(docV1.id), docV1);

    const updateCalls: Array<{ expectedVersion: number | undefined; markdown: string | undefined }> = [];
    const client = createTestInkadeClient();
    client.documents.update = (_id, payload) => {
      updateCalls.push({
        expectedVersion: payload.expectedVersion,
        markdown: payload.contentMarkdown,
      });
      return Promise.resolve(
        makeDoc({
          version: (payload.expectedVersion ?? 2) + 1,
          contentMarkdown: payload.contentMarkdown ?? "",
          tags: ["tagged"],
        }),
      );
    };

    let api: {
      setDoc: (next: DocumentRecord) => void;
      setDraft: (md: string) => void;
      getState: () => {
        hasConflict: boolean;
        conflictVersion: number | null;
        isDirty: boolean;
        draftMarkdown: string;
        status: string;
      };
    } | null = null;

    function MetadataBumpHarness() {
      const { t } = useInkadeTranslation();
      const [currentDoc, setCurrentDoc] = useState<DocumentRecord>(docV1);
      const [draftMarkdown, setDraftMarkdown] = useState("initial");
      const latestDraftRef = useRef("initial");
      const [isDirty, setIsDirty] = useState(false);
      const [autosaveStatus, setAutosaveStatus] = useState<
        "idle" | "saving" | "saved" | "unsaved"
      >("idle");
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const hasConflict = Boolean(conflict);
      const conflictServerDoc = conflict?.serverDoc ?? null;
      const [, setViewModeOverride] = useState<"edit" | "read" | null>(null);
      const [, setEditorMode] = useState<"rich" | "source">("rich");
      const [, setFindOpen] = useState(false);
      const [, setSelectedReaderQuote] = useState<string | null>(null);
      const [, setShowAgentDiff] = useState(false);
      const [, setUndoBatchConflict] = useState<null>(null);
      const primaryScrollRef = useRef<HTMLDivElement | null>(null);
      const primaryContentRef = useRef<HTMLDivElement | null>(null);
      const editorRef = useRef(null);
      const editorHostRef = useRef<HTMLDivElement | null>(null);
      const tocJumpLockUntilRef = useRef(0);
      const activeHeadingStore = useRef(createActiveHeadingStore()).current;
      const onSaveAckRef = useRef<((updated: DocumentRecord) => void) | null>(null);

      const mutations = useDocumentDetailMutations({
        t,
        documentId: docV1.id,
        doc: currentDoc,
        today: "2026-12-01",
        spaces: [],
        splitDocId: null,
        effectiveTheme: "light",
        typographyPrefs: DEFAULT_TYPOGRAPHY,
        latestDraftRef,
        primaryContentRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
        setShowAgentDiff,
        onSaveSuccess: (updated) => onSaveAckRef.current?.(updated),
        setUndoBatchConflict: setUndoBatchConflict as never,
      });

      useDocumentDraftAndAutosave({
        documentId: docV1.id,
        doc: currentDoc,
        editing: true,
        isReadOnly: false,
        draftMarkdown,
        setDraftMarkdown,
        latestDraftRef,
        isDirty,
        setIsDirty,
        setAutosaveStatus,
        conflict,
        setConflict,
        setViewModeOverride,
        setEditorMode,
        setFindOpen,
        setSelectedReaderQuote,
        setShowAgentDiff,
        primaryScrollRef,
        editorRef,
        editorHostRef,
        activeComments: [],
        readerFont: "sans",
        readerMeasure: "72ch",
        tocJumpLockUntilRef,
        activeHeadingStore,
        saveMutation: mutations.saveMutation,
        onSaveAckRef,
        autosaveDebounceMs: 0,
      });

      api = {
        setDoc: (next) => {
          queryClient.setQueryData(inkadeQueryKeys.document(next.id), next);
          setCurrentDoc(next);
        },
        setDraft: (md) => {
          latestDraftRef.current = md;
          setDraftMarkdown(md);
          setIsDirty(true);
        },
        getState: () => ({
          hasConflict,
          conflictVersion: conflictServerDoc?.version ?? null,
          isDirty,
          draftMarkdown,
          status: autosaveStatus,
        }),
      };
      return <div />;
    }

    const handle = await renderWithApp(<MetadataBumpHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      act(() => {
        api!.setDraft("human dirty body");
      });

      // Tag edit bumps version 1 -> 2 without changing contentMarkdown
      await act(async () => {
        api!.setDoc(docV2MetadataOnly);
        await Promise.resolve();
      });

      expect(api!.getState().hasConflict).toBe(false);
      expect(api!.getState().conflictVersion).toBeNull();
      expect(api!.getState().draftMarkdown).toBe("human dirty body");

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(updateCalls).toEqual([{ expectedVersion: 2, markdown: "human dirty body" }]);
      expect(api!.getState().isDirty).toBe(false);
    } finally {
      await handle.unmount();
    }
  });
});
