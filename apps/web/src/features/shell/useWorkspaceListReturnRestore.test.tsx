import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type EntityCommentListItem,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act, StrictMode, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { LibraryHighlightsMode } from "../library/LibraryHighlightsMode.tsx";
import {
  buildCurrentRouteRestoreKey,
  clearWorkspaceListSnapshots,
  recordWorkspaceListSnapshot,
  useWorkspaceListReturnRestore,
} from "./useWorkspaceListReturnRestore.ts";

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function makeTargetComment(
  id: string,
  targetType: "project" | "task",
  targetId: string,
  title: string,
): EntityCommentListItem {
  return {
    id: asEntityCommentId(id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    targetType,
    targetId,
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: { quote: `Quote for ${title}`, prefixContext: "", suffixContext: "" },
    bodyMarkdown: "",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: null,
    authorName: "Owner",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    deletedAt: null,
    targetTitle: title,
    targetTags: [],
  };
}

describe("useWorkspaceListReturnRestore regressions (#9)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    clearWorkspaceListSnapshots();
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("preserves snapshot across a cancelled first rAF (StrictMode) and focuses inner button inside non-focusable row container", async () => {
    harness = installWebDomHarness({ url: "http://localhost/library?view=list", locale: "en-US" });
    const restoreKey = buildCurrentRouteRestoreKey();
    recordWorkspaceListSnapshot(restoreKey, { scrollTop: 240, anchorId: "doc_row_2" });

    let cancelledFrames = 0;
    const queuedFrames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    const wrappedRaf = (cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      queuedFrames.set(id, cb);
      return id;
    };
    const wrappedCancel = (id: number) => {
      if (queuedFrames.delete(id)) cancelledFrames += 1;
    };

    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: wrappedRaf,
    });
    Object.defineProperty(harness.window, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: wrappedRaf,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      writable: true,
      value: wrappedCancel,
    });
    Object.defineProperty(harness.window, "cancelAnimationFrame", {
      configurable: true,
      writable: true,
      value: wrappedCancel,
    });

    function RestoreProbe({ ready }: { readonly ready: boolean }) {
      const containerRef = useRef<HTMLDivElement | null>(null);
      const rowWrapperRef = useRef<HTMLDivElement | null>(null);
      useWorkspaceListReturnRestore({
        restoreKey,
        isReady: ready,
        getScrollContainer: () => containerRef.current,
        getItemElement: (id) => (id === "doc_row_2" ? rowWrapperRef.current : null),
      });
      return (
        <div data-testid="restore-scroll-container" ref={containerRef} style={{ height: 300, overflow: "auto" }}>
          <div ref={rowWrapperRef}>
            <button data-library-row-doc="doc_row_2" type="button">
              Row 2
            </button>
          </div>
        </div>
      );
    }

    // 1. Mount and unmount before the first rAF executes (mimics React StrictMode cleanup).
    rendered = await renderWithApp(<RestoreProbe ready />, { container: harness.container });
    expect(queuedFrames.size).toBeGreaterThanOrEqual(1);
    await rendered.unmount();
    rendered = null;
    expect(cancelledFrames).toBeGreaterThanOrEqual(1);

    // 2. Remount: snapshot must still exist and restore onto inner focusable button inside wrapper <div>.
    rendered = await renderWithApp(
      <StrictMode>
        <RestoreProbe ready />
      </StrictMode>,
      { container: harness.container },
    );
    const pendingCallbacks = [...queuedFrames.values()];
    queuedFrames.clear();
    expect(pendingCallbacks.length).toBeGreaterThanOrEqual(1);
    act(() => {
      for (const cb of pendingCallbacks) cb(performance.now());
    });

    const innerBtn = harness.container.querySelector<HTMLButtonElement>(
      'button[data-library-row-doc="doc_row_2"]',
    );
    expect(innerBtn).not.toBeNull();
    expect(harness.document.activeElement).toBe(innerBtn);

    const scrollContainer = harness.container.querySelector<HTMLElement>(
      '[data-testid="restore-scroll-container"]',
    );
    expect(scrollContainer?.scrollTop).toBe(240);

    // 3. Snapshot was consumed when the winning frame ran; subsequent mounts should not re-apply it.
    function RemountProbe() {
      const [show, setShow] = useState(true);
      return (
        <div>
          <button data-testid="toggle-probe" onClick={() => setShow((v) => !v)} type="button">
            Toggle
          </button>
          {show ? <RestoreProbe ready /> : null}
        </div>
      );
    }
    await rendered.unmount();
    rendered = await renderWithApp(<RemountProbe />, { container: harness.container });
    const toggle = harness.container.querySelector('[data-testid="toggle-probe"]');
    clickEl(toggle);
    clickEl(toggle);
    const followUpCallbacks = [...queuedFrames.values()];
    queuedFrames.clear();
    act(() => {
      for (const cb of followUpCallbacks) cb(performance.now());
    });
    const remountedContainer = harness.container.querySelector<HTMLElement>(
      '[data-testid="restore-scroll-container"]',
    );
    expect(remountedContainer?.scrollTop).toBe(0);
  });

  it("LibraryHighlightsMode snapshots scroll & anchor before opening project or task targets", async () => {
    harness = installWebDomHarness({ url: "http://localhost/library?surface=highlights", locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const projectComment = makeTargetComment("cmt_prj", "project", "prj_alpha", "Project Alpha");
    const taskComment = makeTargetComment("cmt_tsk", "task", "tsk_beta", "Task Beta");

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/comments")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ comments: [projectComment, taskComment], total: 2, hasMore: false }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);

    const openedProjects: string[] = [];
    const openedTasks: Array<{ taskId?: string | undefined; commentId?: string | undefined }> = [];

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={() => {}}
        onOpenProject={(projectId) => openedProjects.push(projectId)}
        onOpenTasks={(opts) => openedTasks.push({ taskId: opts?.taskId, commentId: opts?.commentId })}
        spaces={[space]}
      />,
      { container: harness.container, client, queryClient },
    );

    const projectLink = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="highlight-doc-link-cmt_prj"]'),
      { label: "project highlight link rendered" },
    );
    const taskLink = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="highlight-doc-link-cmt_tsk"]',
    );
    expect(taskLink).not.toBeNull();

    // Open project target and confirm snapshot restores project anchor on return mount
    clickEl(projectLink);
    expect(openedProjects).toEqual([asProjectId("prj_alpha")]);
    await rendered.unmount();

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={() => {}}
        onOpenProject={(projectId) => openedProjects.push(projectId)}
        onOpenTasks={(opts) => openedTasks.push({ taskId: opts?.taskId, commentId: opts?.commentId })}
        spaces={[space]}
      />,
      { container: harness.container, client, queryClient },
    );
    await waitForCondition(
      () =>
        harness!.document.activeElement ===
        harness!.container.querySelector('[data-testid="highlight-doc-link-cmt_prj"]'),
      { label: "project highlight focus restored after return" },
    );

    // Open task target and confirm snapshot restores task anchor on return mount
    clickEl(harness.container.querySelector('[data-testid="highlight-doc-link-cmt_tsk"]'));
    expect(openedTasks).toEqual([{ taskId: asTaskId("tsk_beta"), commentId: asEntityCommentId("cmt_tsk") }]);
    await rendered.unmount();

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={() => {}}
        onOpenProject={(projectId) => openedProjects.push(projectId)}
        onOpenTasks={(opts) => openedTasks.push({ taskId: opts?.taskId, commentId: opts?.commentId })}
        spaces={[space]}
      />,
      { container: harness.container, client, queryClient },
    );
    await waitForCondition(
      () =>
        harness!.document.activeElement ===
        harness!.container.querySelector('[data-testid="highlight-doc-link-cmt_tsk"]'),
      { label: "task highlight focus restored after return" },
    );
  });
});
