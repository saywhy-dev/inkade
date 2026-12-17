import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  asProjectId,
  asSpaceId,
  type ThreadBindingId,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestProject,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { AuditLogsSettings } from "../../pages/settings/AuditLogsSettings.tsx";
import { LibraryHighlightsMode } from "../library/LibraryHighlightsMode.tsx";
import type { LibraryViewUrlState } from "../library/types.ts";
import { ProjectsView } from "../projects/ProjectsView.tsx";
import { useThreadsWorkspace } from "../threads/useThreadsWorkspace.ts";
import { WorkspaceSearchInput } from "./WorkspaceSearchInput.tsx";
import {
  clearWorkspaceListSnapshots,
  navigateBackOrFallback,
  recordWorkspaceListSnapshot,
  useWorkspaceListReturnRestore,
} from "./useWorkspaceListReturnRestore.ts";
import type { GraphSearchParams, ProjectsSearchParams } from "./route-search.ts";
import type { ThreadsViewUrlState } from "../threads/types.ts";

function setInputValue(input: HTMLInputElement, next: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") as
    | { readonly set?: ((this: unknown, v: string) => void) | undefined }
    | undefined;
  const nativeSetter = descriptor?.set;
  if (nativeSetter) Reflect.apply(nativeSetter, input, [next]);
  else input.value = next;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Workspace Search & Return Navigation Unification (Tasks 4.1 & 4.2)", () => {
  const prevWebGl2Descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebGL2RenderingContext");
  let GraphPage: typeof import("../../pages/GraphPage.tsx").GraphPage;
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  beforeAll(async () => {
    if (typeof (globalThis as Record<string, unknown>)["WebGL2RenderingContext"] === "undefined") {
      Object.defineProperty(globalThis, "WebGL2RenderingContext", {
        configurable: true,
        writable: true,
        value: {
          BYTE: 0x1400,
          UNSIGNED_BYTE: 0x1401,
          SHORT: 0x1402,
          UNSIGNED_SHORT: 0x1403,
          INT: 0x1404,
          UNSIGNED_INT: 0x1405,
          FLOAT: 0x1406,
          POINTS: 0x0000,
          LINES: 0x0001,
          TRIANGLES: 0x0004,
        },
      });
    }
    ({ GraphPage } = await import("../../pages/GraphPage.tsx"));
  });

  afterAll(() => {
    if (prevWebGl2Descriptor) {
      Object.defineProperty(globalThis, "WebGL2RenderingContext", prevWebGl2Descriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["WebGL2RenderingContext"];
    }
  });

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    clearWorkspaceListSnapshots();
    harness?.cleanup();
    harness = null;
  });

  it("WorkspaceSearchInput supports `/` focus with overlay/editable guards, `Esc` clear, Clear button, and 250ms debounce", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const debouncedValues: string[] = [];

    function SearchProbe() {
      const [val, setVal] = useState("");
      const [overlayOpen, setOverlayOpen] = useState(false);
      return (
        <div>
          <input data-testid="other-editable" defaultValue="" />
          {overlayOpen ? <div data-inkade-ui-overlay="true" role="dialog" /> : null}
          <button data-testid="toggle-overlay" onClick={() => setOverlayOpen((p) => !p)} type="button">
            overlay
          </button>
          <WorkspaceSearchInput
            clearTestId="probe-clear"
            onChange={setVal}
            onDebouncedChange={(d) => debouncedValues.push(d)}
            placeholder="Search items..."
            testId="probe-search"
            value={val}
          />
        </div>
      );
    }

    rendered = await renderWithApp(<SearchProbe />, { container: harness.container });
    const searchInput = harness.container.querySelector<HTMLInputElement>('[data-testid="probe-search"]')!;
    const otherEditable = harness.container.querySelector<HTMLInputElement>('[data-testid="other-editable"]')!;

    // Editable target blocks `/`
    otherEditable.focus();
    act(() => {
      otherEditable.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
    });
    expect(harness.document.activeElement).toBe(otherEditable);

    // Overlay blocks `/`
    otherEditable.blur();
    act(() => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="toggle-overlay"]')!.click();
    });
    act(() => {
      harness!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
    });
    expect(harness.document.activeElement).not.toBe(searchInput);

    // Close overlay -> `/` focuses search input
    act(() => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="toggle-overlay"]')!.click();
    });
    act(() => {
      harness!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
    });
    expect(harness.document.activeElement).toBe(searchInput);

    // Clear via Clear button + 250ms debounce check
    act(() => {
      setInputValue(searchInput, "alpha");
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(debouncedValues).toContain("alpha");

    const clearBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="probe-clear"]'),
      { label: "clear button visible" },
    );
    expect(clearBtn.className).toContain("rounded-full");
    expect(clearBtn.className).toContain("size-5");
    expect(clearBtn.className).toContain("sm:size-5");
    expect(clearBtn.className).not.toContain("sm:size-6");
    act(() => {
      clearBtn.click();
    });
    expect(searchInput.value).toBe("");

    // `Esc` clears text and ignores IME composing
    act(() => {
      setInputValue(searchInput, "beta");
    });
    expect(searchInput.value).toBe("beta");
    act(() => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true }));
    });
    expect(searchInput.value).toBe("beta");
    act(() => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(searchInput.value).toBe("");
  });

  it("useWorkspaceListReturnRestore restores scrollTop + focus and navigateBackOrFallback respects history index", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let backed = 0;
    let fallbacked = 0;
    navigateBackOrFallback(
      {
        state: { location: { state: { __TSR_index: 2 } } },
        history: {
          back: () => {
            backed += 1;
          },
        },
      },
      () => {
        fallbacked += 1;
      },
    );
    expect(backed).toBe(1);
    expect(fallbacked).toBe(0);

    navigateBackOrFallback(
      {
        state: { location: { state: { __TSR_index: 0 } } },
        history: {
          back: () => {
            backed += 1;
          },
        },
      },
      () => {
        fallbacked += 1;
      },
    );
    expect(fallbacked).toBe(1);

    recordWorkspaceListSnapshot("/library?view=grid", {
      scrollTop: 240,
      anchorId: "doc_anchor_9",
    });

    function RestoreProbe() {
      const containerRef = useRef<HTMLDivElement | null>(null);
      const itemRef = useRef<HTMLButtonElement | null>(null);
      useWorkspaceListReturnRestore({
        restoreKey: "/library?view=grid",
        isReady: true,
        getScrollContainer: () => containerRef.current,
        getItemElement: (id) => (id === "doc_anchor_9" ? itemRef.current : null),
      });
      return (
        <div data-testid="restore-scroll" ref={containerRef}>
          <button data-testid="restore-item" ref={itemRef} type="button">
            Target
          </button>
        </div>
      );
    }

    rendered = await renderWithApp(<RestoreProbe />, { container: harness.container });
    const container = harness.container.querySelector<HTMLDivElement>('[data-testid="restore-scroll"]')!;
    const item = harness.container.querySelector<HTMLButtonElement>('[data-testid="restore-item"]')!;
    await waitForCondition(
      () => (container.scrollTop === 240 && harness!.document.activeElement === item ? true : null),
      { label: "scrollTop and item focus restored" },
    );
    expect(container.scrollTop).toBe(240);
    expect(harness.document.activeElement).toBe(item);
  });

  it("ProjectsView, GraphPage, and LibraryHighlightsMode sync URL search filters", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_nav"), name: "Nav Space" });
    const project = makeTestProject({
      id: asProjectId("prj_nav_1"),
      spaceId: space.id,
      name: "Searchable Alpha",
      keyPrefix: "ALP",
      status: "in_progress",
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.projects(), [project]);

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/projects")) return Promise.resolve(new Response(JSON.stringify({ projects: [project] }), { status: 200 }));
      if (url.includes("/spaces")) return Promise.resolve(new Response(JSON.stringify({ spaces: [space] }), { status: 200 }));
      if (url.includes("/graph")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              nodes: [],
              edges: [],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/comments")) {
        return Promise.resolve(new Response(JSON.stringify({ comments: [], total: 0, hasMore: false }), { status: 200 }));
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    const projectPatches: Array<Partial<ProjectsSearchParams>> = [];
    const graphPatches: Array<Partial<GraphSearchParams>> = [];
    const hlPatches: Array<Partial<LibraryViewUrlState>> = [];

    function UrlSyncHarness() {
      const [hlState, setHlState] = useState<LibraryViewUrlState>({
        surface: "highlights",
        hlStatus: "open",
        hlColor: "amber",
        q: "quote",
      });
      return (
        <div>
          <ProjectsView
            onUrlStateChange={(p) => projectPatches.push(p)}
            urlState={{ q: "Alpha", status: "in_progress" }}
          />
          <GraphPage
            onUrlStateChange={(p) => graphPatches.push(p)}
            urlState={{ q: "GraphQ", semantic: true }}
          />
          <LibraryHighlightsMode
            isReadOnly={false}
            onOpenDocument={() => {}}
            onUrlStateChange={(p) => {
              hlPatches.push(p);
              setHlState((prev) => ({ ...prev, ...p }));
            }}
            spaces={[space]}
            urlState={hlState}
          />
        </div>
      );
    }

    rendered = await renderWithApp(<UrlSyncHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    const projectInput = await waitForCondition(
      () => harness!.container.querySelector<HTMLInputElement>('[data-testid="projects-search-input"]'),
      { label: "projects search input" },
    );
    expect(projectInput.value).toBe("Alpha");
    const hlInput = harness.container.querySelector<HTMLInputElement>('[data-testid="highlights-feed-search"]')!;
    expect(hlInput.value).toBe("quote");

    act(() => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="projects-search-clear"]')!.click();
    });
    expect(projectPatches.some((p) => p.q === undefined)).toBe(true);

    const graphInput = harness.container.querySelector<HTMLInputElement>('[data-testid="graph-search-input"]')!;
    expect(graphInput.value).toBe("GraphQ");
    act(() => {
      setInputValue(graphInput, "NodeX");
    });
    expect(graphPatches.some((p) => p.q === "NodeX")).toBe(true);

    act(() => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="highlights-color-amber"]')!.click();
    });
    expect(hlPatches.some((p) => p.hlColor === undefined)).toBe(true);
  });

  it("useThreadsWorkspace syncs selectedId & askView URL params and AuditLogsSettings debounces search", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const auditRequests: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalKind: "user",
              workspaceRole: "editor",
              scope: { permission: "write", spaceIds: "*" },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/audit-logs")) {
        auditRequests.push(url);
        return Promise.resolve(new Response(JSON.stringify({ auditLogs: [] }), { status: 200 }));
      }
      if (url.includes("/audit-batches")) return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
      if (url.includes("/tokens")) return Promise.resolve(new Response(JSON.stringify({ tokens: [] }), { status: 200 }));
      if (url.includes("/documents")) return Promise.resolve(new Response(JSON.stringify({ documents: [], total: 0 }), { status: 200 }));
      if (url.includes("/tasks")) return Promise.resolve(new Response(JSON.stringify({ tasks: [] }), { status: 200 }));
      if (url.includes("/projects")) return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const binding = makeTestBinding({ id: "bind_url_1" as ThreadBindingId });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [binding]);

    const threadPatches: Array<Partial<ThreadsViewUrlState>> = [];
    let workspace!: ReturnType<typeof useThreadsWorkspace>;

    function ThreadsProbe() {
      workspace = useThreadsWorkspace({
        urlState: { selectedId: binding.id, askView: "running" },
        onUrlStateChange: (p) => threadPatches.push(p),
      });
      return <AuditLogsSettings />;
    }

    rendered = await renderWithApp(<ThreadsProbe />, {
      container: harness.container,
      client,
      queryClient,
    });

    expect(workspace.selectedId).toBe(binding.id);
    expect(workspace.askView).toBe("running");

    act(() => {
      workspace.setAskView("needs_me");
      workspace.handleCloseDetail();
    });
    expect(threadPatches.some((p) => p.askView === "needs_me")).toBe(true);
    expect(threadPatches.some((p) => p.selectedId === undefined)).toBe(true);

    const auditInput = await waitForCondition(
      () => harness!.container.querySelector<HTMLInputElement>('[data-testid="audit-logs-search-input"]'),
      { label: "audit search input rendered" },
    );
    auditRequests.length = 0;
    act(() => {
      setInputValue(auditInput, "update");
    });
    // Immediate call should be debounced (<250ms)
    expect(auditRequests.length).toBe(0);
    await waitForCondition(
      () => (auditRequests.some((u) => u.includes("action=update")) ? true : null),
      { label: "debounced audit logs search fired", timeoutMs: 1200 },
    );
  });
});
