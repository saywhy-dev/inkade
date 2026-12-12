import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asAttachmentId, asDocumentId, asEntityAttachmentId, asSpaceId } from "@inkade/core";
import { InkadeApiError } from "@inkade/sdk";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { toastManager } from "@inkade/ui";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import { resetPendingCreateForTests, SyncEngineProvider } from "@inkade/sdk/react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { QuickCaptureDrawer } from "../QuickCaptureDrawer.tsx";

type ToastOptions = Parameters<typeof toastManager.add>[0];

interface CapturedToast {
  readonly title: string;
  readonly description?: string;
  readonly onClick?: () => void;
}

function createCaptureRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const children = ["/docs/$docId", "/docs/new", "/daily", "/inbox", "/library", "/tasks", "/space/$spaceId"].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function captureToasts(): { readonly entries: CapturedToast[]; readonly restore: () => void } {
  const entries: CapturedToast[] = [];
  const original = toastManager.add.bind(toastManager);
  toastManager.add = ((options: ToastOptions) => {
    const action = options?.actionProps as { readonly onClick?: (() => void) | undefined } | undefined;
    entries.push({
      title: typeof options?.title === "string" ? options.title : "",
      ...(typeof options?.description === "string" ? { description: options.description } : {}),
      ...(action?.onClick ? { onClick: () => action.onClick?.() } : {}),
    });
    return original(options);
  }) as typeof toastManager.add;
  return { entries, restore: () => { toastManager.add = original; } };
}

function createOfflineSyncHarness() {
  const namespace = "ns_p2_21_receipt";
  const replicaStore = new MemoryReplicaStore(namespace);
  const outboxStore = new MemoryOutboxStore(namespace);
  const engine = new SyncEngine({
    namespace,
    replicaStore,
    outboxStore,
    transport: createSdkSyncTransport(createTestInkadeClient()),
    initialOnline: false,
    localDebounceMs: 250,
  });
  return { engine, replicaStore, outboxStore };
}

const RESEARCH_SPACE = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research", slug: "research" });
const INBOX_SPACE = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });

describe("P2-21 quick capture receipt reflects the real target space, mode and attachment outcome", () => {
  let harness: WebDomHarness | null = null;
  let restoreToast: (() => void) | null = null;
  let offlineEngine: SyncEngine | null = null;

  afterEach(async () => {
    if (offlineEngine) {
      await offlineEngine.stop().catch(() => undefined);
      offlineEngine = null;
    }
    restoreToast?.();
    restoreToast = null;
    resetPendingCreateForTests();
    harness?.cleanup();
    harness = null;
  });

  async function mount(options: {
    readonly client?: ReturnType<typeof createTestInkadeClient>;
    readonly prefill: { readonly target: "space" | "inbox"; readonly spaceId?: ReturnType<typeof asSpaceId>; readonly text?: string };
    readonly offline?: boolean;
  }) {
    harness = installWebDomHarness({ locale: "en-US" });
    const toasts = captureToasts();
    restoreToast = toasts.restore;
    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={options.prefill}
        spaces={[INBOX_SPACE, RESEARCH_SPACE]}
      />,
    );
    const client = options.client ?? createTestInkadeClient();
    let ui: React.ReactElement = <RouterProvider router={router} />;
    if (options.offline) {
      const created = createOfflineSyncHarness();
      offlineEngine = created.engine;
      ui = (
        <SyncEngineProvider engine={created.engine} outboxStore={created.outboxStore} replicaStore={created.replicaStore}>
          <RouterProvider router={router} />
        </SyncEngineProvider>
      );
    }
    const handle = await renderWithApp(ui, { container: harness.container, client });
    const dialog = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
      { label: "quick capture dialog" },
    );
    const trigger = await waitForCondition(
      () => dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-split-button"] button[aria-label="More create options"]'),
      { label: "split button dropdown" },
    );
    return { handle, dialog, router, toasts, trigger };
  }

  async function submitCreateAndOpen(dialog: HTMLElement, trigger: HTMLButtonElement): Promise<void> {
    click(trigger);
    const menu = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[role="menu"]'),
      { label: "create split menu" },
    );
    const openItem = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.includes("Create & open"),
    );
    if (!openItem) throw new Error("Create & open menu item not found");
    click(openItem);
  }

  it("reports the actual Research space (never Inbox) and opens the same documentId", async () => {
    let createCount = 0;
    const client = createTestInkadeClient();
    client.documents.create = (input) => {
      createCount += 1;
      return Promise.resolve(makeTestDoc({
        id: asDocumentId("doc_audit_701"),
        spaceId: asSpaceId("spc_research"),
        title: input.title ?? "Audit-701",
      }));
    };
    const { handle, dialog, router, toasts, trigger } = await mount({
      client,
      prefill: { target: "space", spaceId: asSpaceId("spc_research"), text: "Audit-701" },
    });
    try {
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Audit-701");
      await submitCreateAndOpen(dialog, trigger);
      await waitForCondition(() => (createCount === 1 ? true : null), { label: "document created" });

      const receipt = await waitForCondition(
        () => toasts.entries.find((t) => `${t.title} ${t.description ?? ""}`.includes("Research")) ?? null,
        { label: "receipt mentions Research" },
      );
      const receiptText = `${receipt.title} ${receipt.description ?? ""}`;
      expect(receiptText.toLowerCase()).not.toContain("inbox");
      expect(receipt.onClick).toBeTypeOf("function");
      act(() => receipt.onClick?.());
      expect(router.state.location.pathname).toBe("/docs/doc_audit_701");
    } finally {
      await handle.unmount();
    }
  });

  it("reports Inbox when the capture actually targets the inbox", async () => {
    const client = createTestInkadeClient();
    client.documents.create = (input) =>
      Promise.resolve(makeTestDoc({
        id: asDocumentId("doc_inbox_701"),
        spaceId: asSpaceId("spc_inbox"),
        title: input.title ?? "Inbox note",
      }));
    const { handle, dialog, toasts, trigger } = await mount({
      client,
      prefill: { target: "inbox", text: "Inbox note" },
    });
    try {
      await submitCreateAndOpen(dialog, trigger);
      const receipt = await waitForCondition(
        () => toasts.entries.find((t) => `${t.title} ${t.description ?? ""}`.toLowerCase().includes("inbox")) ?? null,
        { label: "inbox receipt" },
      );
      expect(receipt.title.toLowerCase()).toContain("inbox");
      expect(receipt.onClick).toBeTypeOf("function");
    } finally {
      await handle.unmount();
    }
  });

  it("reports the offline queue with its concrete target space when creation is only queued locally", async () => {
    const { handle, dialog, toasts, trigger } = await mount({
      prefill: { target: "space", spaceId: asSpaceId("spc_research"), text: "Offline audit" },
      offline: true,
    });
    try {
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Offline audit");
      await submitCreateAndOpen(dialog, trigger);
      const receipt = await waitForCondition(
        () => toasts.entries.find((t) => `${t.title} ${t.description ?? ""}`.toLowerCase().includes("offline")) ?? null,
        { label: "offline queued receipt" },
      );
      const receiptText = `${receipt.title} ${receipt.description ?? ""}`;
      expect(receiptText).toContain("Research");
      expect(receiptText.toLowerCase()).toContain("queue");
    } finally {
      await handle.unmount();
    }
  });

  it("reports partial success and retains failed attachments without re-creating the body on retry", async () => {
    const createdDocs: string[] = [];
    const boundAttempts: string[] = [];
    let uploadSeq = 0;
    let bindSeq = 0;
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.attachments.upload = (input) => {
      uploadSeq += 1;
      const id = asAttachmentId(`att_p2_21_${uploadSeq}`);
      return Promise.resolve({
        attachment: {
          id,
          workspaceId: RESEARCH_SPACE.workspaceId,
          mimeType: input.mimeType ?? "application/octet-stream",
          byteSize: 12,
          sha256: `sha_${uploadSeq}`,
          storageKey: `attachments/${input.filename}`,
          filename: input.filename,
          createdAt: new Date().toISOString(),
        },
        downloadUrl: `/api/v1/attachments/${id}/download`,
      });
    };
    client.entityAttachments.bind = (attachmentId, input) => {
      bindSeq += 1;
      boundAttempts.push(`${attachmentId}->${input.entityId}`);
      if (bindSeq === 1) {
        return Promise.reject(
          new InkadeApiError(404, "NOT_FOUND", "Attachment was reclaimed", {
            attachmentStatus: "reclaimed",
            attachmentId,
          }),
        );
      }
      return Promise.resolve({
        id: asEntityAttachmentId(`eat_${attachmentId}`),
        workspaceId: RESEARCH_SPACE.workspaceId,
        spaceId: asSpaceId("spc_research"),
        entityType: input.entityType,
        entityId: input.entityId,
        attachmentId,
        role: input.role ?? "inline",
        createdAt: new Date().toISOString(),
        deletedAt: null,
      });
    };
    client.documents.create = (input) => {
      createdDocs.push(input.title ?? "");
      return Promise.resolve(makeTestDoc({
        id: asDocumentId("doc_partial_701"),
        spaceId: asSpaceId("spc_research"),
        title: input.title ?? "Partial",
      }));
    };

    const { handle, dialog, toasts, trigger } = await mount({ client, prefill: { target: "space", spaceId: asSpaceId("spc_research") } });
    try {
      const form = dialog.querySelector("form")!;
      const file = new File(["payload"], "report.txt", { type: "text/plain" });
      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", { value: { types: ["Files"], files: [file] } });
        form.dispatchEvent(dropEvent);
      });
      await waitForCondition(
        () => dialog.querySelector('[data-attachment-status="ready"]') ? true : null,
        { label: "attachment ready" },
      );
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Partial body");
      await submitCreateAndOpen(dialog, trigger);

      const receipt = await waitForCondition(
        () => toasts.entries.find((t) => t.title.toLowerCase().includes("partial")) ?? null,
        { label: "partial success receipt" },
      );
      expect(`${receipt.title} ${receipt.description ?? ""}`).toContain("Research");
      expect(dialog.querySelector('[data-testid="quick-capture-attachment-item"]')).not.toBeNull();
      expect(createdDocs).toEqual(["Partial body"]);

      click(harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="quick-capture-attachment-bind-retry"]'));
      await waitForCondition(() => (boundAttempts.length === 2 ? true : null), { label: "attachment retried" });
      expect(boundAttempts).toEqual([
        "att_p2_21_1->doc_partial_701",
        "att_p2_21_2->doc_partial_701",
      ]);
      expect(createdDocs).toEqual(["Partial body"]);
    } finally {
      await handle.unmount();
    }
  });
});
