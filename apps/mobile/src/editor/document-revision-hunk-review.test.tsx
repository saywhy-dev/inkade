import {
  asDocumentId,
  asRevisionId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type DocumentRevision,
} from "@inkade/core";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { act, useState } from "react";
import { useAppStore } from "../store/app-store.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

let DocumentRevisionsSheet: typeof import("./DocumentRevisionsSheet.tsx").DocumentRevisionsSheet;
let activeScreen: RenderedMobileScreen | null = null;

const DOC_ID = asDocumentId("doc_mob_hunk_1");
const DOC_OUTLINE_ID = asDocumentId("doc_mob_hunk_outline");
const DOC_OTHER_ID = asDocumentId("doc_mob_hunk_2");
const SPACE_ID = asSpaceId("spc_mob_hunk");
const WS_ID = asWorkspaceId("ws_mob_hunk");
const ISO = "2026-12-19T00:00:00.000Z";

function makeDoc(overrides?: Partial<DocumentRecord>): DocumentRecord {
  const base = {
    id: DOC_ID,
    workspaceId: WS_ID,
    spaceId: SPACE_ID,
    kind: "article" as const,
    title: "Mobile Hunk Doc",
    slug: "mobile-hunk-doc",
    dailyDate: null,
    excerpt: "",
    contentMarkdown: [
      "# Title",
      "",
      "Para 1 updated.",
      "",
      "Keep middle.",
      "",
      "Para 2 updated.",
      "",
      "Keep tail.",
      "",
      "Para 3 updated.",
    ].join("\n"),
    contentText: "",
    version: 5,
    tags: [],
    properties: {},
    pinned: false,
    trashedAt: null,
    visibility: "user" as const,
    trustTier: "human" as const,
    unreadAgentUpdate: false,
    lastEditedByType: "human" as const,
    createdAt: ISO,
    updatedAt: ISO,
    ...overrides,
  };
  return base as DocumentRecord;
}

const OLD_MARKDOWN = [
  "# Title",
  "",
  "Para 1 original.",
  "",
  "Keep middle.",
  "",
  "Para 2 original.",
  "",
  "Keep tail.",
  "",
  "Para 3 original.",
].join("\n");

const REVISIONS: readonly DocumentRevision[] = [
  {
    id: asRevisionId("rev_mob_v2"),
    documentId: DOC_ID,
    version: 2,
    contentMarkdown: OLD_MARKDOWN,
    changeSummary: "Initial draft",
    actorType: "human",
    actorId: null,
    createdAt: ISO,
    batchId: null,
  },
  {
    id: asRevisionId("rev_mob_v3"),
    documentId: DOC_ID,
    version: 3,
    contentMarkdown: OLD_MARKDOWN.replace("Para 1 original.", "Para 1 v3."),
    changeSummary: "Second draft",
    actorType: "human",
    actorId: null,
    createdAt: ISO,
    batchId: null,
  },
];

function makeClient(options: {
  readonly revisions?: readonly DocumentRevision[];
  readonly patchStatus?: number;
  readonly patchCalls: Array<Record<string, unknown>>;
  readonly currentDoc: DocumentRecord;
}) {
  const fetchFn: FetchLike = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/revisions/diff")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            fromVersion: 2,
            toVersion: 5,
            diff: { additions: 3, deletions: 3, hunks: [], unifiedPatch: "" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (url.includes("/revisions")) {
      return Promise.resolve(
        new Response(JSON.stringify({ revisions: options.revisions ?? REVISIONS }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    if (init?.method === "PATCH") {
      const parsed =
        typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      options.patchCalls.push(parsed);
      if (options.patchStatus && options.patchStatus >= 400) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "VERSION_CONFLICT", message: "Version mismatch" },
            }),
            { status: options.patchStatus, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            document: {
              ...options.currentDoc,
              version: options.currentDoc.version + 1,
              contentMarkdown:
                typeof parsed.contentMarkdown === "string"
                  ? parsed.contentMarkdown
                  : options.currentDoc.contentMarkdown,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
  };
  return createInkadeClient({ baseUrl: "http://inkade.test", fetch: fetchFn });
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  DocumentRevisionsSheet = (await import("./DocumentRevisionsSheet.tsx")).DocumentRevisionsSheet;
});

afterEach(async () => {
  if (activeScreen) {
    const screen = activeScreen;
    activeScreen = null;
    await screen.unmount();
  }
  const state = useAppStore.getState();
  for (const toast of state.toasts) {
    state.dismissToast(toast.id);
  }
});

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
}

describe("Mobile DocumentRevisionsSheet selective hunk review", () => {
  test("reverts only one of three hunks via documents.update with expectedVersion and keeps apply disabled when zero reverted", async () => {
    const patchCalls: Array<Record<string, unknown>> = [];
    const doc = makeDoc();
    let closedCount = 0;
    const restoredDocs: DocumentRecord[] = [];
    const client = makeClient({ patchCalls, currentDoc: doc });

    activeScreen = await renderMobileScreen(
      <InkadeSdkProvider client={client}>
        <DocumentRevisionsSheet
          visible
          document={doc}
          onRestored={(updated) => restoredDocs.push(updated)}
          onClose={() => {
            closedCount += 1;
          }}
        />
      </InkadeSdkProvider>,
      { connected: true, isOnline: true, locale: "en-US" },
    );
    await flushUi();

    await activeScreen.press(activeScreen.getByTestId("doc-revision-row-v2"));
    await flushUi();

    expect(activeScreen.queryByTestId("doc-revision-hunk-list")).toBeTruthy();
    expect(activeScreen.queryByTestId("doc-revision-hunk-hunk-1")).toBeTruthy();
    expect(activeScreen.queryByTestId("doc-revision-hunk-hunk-2")).toBeTruthy();
    expect(activeScreen.queryByTestId("doc-revision-hunk-hunk-3")).toBeTruthy();

    // All hunks start kept -> pressing Apply does nothing.
    await activeScreen.press(activeScreen.getByTestId("doc-revision-apply-hunks-btn"));
    await flushUi();
    expect(patchCalls).toHaveLength(0);

    // Revert only hunk-2 and apply.
    await activeScreen.press(activeScreen.getByTestId("doc-revision-hunk-revert-hunk-2"));
    await flushUi();
    expect(activeScreen.getByTestId("doc-revision-hunk-reverted-count").textContent).toContain("1");

    await activeScreen.press(activeScreen.getByTestId("doc-revision-apply-hunks-btn"));
    await flushUi();

    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0]?.expectedVersion).toBe(5);
    expect(patchCalls[0]?.contentMarkdown).toBe(
      [
        "# Title",
        "",
        "Para 1 updated.",
        "",
        "Keep middle.",
        "",
        "Para 2 original.",
        "",
        "Keep tail.",
        "",
        "Para 3 updated.",
      ].join("\n"),
    );
    expect(restoredDocs).toHaveLength(1);
    expect(closedCount).toBe(1);
  });

  test("keeps sheet open and preserves hunk selections on 409 VERSION_CONFLICT", async () => {
    const patchCalls: Array<Record<string, unknown>> = [];
    const doc = makeDoc();
    let closedCount = 0;
    const client = makeClient({ patchCalls, patchStatus: 409, currentDoc: doc });

    activeScreen = await renderMobileScreen(
      <InkadeSdkProvider client={client}>
        <DocumentRevisionsSheet
          visible
          document={doc}
          onClose={() => {
            closedCount += 1;
          }}
        />
      </InkadeSdkProvider>,
      { connected: true, isOnline: true, locale: "en-US" },
    );
    await flushUi();

    await activeScreen.press(activeScreen.getByTestId("doc-revision-row-v2"));
    await flushUi();
    await activeScreen.press(activeScreen.getByTestId("doc-revision-hunk-revert-hunk-2"));
    await flushUi();
    await activeScreen.press(activeScreen.getByTestId("doc-revision-apply-hunks-btn"));
    await flushUi();

    expect(patchCalls).toHaveLength(1);
    expect(closedCount).toBe(0);
    expect(activeScreen.queryByTestId("doc-revision-hunk-list")).toBeTruthy();
    expect(activeScreen.getByTestId("doc-revision-hunk-reverted-count").textContent).toContain("1");
    expect(useAppStore.getState().toasts.at(-1)?.tone).toBe("warning");
  });

  test("resets hunk decisions when switching revision or document and hides hunk controls for outlines", async () => {
    const patchCalls: Array<Record<string, unknown>> = [];
    const doc = makeDoc();
    const otherDoc = makeDoc({ id: DOC_OTHER_ID, version: 5 });
    const client = makeClient({ patchCalls, currentDoc: doc });
    let switchDoc: ((next: DocumentRecord) => void) | null = null;
    function SwitchDocHost() {
      const [current, setCurrent] = useState(doc);
      switchDoc = setCurrent;
      return (
        <InkadeSdkProvider client={client}>
          <DocumentRevisionsSheet visible document={current} onClose={() => undefined} />
        </InkadeSdkProvider>
      );
    }

    activeScreen = await renderMobileScreen(<SwitchDocHost />, {
      connected: true,
      isOnline: true,
      locale: "en-US",
    });
    await flushUi();

    await activeScreen.press(activeScreen.getByTestId("doc-revision-row-v2"));
    await flushUi();
    await activeScreen.press(activeScreen.getByTestId("doc-revision-hunk-revert-hunk-2"));
    await flushUi();
    expect(activeScreen.getByTestId("doc-revision-hunk-reverted-count").textContent).toContain("1");

    // External version bump of the same document resets hunk decisions to avoid index drift.
    await act(async () => {
      switchDoc?.({ ...doc, version: 6 });
      await Promise.resolve();
    });
    await flushUi();
    expect(activeScreen.getByTestId("doc-revision-hunk-reverted-count").textContent).toContain("0");

    // Re-select revert, then verify switching revision resets reverted count to 0.
    await activeScreen.press(activeScreen.getByTestId("doc-revision-hunk-revert-hunk-2"));
    await flushUi();
    expect(activeScreen.getByTestId("doc-revision-hunk-reverted-count").textContent).toContain("1");

    await activeScreen.press(activeScreen.getByTestId("doc-revision-row-v3"));
    await flushUi();
    expect(activeScreen.getByTestId("doc-revision-hunk-reverted-count").textContent).toContain("0");

    // Switching document resets selected revision & decisions.
    await act(async () => {
      switchDoc?.(otherDoc);
      await Promise.resolve();
    });
    await flushUi();
    expect(activeScreen.queryByTestId("doc-revision-hunk-list")).toBeNull();

    // Outline documents never render hunk review controls.
    const outlineDoc = makeDoc({ id: DOC_OUTLINE_ID, kind: "outline", version: 5 });
    const firstRev = REVISIONS[0];
    if (!firstRev) throw new Error("missing fixture revision");
    const outlineClient = makeClient({
      patchCalls,
      currentDoc: outlineDoc,
      revisions: [{ ...firstRev, documentId: DOC_OUTLINE_ID }],
    });
    await activeScreen.unmount();
    activeScreen = await renderMobileScreen(
      <InkadeSdkProvider client={outlineClient}>
        <DocumentRevisionsSheet visible document={outlineDoc} onClose={() => undefined} />
      </InkadeSdkProvider>,
      { connected: true, isOnline: true, locale: "en-US" },
    );
    await flushUi();
    await activeScreen.press(activeScreen.getByTestId("doc-revision-row-v2"));
    await flushUi();
    expect(activeScreen.queryByTestId("doc-revision-hunk-list")).toBeNull();
    expect(activeScreen.queryByTestId("doc-revision-restore-btn")).toBeTruthy();
  });

  test("warns and requires confirmation with expectedVersion before restoring, and refreshes instead of overwriting on applyHunks conflict", async () => {
    const doc = makeDoc({ version: 5 });
    const restoreBodies: Array<Record<string, unknown>> = [];
    const patchBodies: Array<Record<string, unknown>> = [];
    const latestRemoteDoc: DocumentRecord = {
      ...doc,
      version: 7,
      contentMarkdown: "# Title\n\nRemote concurrent edit on v7.",
    };
    const conflictFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/revisions/") && url.includes("/restore")) {
        const parsed =
          typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        restoreBodies.push(parsed);
        return Promise.resolve(
          new Response(JSON.stringify({ document: { ...doc, version: 8 } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (init?.method === "PATCH") {
        const parsed =
          typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        patchBodies.push(parsed);
        return Promise.resolve(
          new Response(JSON.stringify({ document: { ...latestRemoteDoc, version: 8 } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/revisions")) {
        return Promise.resolve(
          new Response(JSON.stringify({ revisions: REVISIONS }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes(`/api/v1/documents/${doc.id}`) && (!init?.method || init.method === "GET")) {
        return Promise.resolve(
          new Response(JSON.stringify({ document: latestRemoteDoc }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    };
    const conflictClient = createInkadeClient({ baseUrl: "http://inkade.test", fetch: conflictFetch });
    const refreshedDocs: DocumentRecord[] = [];
    activeScreen = await renderMobileScreen(
      <InkadeSdkProvider client={conflictClient}>
        <DocumentRevisionsSheet
          visible
          document={doc}
          onRestored={(updated) => refreshedDocs.push(updated)}
          onClose={() => undefined}
        />
      </InkadeSdkProvider>,
      { connected: true, isOnline: true, locale: "en-US" },
    );
    await flushUi();
    await activeScreen.press(activeScreen.getByTestId("doc-revision-row-v2"));
    await flushUi();

    // 1. applyHunks detects v7 > v5 and refreshes to v7 instead of blindly PATCHing stale v5 text.
    await activeScreen.press(activeScreen.getByTestId("doc-revision-hunk-revert-hunk-2"));
    await flushUi();
    await activeScreen.press(activeScreen.getByTestId("doc-revision-apply-hunks-btn"));
    await flushUi();
    expect(patchBodies).toHaveLength(0);
    expect(activeScreen.queryByTestId("doc-revision-remote-conflict-banner")).toBeTruthy();

    await activeScreen.press(activeScreen.getByTestId("doc-revision-remote-conflict-confirm-btn"));
    await flushUi();
    expect(patchBodies).toHaveLength(0);
    expect(refreshedDocs[0]?.version).toBe(7);

    // 2. restore explicitly sends expectedVersion: 7 after conflict confirmation.
    await activeScreen.press(activeScreen.getByTestId("doc-revision-restore-btn"));
    await flushUi();
    expect(restoreBodies).toHaveLength(0);
    expect(activeScreen.queryByTestId("doc-revision-remote-conflict-banner")).toBeTruthy();

    await activeScreen.press(activeScreen.getByTestId("doc-revision-remote-conflict-confirm-btn"));
    await flushUi();
    expect(restoreBodies).toEqual([{ expectedVersion: 7 }]);
  });

  test("L5-P2-9: aborts restore and surfaces error toast when precheck returns 403/500 instead of treating as offline", async () => {
    const doc = makeDoc({ version: 5 });
    const restoreBodies: Array<Record<string, unknown>> = [];
    const forbiddenFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/revisions/") && url.includes("/restore")) {
        restoreBodies.push({ restored: true });
        return Promise.resolve(new Response(JSON.stringify({ document: doc }), { status: 200 }));
      }
      if (url.includes("/revisions")) {
        return Promise.resolve(
          new Response(JSON.stringify({ revisions: REVISIONS }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes(`/api/v1/documents/${doc.id}`) && (!init?.method || init.method === "GET")) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "Denied" } }), {
            status: 403,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    };
    const client = createInkadeClient({ baseUrl: "http://inkade.test", fetch: forbiddenFetch });
    activeScreen = await renderMobileScreen(
      <InkadeSdkProvider client={client}>
        <DocumentRevisionsSheet visible document={doc} onClose={() => undefined} />
      </InkadeSdkProvider>,
      { connected: true, isOnline: true, locale: "en-US" },
    );
    await flushUi();
    await activeScreen.press(activeScreen.getByTestId("doc-revision-row-v2"));
    await flushUi();
    await activeScreen.press(activeScreen.getByTestId("doc-revision-restore-btn"));
    await flushUi();
    expect(restoreBodies).toHaveLength(0);
    expect(useAppStore.getState().toasts.at(-1)?.tone).toBe("error");
  });
});
