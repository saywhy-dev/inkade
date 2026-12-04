import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import { createInkadeClient, InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { createActiveHeadingStore } from "./types.ts";
import { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";
import { useDocumentDraftAndAutosave } from "./useDocumentDraftAndAutosave.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
  });
  const keys = [
    "window",
    "document",
    "navigator",
    "Node",
    "Element",
    "HTMLElement",
    "KeyboardEvent",
    "Event",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const prev: Record<string, unknown> = {};
  for (const k of keys) {
    prev[k] = (globalThis as Record<string, unknown>)[k];
  }
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    KeyboardEvent: dom.window.KeyboardEvent,
    Event: dom.window.Event,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return {
    dom,
    cleanup: () => {
      for (const k of keys) {
        (globalThis as Record<string, unknown>)[k] = prev[k];
      }
      dom.window.close();
    },
  };
}

function makeDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: asDocumentId("doc_auto_1"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    kind: "article",
    title: "Autosave Doc",
    slug: "autosave-doc",
    dailyDate: null,
    contentMarkdown: "initial",
    contentText: "initial",
    excerpt: "initial",
    tags: [],
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

const DEFAULT_TYPOGRAPHY: ReaderTypographyPrefs = {
  fontFamily: "sans",
  fontSize: "base",
  measure: "72ch",
  paper: "default",
};

describe("useDocumentDraftAndAutosave single-flight & 409 self-heal", () => {
  it("serializes consecutive saves without concurrent same-version 409s on slow networks", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      const doc = makeDoc({ version: 1, contentMarkdown: "initial" });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);

      const calls: Array<{
        expectedVersion: number | undefined;
        markdown: string | undefined;
        resolve: (d: DocumentRecord) => void;
        reject: (err: unknown) => void;
      }> = [];
      let serverVersion = 1;

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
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
        const [hasConflict, setHasConflict] = useState(false);
        const [conflictServerDoc, setConflictServerDoc] = useState<DocumentRecord | null>(null);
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
          setHasConflict,
          setConflictServerDoc,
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
          hasConflict,
          setHasConflict,
          conflictServerDoc,
          setConflictServerDoc,
          setViewModeOverride,
          setEditorMode,
          setFindOpen,
          setSelectedReaderQuote,
          setShowAgentDiff,
          primaryScrollRef,
          editorRef,
          editorHostRef,
          activeHighlights: [],
          readerFont: "sans",
          readerMeasure: "72ch",
          tocJumpLockUntilRef,
          activeHeadingStore,
          saveMutation: mutations.saveMutation,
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

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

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
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });

  it("silently aligns version when 409 occurs and server body matches submitted markdown", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      const doc = makeDoc({ version: 1, contentMarkdown: "initial" });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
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
        const [hasConflict, setHasConflict] = useState(false);
        const [, setConflictServerDoc] = useState<DocumentRecord | null>(null);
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
          setHasConflict,
          setConflictServerDoc,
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

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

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
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });
});
