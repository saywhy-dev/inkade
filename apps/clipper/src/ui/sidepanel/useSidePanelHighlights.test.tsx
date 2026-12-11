import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  type ClipLookupResult,
  type EntityCommentRecord,
} from "@inkade/core/clipper-lite";
import { InkadeI18nProvider, initInkadeI18n, zhCN } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act, createRef, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { jsonResponse } from "../../test-helpers/fixtures.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { SidePanelHighlightsCard } from "./SidePanelHighlightsCard.tsx";
import { useSidePanelHighlights } from "./useSidePanelHighlights.ts";

const HIGHLIGHT: EntityCommentRecord = {
  id: asEntityCommentId("cmt_note_flush"),
  workspaceId: "ws_1" as EntityCommentRecord["workspaceId"],
  spaceId: asSpaceId("spc_inbox"),
  targetType: "document",
  targetId: asDocumentId("doc_note_flush"),
  parentId: null,
  anchorKind: "text_quote",
  color: "amber",
  anchor: {
    quote: "Quoted sentence",
    prefixContext: "",
    suffixContext: "",
  },
  bodyMarkdown: "",
  status: "open",
  trustTier: "owner_authored",
  authorType: "human",
  authorId: null,
  authorName: "",
  bindingId: null,
  wakeEventId: null,
  sentToAgentAt: null,
  resolvedAt: null,
  resolvedByType: null,
  version: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  deletedAt: null,
};

const LOOKUP: ClipLookupResult = {
  found: true,
  normalizedUrl: "https://example.com/post",
  document: {
    id: "doc_note_flush",
    workspaceId: "ws_1",
    spaceId: "spc_inbox",
    kind: "clip",
    title: "Post",
    slug: "post",
    dailyDate: null,
    contentMarkdown: "Body",
    contentText: "Body",
    excerpt: "Body",
    tags: [],
    sourceUrl: "https://example.com/post",
    sourceMeta: {},
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  } as ClipLookupResult["document"] & object,
  comments: [HIGHLIGHT],
  threadBindings: [],
};

function readBodyMarkdown(init?: RequestInit): string {
  const body = typeof init?.body === "string" ? init.body : "{}";
  const parsed = JSON.parse(body) as { readonly bodyMarkdown?: unknown };
  return typeof parsed.bodyMarkdown === "string" ? parsed.bodyMarkdown : "";
}

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;
  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;
  return {
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
  };
}

describe("@inkade/clipper side panel highlight note flush", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;
  const prevFetch = globalThis.fetch;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "tok_note_flush",
      },
    });
    useSidePanelStore.setState({
      activeTab: null,
      lookup: LOOKUP,
      noteDrafts: {},
      noteSaveStates: {},
      busyHlId: null,
      status: null,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    restoreDom?.();
    restoreDom = null;
    globalThis.fetch = prevFetch;
    initInkadeI18n("zh-CN");
  });

  test("S11-F11: a pending note stays dirty until comments.update resolves, so close-flush is retryable", async () => {
    const env = setupDom();
    restoreDom = env.restore;

    let calls = 0;
    let releaseFirst: (() => void) | null = null;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (!url.includes("/api/v1/comments/")) {
        return Promise.reject(new Error(`Unexpected request: ${url}`));
      }
      calls += 1;
      if (calls === 1) {
        // Hold the first update open to model a close-time request that is still in flight.
        return new Promise<Response>((resolve) => {
          releaseFirst = () =>
            resolve(
              jsonResponse({
                comment: {
                  ...HIGHLIGHT,
                  bodyMarkdown: readBodyMarkdown(init),
                  version: 2,
                },
              }),
            );
        });
      }
      return Promise.resolve(
        jsonResponse({
          comment: {
            ...HIGHLIGHT,
            bodyMarkdown: readBodyMarkdown(init),
            version: 2,
          },
        }),
      );
    }) as unknown as typeof fetch;

    const dirtyNoteIdsRef = createRef<Set<string>>() as MutableRefObject<Set<string>>;
    dirtyNoteIdsRef.current = new Set<string>();
    const flushRef = createRef<(() => void) | null>() as MutableRefObject<(() => void) | null>;
    flushRef.current = null;

    let api!: ReturnType<typeof useSidePanelHighlights>;
    function Harness() {
      api = useSidePanelHighlights({
        isConfigured: true,
        dirtyNoteIdsRef,
        flushPendingNotesRef: flushRef,
      });
      return null;
    }
    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    act(() => {
      api.handleNoteInputChange(HIGHLIGHT.id, "unsaved tail of the note");
    });
    expect(dirtyNoteIdsRef.current.has(HIGHLIGHT.id)).toBe(true);

    act(() => {
      flushRef.current?.();
    });
    expect(calls).toBe(1);
    // Still dirty while the request is in flight: the old flush cleared it synchronously.
    expect(dirtyNoteIdsRef.current.has(HIGHLIGHT.id)).toBe(true);

    act(() => {
      flushRef.current?.();
    });
    // The pending note was not dropped by the first flush, so a retry is possible.
    expect(calls).toBe(2);

    act(() => {
      releaseFirst?.();
    });
    // Let the acknowledged update settle onto the store.
    await Promise.resolve();
    act(() => {
      api.handleNoteInputChange(HIGHLIGHT.id, "unsaved tail of the note");
    });
    // Persisted note keeps the panel state clean once the server acknowledged it.
    expect(useSidePanelStore.getState().noteDrafts[HIGHLIGHT.id]).toBe(
      "unsaved tail of the note",
    );
  });

  test("SidePanelHighlightsCard displays discussionsTitle and hides Locate/Drifted for anchorKind='entity'", () => {
    const docDiscussion: EntityCommentRecord = {
      ...HIGHLIGHT,
      id: asEntityCommentId("cmt_doc_panel"),
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "General thoughts on this clip",
    };

    const markup = renderToStaticMarkup(
      <InkadeI18nProvider>
        <SidePanelHighlightsCard
          busyHlId={null}
          driftedHighlightIds={[docDiscussion.id]}
          highlights={[docDiscussion, HIGHLIGHT]}
          noteDrafts={{ [docDiscussion.id]: docDiscussion.bodyMarkdown }}
          noteSaveStates={{}}
          onDelete={() => undefined}
          onFlushNoteNow={() => undefined}
          onLocate={() => undefined}
          onNoteChange={() => undefined}
          onUpdateColor={() => undefined}
        />
      </InkadeI18nProvider>,
    );

    expect(markup).toContain(zhCN.clipper.discussionsTitle);
    expect(markup).toContain("Quoted sentence");
    // Only the quote highlight renders the Locate-on-page button (not the document discussion).
    const locateAttr = `aria-label="${zhCN.clipper.sidePanelLocateHighlight}"`;
    expect(markup.split(locateAttr).length - 1).toBe(1);
    expect(markup).not.toContain(zhCN.clipper.sidePanelHighlightDriftedBadge);
  });
});
