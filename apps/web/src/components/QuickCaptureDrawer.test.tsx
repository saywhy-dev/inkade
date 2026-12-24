import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asDocumentAssetId,
  asEntityAttachmentId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
} from "@inkade/core";
import { DOCUMENT_TITLE_MAX_LENGTH, TASK_TITLE_MAX_LENGTH } from "@inkade/core/validators";
import { resolveUserTimeZone } from "../features/tasks/agenda/agenda-timezone.ts";
import { enUS } from "@inkade/i18n";
import { InkadeApiError } from "@inkade/sdk";
import { toastManager } from "@inkade/ui";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
  makeTestTask,
} from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { QuickCaptureDrawer, type QuickCapturePrefill } from "./QuickCaptureDrawer.tsx";
import { QuickCaptureFormFields } from "./QuickCaptureFormFields.tsx";
import { QuickCaptureProvider } from "./quick-capture/quick-capture-context.tsx";
import { QuickCaptureSurface, useDraftCloseGuard } from "./quick-capture/quick-capture-surface.tsx";
import { resolveRouteCapturePreset } from "./quick-capture/quick-capture-types.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { useQuickCaptureIngest } from "./useQuickCaptureIngest.ts";

function createCaptureRouter(ui: React.ReactElement, initialEntries: string[] = ["/"]) {
  const rootRoute = createRootRoute({ component: () => ui });
  const children = [
    "/docs/$docId",
    "/docs/new",
    "/daily",
    "/daily/$date",
    "/inbox",
    "/library",
    "/tasks",
    "/spaces/$spaceId",
  ].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries }),
  });
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function findButton(scope: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label,
  );
}

function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    // Native setter bypasses React's value tracker so the controlled input really re-renders.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const INTENT_TABS = ["Note", "Task"] as const;

async function selectDestinationOption(
  doc: Document,
  dialog: HTMLElement,
  dest: "inbox" | "space" | "daily",
): Promise<void> {
  const picker = dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-destination-picker"]');
  click(picker);
  const item = await waitForCondition(
    () => doc.body.querySelector<HTMLElement>(`[data-testid="quick-capture-dest-${dest}"]`),
    { label: `destination option ${dest}` },
  );
  click(item);
  await waitForCondition(
    () => (doc.body.querySelector(`[data-testid="quick-capture-dest-${dest}"]`) === null ? true : null),
    { label: `destination menu closed after picking ${dest}` },
  );
}

describe("QuickCaptureDrawer (UnifiedCreationComposer)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  async function renderDrawer(options: {
    readonly prefill?: QuickCapturePrefill | null;
    readonly onOpenChange?: (open: boolean) => void;
    readonly initialEntries?: string[];
  } = {}) {
    harness = installWebDomHarness({ locale: "en-US" });
    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={options.onOpenChange ?? (() => undefined)}
        open
        prefill={options.prefill ?? null}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
      options.initialEntries ?? ["/"],
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    const dialog = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
      { label: "quick capture dialog" },
    );
    return { handle, dialog };
  }

  it("maps routes to 2D intent x destination presets with explicit spaceId preserved", () => {
    expect(resolveRouteCapturePreset("/spaces/spc_work")).toEqual({
      intent: "note",
      destination: "space",
      spaceId: asSpaceId("spc_work"),
    });
    expect(resolveRouteCapturePreset("/daily")).toEqual({ intent: "note", destination: "daily" });
    expect(resolveRouteCapturePreset("/daily/2026-04-10")).toEqual({ intent: "note", destination: "daily" });
    expect(resolveRouteCapturePreset("/tasks")).toEqual({ intent: "task", destination: "space" });
    expect(resolveRouteCapturePreset("/inbox")).toEqual({ intent: "note", destination: "inbox" });
    expect(resolveRouteCapturePreset("/library")).toEqual({ intent: "note", destination: "inbox" });
  });

  it("renders 2 top-level intents, destination picker for notes, and preselects Note+Space from prefill", async () => {
    const { handle, dialog } = await renderDrawer({
      prefill: { title: "Prefilled title", text: "Prefilled body", intent: "note", destination: "space" },
    });
    try {
      expect(dialog.textContent).toContain("Quick Capture");
      const tabs = [...dialog.querySelectorAll<HTMLElement>('[data-testid="quick-capture-intent-tabs"] [data-intent]')];
      expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([...INTENT_TABS]);
      expect(tabs[0]?.getAttribute("aria-pressed")).toBe("true");
      // Space-scoped Note exposes title, composer, destination picker, space picker, tags, and More properties.
      expect(dialog.querySelector('[data-testid="quick-capture-title-input"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-composer"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-destination-picker"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-more-props-toggle"]')).not.toBeNull();
      expect(findButton(dialog, "Add URL")).toBeDefined();
      expect(findButton(dialog, "Add tags")).toBeDefined();

      await selectDestinationOption(harness!.document, dialog, "daily");
      await waitForCondition(
        () => (dialog.querySelector('[data-testid="quick-capture-title-input"]') === null ? true : null),
        { label: "title input collapses when switching destination to daily" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("keeps Quick Capture intent tabs scrollable with conditional right fade for narrow sheets", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { intent: "note", destination: "space" } });
    try {
      const tabs = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-intent-tabs"]');
      expect(tabs).not.toBeNull();
      expect(tabs?.className).toContain("inkade-scroll-fade-x");
      expect(tabs?.className).toContain("overflow-x-auto");
      expect(tabs?.getAttribute("data-scroll-fade-x")).toBeNull();

      Object.defineProperty(tabs!, "scrollWidth", { configurable: true, get: () => 420 });
      Object.defineProperty(tabs!, "clientWidth", { configurable: true, get: () => 240 });
      Object.defineProperty(tabs!, "scrollLeft", { configurable: true, writable: true, value: 0 });
      act(() => {
        tabs!.dispatchEvent(new harness!.window.Event("scroll", { bubbles: true }));
      });
      expect(tabs?.getAttribute("data-scroll-fade-x")).toBe("right");

      tabs!.scrollLeft = 180;
      act(() => {
        tabs!.dispatchEvent(new harness!.window.Event("scroll", { bubbles: true }));
      });
      expect(tabs?.getAttribute("data-scroll-fade-x")).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("keeps the typed title when switching intents and destinations (lossless draft)", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { intent: "note", destination: "space" } });
    try {
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput).not.toBeNull();
      typeInto(titleInput!, "Draft that must survive");

      const tabs = [...dialog.querySelectorAll<HTMLElement>('[data-testid="quick-capture-intent-tabs"] [data-intent]')];
      click(tabs[1]);
      const taskTitle = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(taskTitle?.value).toBe("Draft that must survive");

      click(tabs[0]);
      await selectDestinationOption(harness!.document, dialog, "daily");
      await selectDestinationOption(harness!.document, dialog, "space");
      const restoredTitle = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(restoredTitle?.value).toBe("Draft that must survive");
    } finally {
      await handle.unmount();
    }
  });

  it("switches to the Inbox destination, reveals the URL field under More properties, and toggles tags/voice", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { intent: "note", destination: "space", text: "Body" } });
    try {
      await selectDestinationOption(harness!.document, dialog, "inbox");
      expect(dialog.querySelector('[data-testid="quick-capture-destination-picker"]')?.textContent).toContain("Inbox");
      // Inbox destination keeps both Tags and URL on the outer chip bar (no More toggle needed).
      expect(dialog.querySelector('input[placeholder="https://..."]')).toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-more-props-toggle"]')).toBeNull();
      const addTagsBtn = findButton(dialog, "Add tags");
      expect(addTagsBtn).toBeDefined();
      click(addTagsBtn);
      expect(dialog.querySelector('input[placeholder*="idea"]')).not.toBeNull();

      const addUrlBtn = findButton(dialog, "Add URL");
      expect(addUrlBtn).toBeDefined();
      click(addUrlBtn);
      expect(dialog.querySelector('input[placeholder="https://..."]')).not.toBeNull();
      click(addUrlBtn);
      await waitForCondition(
        () => (dialog.querySelector('input[placeholder="https://..."]') === null ? true : null),
        { label: "url input collapses when toggled off" },
      );

      const voiceToggle = dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-voice-toggle"]');
      click(voiceToggle);
      expect(
        await waitForCondition(
          () => harness!.document.body.querySelector('[data-testid="voice-capture-bar"]'),
          { label: "voice capture bar" },
        ),
      ).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("closes through the top-bar close affordance and reports the new state", async () => {
    const changes: boolean[] = [];
    const { handle, dialog } = await renderDrawer({ onOpenChange: (open) => changes.push(open) });
    try {
      const cancel = findButton(dialog, "Cancel");
      click(cancel);
      expect(changes).toContain(false);
    } finally {
      await handle.unmount();
    }
  });

  it("hides space picker in inbox mode, omits raw URL duplication, and restores title focus on create-more", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const createdTasks: Array<Record<string, unknown>> = [];
    const client = createTestInkadeClient();
    client.tasks.create = (input) => {
      createdTasks.push(input);
      return Promise.resolve(makeTestTask({ title: input.title ?? "", spaceId: input.spaceId }));
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "task", destination: "space", sourceUrl: "https://example.com/craft/article" }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );

      // URL banner keeps domain badge without repeating the raw URL text outside the input.
      expect(dialog.textContent).toContain("example.com");
      expect(dialog.textContent).not.toContain("https://example.com/craft/article");
      expect(dialog.querySelector('[data-testid="quick-capture-more-props-toggle"]')).toBeNull();
      const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(submitBtn?.textContent).not.toContain("⌘⏎");

      const tabs = [...dialog.querySelectorAll<HTMLElement>('[data-testid="quick-capture-intent-tabs"] [data-intent]')];
      click(tabs[0]);
      await selectDestinationOption(harness.document, dialog, "inbox");
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')).toBeNull();

      click(tabs[1]);
      expect(dialog.querySelector('[data-testid="quick-capture-destination-picker"]')).toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')).not.toBeNull();
      const createMoreSwitch = dialog.querySelector<HTMLElement>("#quick-capture-create-more");
      click(createMoreSwitch);

      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Task one !p1 #docs 30m");
      const strip = dialog.querySelector('[data-testid="quick-syntax-preview"]');
      expect(strip?.textContent).toContain("P1");
      expect(strip?.textContent).toContain("30m");
      expect(strip?.textContent).toContain("docs");
      click(submitBtn);

      await waitForCondition(() => (createdTasks.length === 1 ? true : null), { label: "task created" });
      await waitForCondition(
        () => {
          const active = harness!.document.activeElement;
          return titleInput?.value === "" && active === titleInput ? true : null;
        },
        { label: "title input refocused after task create-more" },
      );
      expect(dialog.querySelector('[data-created="true"]')).not.toBeNull();
      expect(createdTasks).toHaveLength(1);
      expect(createdTasks[0]).toMatchObject({
        title: "Task one",
        priority: "p1",
        tags: ["docs"],
        durationMin: 30,
        parseQuickSyntax: false,
      });
    } finally {
      await handle.unmount();
    }
  });

  it("uses distinct title vs body placeholders in task mode and deepens dialog backdrop scrim", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { intent: "task", destination: "space" } });
    try {
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput?.getAttribute("placeholder")).toBe("What needs to be done?");

      const composer = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-composer"]');
      expect(composer).not.toBeNull();
      const placeholderHolder = composer!.querySelector<HTMLElement>("[data-placeholder]");
      expect(placeholderHolder?.getAttribute("data-placeholder")).toBe("Add details, context, or sub-steps…");
      expect(placeholderHolder?.getAttribute("data-placeholder")).not.toBe(
        titleInput?.getAttribute("placeholder"),
      );

      const backdrop = harness!.document.body.querySelector<HTMLElement>('[data-slot="dialog-backdrop"]');
      expect(dialog.getAttribute("style") ?? backdrop?.getAttribute("style") ?? "").toContain(
        "rgb(0 0 0 / 0.45)",
      );
    } finally {
      await handle.unmount();
    }
  });

  it("promotes universal attachments to chip bar, renders ComposerAttachmentTray, binds atomically on submit, and uses bounded doc fetch", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const listQueries: Array<Record<string, unknown>> = [];
    const uploadedFiles: string[] = [];
    const boundCalls: Array<{ readonly attachmentId: string; readonly documentId: string }> = [];
    const createdDocs: Array<{ readonly title?: string | undefined; readonly contentMarkdown?: string | undefined }> = [];

    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = (params) => {
      listQueries.push((params ?? {}) as Record<string, unknown>);
      return Promise.resolve([]);
    };
    let seq = 0;
    client.attachments.upload = (input) => {
      seq += 1;
      uploadedFiles.push(input.filename);
      const id = `att_qc_${seq}` as ReturnType<typeof makeTestDoc>["id"] & string;
      return Promise.resolve({
        attachment: {
          id: id as unknown as Parameters<typeof client.entityAttachments.bind>[0],
          workspaceId: makeTestSpace().workspaceId,
          mimeType: input.mimeType ?? "application/octet-stream",
          byteSize: input.data instanceof Uint8Array ? input.data.byteLength : 12,
          sha256: `sha_${seq}`,
          storageKey: `attachments/${input.filename}`,
          filename: input.filename,
          createdAt: new Date().toISOString(),
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        downloadUrl: `/api/v1/attachments/${id}/download`,
      });
    };
    client.entityAttachments.bind = (attachmentId, input) => {
      boundCalls.push({ attachmentId, documentId: input.entityId });
      return Promise.resolve({
        id: asEntityAttachmentId(`eat_${attachmentId}`),
        workspaceId: makeTestSpace().workspaceId,
        spaceId: asSpaceId("spc_work"),
        entityType: input.entityType,
        entityId: input.entityId,
        attachmentId,
        role: input.role ?? "inline",
        createdAt: new Date().toISOString(),
        deletedAt: null,
      });
    };
    client.documents.create = (input) => {
      createdDocs.push({ title: input.title, contentMarkdown: input.contentMarkdown });
      return Promise.resolve(makeTestDoc({ id: asDocumentId("doc_bound_1"), title: input.title ?? "Doc" }));
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "note", destination: "space" }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );

      await waitForCondition(() => (listQueries.length > 0 ? true : null), { label: "bounded doc list query" });
      expect(listQueries[0]?.limit).toBe(30);

      // Attach button sits directly on the primary chip bar beside Voice, and input has no image/* restriction.
      expect(dialog.querySelector('[data-testid="quick-capture-attach-btn"]')).not.toBeNull();
      const attachInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-attach-input"]');
      expect(attachInput).not.toBeNull();
      expect(attachInput?.getAttribute("accept")).toBeNull();
      expect(dialog.querySelector('[data-slot="segmented-control-indicator"]')).not.toBeNull();

      // Upload a PNG image and a ZIP archive via drop + paste onto the dialog surface.
      const form = dialog.querySelector("form")!;
      const imgFile = new File(["pngbytes"], "diagram.png", { type: "image/png" });
      const zipFile = new File(["zipbytes"], "bundle.zip", { type: "application/zip" });

      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", {
          value: { types: ["Files"], files: [imgFile] },
        });
        form.dispatchEvent(dropEvent);
      });

      await waitForCondition(
        () => (dialog.querySelector('[data-testid="quick-capture-attachment-tray"]') ? true : null),
        { label: "attachment tray visible after drop" },
      );

      act(() => {
        const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
        Object.defineProperty(pasteEvent, "clipboardData", {
          value: { files: [zipFile] },
        });
        form.dispatchEvent(pasteEvent);
      });

      await waitForCondition(
        () => (dialog.querySelector('[data-testid="quick-capture-attach-count"]')?.textContent?.trim() === "2" ? true : null),
        { label: "two attachments counted in primary chip badge" },
      );
      expect(uploadedFiles).toEqual(["diagram.png", "bundle.zip"]);

      // Drag enter with files displays the calm dropFilesHint overlay.
      act(() => {
        const dragEnter = new Event("dragenter", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dragEnter, "dataTransfer", {
          value: { types: ["Files"], files: [] },
        });
        form.dispatchEvent(dragEnter);
      });
      await waitForCondition(
        () => (dialog.querySelector('[data-testid="quick-capture-drop-overlay"]') ? true : null),
        { label: "drop overlay visible" },
      );
      act(() => {
        const dragLeave = new Event("dragleave", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dragLeave, "dataTransfer", {
          value: { types: ["Files"], files: [] },
        });
        form.dispatchEvent(dragLeave);
      });

      // Image item exposes inline-insert button once ready, non-image exposes file metadata.
      const insertBtn = await waitForCondition(
        () => dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-attachment-insert"]'),
        { label: "image inline insert button ready" },
      );
      click(insertBtn);
      await waitForCondition(
        () => (dialog.textContent?.includes("diagram.png") ? true : null),
        { label: "image inserted" },
      );

      // Submit Note without manually inserting bundle.zip inline: both attachments still bind atomically in SQLite!
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Release notes");
      const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]');
      click(submitBtn);

      await waitForCondition(() => (boundCalls.length === 2 ? true : null), { label: "atomic attachment bind" });
      expect(boundCalls).toEqual([
        { attachmentId: "att_qc_1", documentId: "doc_bound_1" },
        { attachmentId: "att_qc_2", documentId: "doc_bound_1" },
      ]);
      expect(createdDocs[0]?.title).toBe("Release notes");
    } finally {
      await handle.unmount();
    }
  });

  it("preserves non-image attachment links in task mode, binds to task entity, and clears attachments on create-more/remove", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const createdTaskPayloads: Array<{ readonly title?: string | undefined; readonly descriptionMarkdown?: string | undefined }> = [];
    const boundCalls: Array<{ readonly attachmentId: string; readonly entityType: string; readonly entityId: string }> = [];
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    let seq = 0;
    client.attachments.upload = (input) => {
      seq += 1;
      const id = `att_task_${seq}` as unknown as Parameters<typeof client.entityAttachments.bind>[0];
      return Promise.resolve({
        attachment: {
          id,
          workspaceId: makeTestSpace().workspaceId,
          mimeType: input.mimeType ?? "text/plain",
          byteSize: 64,
          sha256: `sha_${seq}`,
          storageKey: `attachments/${input.filename}`,
          filename: input.filename,
          createdAt: new Date().toISOString(),
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        downloadUrl: `/api/v1/attachments/${id}/download`,
      });
    };
    client.entityAttachments.bind = (attachmentId, input) => {
      boundCalls.push({ attachmentId, entityType: input.entityType, entityId: input.entityId });
      return Promise.resolve({
        id: asEntityAttachmentId(`eat_${attachmentId}`),
        workspaceId: makeTestSpace().workspaceId,
        spaceId: asSpaceId("spc_work"),
        entityType: input.entityType,
        entityId: input.entityId,
        attachmentId,
        role: input.role ?? "inline",
        createdAt: new Date().toISOString(),
        deletedAt: null,
      });
    };
    client.tasks.create = (input) => {
      createdTaskPayloads.push({ title: input.title, descriptionMarkdown: input.descriptionMarkdown });
      return Promise.resolve(
        makeTestTask({
          id: asTaskId("tsk_bound_1"),
          spaceId: input.spaceId,
          title: input.title,
          descriptionMarkdown: input.descriptionMarkdown ?? "",
        }),
      );
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "task", destination: "space" }}
        spaces={[makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );

      const form = dialog.querySelector("form")!;
      const txtFile = new File(["notes"], "notes.txt", { type: "text/plain" });
      const extraFile = new File(["dropme"], "extra.txt", { type: "text/plain" });
      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", {
          value: { types: ["Files"], files: [txtFile, extraFile] },
        });
        form.dispatchEvent(dropEvent);
      });

      await waitForCondition(
        () => (dialog.querySelectorAll('[data-testid="quick-capture-attachment-item"][data-attachment-status="ready"]').length === 2 ? true : null),
        { label: "two attachments ready" },
      );

      // Remove second attachment before submit.
      const removeBtns = dialog.querySelectorAll<HTMLButtonElement>('[data-testid="quick-capture-attachment-remove"]');
      click(removeBtns[1]);
      await waitForCondition(
        () => (dialog.querySelectorAll('[data-testid="quick-capture-attachment-item"]').length === 1 ? true : null),
        { label: "second attachment removed" },
      );

      // Enable Create more and submit task: notes.txt link is preserved & bound, then tray clears!
      const createMoreSwitch = dialog.querySelector<HTMLElement>("#quick-capture-create-more");
      click(createMoreSwitch);
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Follow up");
      const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]');
      click(submitBtn);

      await waitForCondition(() => (createdTaskPayloads.length === 1 ? true : null), { label: "task created" });
      expect(createdTaskPayloads[0]?.descriptionMarkdown).toContain("[notes.txt](/api/v1/attachments/att_task_1/download)");
      expect(boundCalls).toEqual([{ attachmentId: "att_task_1", entityType: "task", entityId: "tsk_bound_1" }]);
      await waitForCondition(
        () => (dialog.querySelector('[data-testid="quick-capture-attachment-tray"]') === null ? true : null),
        { label: "attachment tray cleared after create-more" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("shows smart single-PDF study import CTA when empty and calls client.pdf.upload", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const pdfUploads: string[] = [];
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.attachments.upload = (input) =>
      Promise.resolve({
        attachment: {
          id: "att_pdf_1" as unknown as Parameters<typeof client.entityAttachments.bind>[0],
          workspaceId: makeTestSpace().workspaceId,
          mimeType: "application/pdf",
          byteSize: 2048,
          sha256: "sha_pdf",
          storageKey: "attachments/paper.pdf",
          filename: input.filename,
          createdAt: new Date().toISOString(),
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        downloadUrl: "/api/v1/attachments/att_pdf_1/download",
      });
    client.pdf.upload = (input) => {
      pdfUploads.push(input.filename ?? "");
      return Promise.resolve({
        asset: {
          id: asDocumentAssetId("ast_pdf_1"),
          workspaceId: makeTestSpace().workspaceId,
          attachmentId: "att_pdf_1" as unknown as Parameters<typeof client.entityAttachments.bind>[0],
          companionDocumentId: asDocumentId("doc_pdf_study_1"),
          assetKind: "pdf",
          pageCount: 12,
          annotations: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          filename: null,
          mimeType: null,
          byteSize: null,
        },
        document: makeTestDoc({ id: asDocumentId("doc_pdf_study_1"), title: "Paper" }),
        nodes: [],
        downloadUrl: "/api/v1/pdf-assets/ast_pdf_1/file",
      });
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "note", destination: "space" }}
        spaces={[makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );
      const form = dialog.querySelector("form")!;
      const pdfFile = new File(["%PDF-1.4"], "paper.pdf", { type: "application/pdf" });
      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", {
          value: { types: ["Files"], files: [pdfFile] },
        });
        form.dispatchEvent(dropEvent);
      });

      const cta = await waitForCondition(
        () => dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-import-pdf-cta"]'),
        { label: "single-PDF study CTA" },
      );
      expect(cta.textContent).toContain("Import as PDF study");
      click(cta);

      await waitForCondition(() => (pdfUploads.length === 1 ? true : null), { label: "pdf.upload called" });
      expect(pdfUploads).toEqual(["paper.pdf"]);
    } finally {
      await handle.unmount();
    }
  });

  it("shows the background extraction toast instead of 0 pages when single-PDF import returns pageCount 0", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastTitles: string[] = [];
    const originalAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((options: Parameters<typeof toastManager.add>[0]) => {
      if (typeof options.title === "string") toastTitles.push(options.title);
      return originalAdd(options);
    }) as typeof toastManager.add;
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.attachments.upload = (input) =>
      Promise.resolve({
        attachment: {
          id: asAttachmentId("att_pdf_processing_1"),
          workspaceId: makeTestSpace().workspaceId,
          mimeType: "application/pdf",
          byteSize: 2048,
          sha256: "sha_pdf_processing",
          storageKey: "attachments/processing.pdf",
          filename: input.filename,
          createdAt: new Date().toISOString(),
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        downloadUrl: "/api/v1/attachments/att_pdf_processing_1/download",
      });
    client.pdf.upload = () =>
      Promise.resolve({
        asset: {
          id: asDocumentAssetId("ast_pdf_processing_1"),
          workspaceId: makeTestSpace().workspaceId,
          attachmentId: asAttachmentId("att_pdf_processing_1"),
          companionDocumentId: asDocumentId("doc_pdf_processing_1"),
          assetKind: "pdf",
          pageCount: 0,
          annotations: [],
          extractedPages: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          filename: null,
          mimeType: null,
          byteSize: null,
        },
        document: makeTestDoc({ id: asDocumentId("doc_pdf_processing_1"), title: "Processing" }),
        nodes: [],
        downloadUrl: "/api/v1/pdf-assets/ast_pdf_processing_1/file",
      });

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "note", destination: "space" }}
        spaces={[makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );
      const form = dialog.querySelector("form")!;
      const pdfFile = new File(["%PDF-1.4"], "processing.pdf", { type: "application/pdf" });
      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", {
          value: { types: ["Files"], files: [pdfFile] },
        });
        form.dispatchEvent(dropEvent);
      });
      const cta = await waitForCondition(
        () => dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-import-pdf-cta"]'),
        { label: "single-PDF study CTA" },
      );
      click(cta);
      await waitForCondition(
        () => (toastTitles.includes(enUS.pdfStudy.uploadPdfProcessingToast) ? true : null),
        { label: "background extraction toast" },
      );
      expect(toastTitles).toContain(enUS.pdfStudy.uploadPdfProcessingToast);
      expect(toastTitles.join(" ")).not.toContain("0 pages");
    } finally {
      toastManager.add = originalAdd;
      await handle.unmount();
    }
  });

  it("renders selected tags with TagPill workspace colors, loads candidates from useInkadeTags with doc fallback, and resets synchronously without flicker on Create more", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const createdDocs: Array<{ readonly title?: string | undefined; readonly tags?: readonly string[] | undefined }> = [];
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.tags.list = () =>
      Promise.resolve([
        {
          workspaceId: asWorkspaceId("ws_default"),
          tagKey: "roadmap",
          displayName: "roadmap",
          color: "amber",
          icon: null,
          description: "",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          count: 9,
        },
      ]);
    client.documents.create = (input) => {
      createdDocs.push({ title: input.title, tags: input.tags });
      return Promise.resolve(makeTestDoc({ id: asDocumentId("doc_cm_1"), title: input.title ?? "Note" }));
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "note", destination: "space", spaceId: asSpaceId("spc_work"), text: "Initial body for reset" }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );

      await waitForCondition(() => (findButton(dialog, "Add tags") ? true : null), { label: "Add tags on task outer chip bar" });
      click(findButton(dialog, "Add tags"));
      const tagsInput = await waitForCondition(
        () => dialog.querySelector<HTMLInputElement>("#quick-capture-tags-input"),
        { label: "tags input revealed" },
      );

      // Focus the single-box TagChipsInput to open candidate suggestions from useInkadeTags().
      act(() => {
        tagsInput.focus();
      });
      await waitForCondition(
        () => (harness!.document.body.textContent?.includes("roadmap") ? true : null),
        { label: "workspace tag candidate from useInkadeTags" },
      );
      // Commit tag via comma delimiter into TagChipsInput to verify TagPill rendering + removal.
      typeInto(tagsInput, "roadmap,");

      const pill = await waitForCondition(
        () => dialog.querySelector<HTMLElement>('[data-slot="tag-pill"]'),
        { label: "selected tag rendered as TagPill" },
      );
      expect(pill.getAttribute("data-tag-color")).toBe("amber");
      expect(pill.textContent).toContain("roadmap");

      const removeTagBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Remove tag roadmap"]');
      expect(removeTagBtn).not.toBeNull();
      click(removeTagBtn);
      await waitForCondition(
        () => (dialog.querySelector('[data-slot="tag-pill"]') === null ? true : null),
        { label: "TagPill removed on button click" },
      );

      // Re-select tag via comma/paste to verify Create more keeps space & tag context while resetting synchronously.
      typeInto(tagsInput, "roadmap,");
      await waitForCondition(
        () => dialog.querySelector<HTMLElement>('[data-slot="tag-pill"]'),
        { label: "roadmap tag re-applied" },
      );

      click(dialog.querySelector<HTMLElement>("#quick-capture-create-more"));
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Zero flicker note");
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));

      const bodyContainer = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-composer-body"]');
      expect(bodyContainer).not.toBeNull();
      await waitForCondition(
        () =>
          createdDocs.length === 1 &&
          titleInput?.value === "" &&
          !dialog.textContent?.includes("Initial body for reset")
            ? true
            : null,
        { label: "composer body resets synchronously on Create more" },
      );
      expect(bodyContainer!.getAttribute("data-resetting")).toBeNull();
      expect(bodyContainer!.className).not.toContain("opacity-0");
      expect(bodyContainer!.className).not.toContain("-translate-y-1");
      expect(dialog.querySelector('[data-created="true"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')?.textContent).toContain("Work");
      expect(dialog.querySelector('[data-slot="tag-pill"]')?.textContent).toContain("roadmap");
      expect(createdDocs[0]?.title).toBe("Zero flicker note");
      expect(createdDocs[0]?.tags).toEqual(["roadmap"]);
    } finally {
      await handle.unmount();
    }
  });

  it("falls back to aggregateTagCounts from composerDocs when useInkadeTags returns empty", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);
    client.documents.list = () =>
      Promise.resolve([makeTestDoc({ id: asDocumentId("doc_tag_fb"), tags: ["offline-tag"] })]);

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "note", destination: "space" }}
        spaces={[makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );
      await waitForCondition(() => (findButton(dialog, "Add tags") ? true : null), { label: "Add tags on task outer chip bar" });
      click(findButton(dialog, "Add tags"));
      const tagsInput = await waitForCondition(
        () => dialog.querySelector<HTMLInputElement>("#quick-capture-tags-input"),
        { label: "tags input revealed for fallback" },
      );
      act(() => {
        tagsInput.focus();
      });
      await waitForCondition(
        () => (harness!.document.body.textContent?.includes("offline-tag") ? true : null),
        { label: "fallback tag candidate from composerDocs" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("expands and collapses in place on desktop Task mode without losing task fields or navigating, and resets on close", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);

    function ControlledHost(): React.ReactElement {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button data-testid="reopen-capture" onClick={() => setOpen(true)} type="button">
            Reopen
          </button>
          <QuickCaptureDrawer
            onOpenChange={setOpen}
            open={open}
            prefill={{ intent: "task", destination: "space", spaceId: asSpaceId("spc_work") }}
            spaces={[
              makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
              makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
            ]}
          />
        </>
      );
    }

    const router = createCaptureRouter(<ControlledHost />);
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );

      // Fill title, schedule, and priority in Task mode.
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "In-place expanded task");

      click(dialog.querySelector<HTMLButtonElement>('button[aria-label="Schedule"]'));
      const todayOption = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-picker-option="today"]'),
        { label: "Today schedule option" },
      );
      click(todayOption);

      click(dialog.querySelector<HTMLButtonElement>('button[aria-label="Priority"]'));
      const p1Option = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-picker-option="p1"]'),
        { label: "P1 priority option" },
      );
      click(p1Option);

      const expandBtn = dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-expand-toggle"]');
      expect(expandBtn).not.toBeNull();
      expect(expandBtn!.getAttribute("data-expanded")).toBe("false");
      expect(expandBtn!.getAttribute("aria-label")).toBe("Expand");
      expect(dialog.getAttribute("data-expanded")).toBe("false");
      expect(dialog.className).toContain("max-w-[680px]");
      expect(dialog.className).toContain("sm:top-[12vh]");
      expect(dialog.className).toContain("transition-[max-width,top,height]");
      expect(dialog.className).toContain("duration-[var(--duration-slow)]");
      expect(dialog.className).toContain("ease-[var(--ease-emphasized)]");
      expect(dialog.className).toContain("motion-reduce:transition-none");

      // Expand in place.
      click(expandBtn);
      await waitForCondition(
        () => (dialog.getAttribute("data-expanded") === "true" ? true : null),
        { label: "dialog expanded in place" },
      );
      expect(expandBtn!.getAttribute("data-expanded")).toBe("true");
      expect(expandBtn!.getAttribute("aria-label")).toBe("Collapse");
      expect(expandBtn!.getAttribute("title")).toBe("Collapse");
      expect(dialog.className).toContain("max-w-[820px]");
      expect(dialog.className).toContain("sm:top-[6vh]");
      expect(dialog.className).toContain("h-[88dvh]");
      expect(dialog.className).toContain("max-h-[88dvh]");

      const composerSurface = dialog.querySelector<HTMLElement>('[data-slot="inkade-rich-composer-surface"]');
      expect(composerSurface?.className).toContain("flex-1");
      expect(composerSurface?.className).toContain("min-h-[320px]");

      // Must stay on Task tab, keep all entered fields/chips, and never navigate away.
      expect(router.state.location.pathname).toBe("/");
      expect(dialog.querySelector('[data-testid="quick-capture-intent-tabs"] [data-intent="task"]')?.getAttribute("aria-pressed")).toBe("true");
      expect(titleInput?.value).toBe("In-place expanded task");
      expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Schedule"]')?.textContent).toContain("Today");
      expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Priority"]')?.textContent).toContain("P1 Urgent");
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')?.textContent).toContain("Work");

      // Collapse back in place.
      click(expandBtn);
      await waitForCondition(
        () => (dialog.getAttribute("data-expanded") === "false" ? true : null),
        { label: "dialog collapsed in place" },
      );
      expect(expandBtn!.getAttribute("data-expanded")).toBe("false");
      expect(expandBtn!.getAttribute("aria-label")).toBe("Expand");
      expect(dialog.className).toContain("max-w-[680px]");
      expect(dialog.className).toContain("sm:top-[12vh]");
      expect(titleInput?.value).toBe("In-place expanded task");
      expect(router.state.location.pathname).toBe("/");

      // Expand again, close via Cancel, and verify reopening resets expanded to false.
      click(expandBtn);
      await waitForCondition(
        () => (dialog.getAttribute("data-expanded") === "true" ? true : null),
        { label: "dialog re-expanded before close" },
      );
      click(findButton(dialog, "Cancel"));
      await waitForCondition(
        () => (harness!.document.body.querySelector('[data-testid="quick-capture-dialog"]') === null ? true : null),
        { label: "dialog closed" },
      );

      click(harness.document.body.querySelector<HTMLButtonElement>('[data-testid="reopen-capture"]'));
      const reopenedDialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "dialog reopened" },
      );
      expect(reopenedDialog.getAttribute("data-expanded")).toBe("false");
      expect(
        reopenedDialog.querySelector('[data-testid="quick-capture-expand-toggle"]')?.getAttribute("data-expanded"),
      ).toBe("false");
    } finally {
      await handle.unmount();
    }
  });

  it("shows expandToFullDraft in split-button dropdown only in Note+Space mode and hides it in Task mode", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { intent: "task", destination: "space" } });
    try {
      const splitBtn = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-split-button"]');
      expect(splitBtn).not.toBeNull();
      const dropdownTrigger = splitBtn!.querySelector<HTMLButtonElement>('button[aria-label="More create options"]');
      expect(dropdownTrigger).not.toBeNull();

      // F-P2-07: In empty Task mode, submit & dropdown trigger are disabled until a title is entered.
      const submitBtn = splitBtn!.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(submitBtn?.disabled).toBe(true);
      expect(dropdownTrigger!.disabled).toBe(true);

      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput).not.toBeNull();
      typeInto(titleInput!, "Task with title");
      await waitForCondition(() => (dropdownTrigger!.disabled ? null : true), {
        label: "split-button enabled after entering task title",
      });

      // In Task mode, dropdown must not expose Expand to full draft.
      click(dropdownTrigger);
      const taskMenu = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[role="menu"]'),
        { label: "split-button menu in Task mode" },
      );
      expect(taskMenu.textContent).toContain("Create task");
      expect(taskMenu.textContent).not.toContain("Expand to full draft");

      // Close menu, switch to Note+Space mode, and verify Expand to full draft appears.
      click(dropdownTrigger);
      await waitForCondition(
        () => (harness!.document.body.querySelector('[role="menu"]') === null ? true : null),
        { label: "task menu closed" },
      );

      const noteTab = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-intent-tabs"] [data-intent="note"]');
      click(noteTab);
      await selectDestinationOption(harness!.document, dialog, "space");
      click(dropdownTrigger);
      const noteMenu = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[role="menu"]'),
        { label: "split-button menu in Note mode" },
      );
      expect(noteMenu.textContent).toContain("Expand to full draft");
    } finally {
      await handle.unmount();
    }
  });

  it("resets Task Create More synchronously with zero resetting flicker, keeping space/priority/schedule/tags and emitting toast feedback", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastTitles: string[] = [];
    const origToastAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      if (typeof opts?.title === "string") toastTitles.push(opts.title);
      return origToastAdd(opts);
    }) as typeof toastManager.add;

    const createdPayloads: Array<{
      readonly title: string;
      readonly spaceId?: string | undefined;
      readonly priority?: string | null | undefined;
      readonly scheduledDate?: string | null | undefined;
    }> = [];
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.tasks.create = (input) => {
      const taskTitle = input.title ?? "";
      createdPayloads.push({
        title: taskTitle,
        spaceId: input.spaceId,
        priority: input.priority ?? null,
        scheduledDate: input.scheduledDate ?? null,
      });
      return Promise.resolve(
        makeTestTask({
          id: asTaskId("tsk_cm_1"),
          spaceId: input.spaceId,
          title: taskTitle,
          priority: input.priority ?? "none",
          scheduledDate: input.scheduledDate ?? null,
        }),
      );
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "task", destination: "space", spaceId: asSpaceId("spc_work") }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );

      click(dialog.querySelector<HTMLElement>("#quick-capture-create-more"));
      click(dialog.querySelector<HTMLButtonElement>('button[aria-label="Schedule"]'));
      click(
        await waitForCondition(
          () => harness!.document.body.querySelector<HTMLElement>('[data-picker-option="today"]'),
          { label: "Today schedule option" },
        ),
      );
      click(dialog.querySelector<HTMLButtonElement>('button[aria-label="Priority"]'));
      click(
        await waitForCondition(
          () => harness!.document.body.querySelector<HTMLElement>('[data-picker-option="p1"]'),
          { label: "P1 priority option" },
        ),
      );
      await waitForCondition(() => (findButton(dialog, "Add tags") ? true : null), { label: "Add tags on task outer chip bar" });
      click(findButton(dialog, "Add tags"));
      const tagsInput = await waitForCondition(
        () => dialog.querySelector<HTMLInputElement>('input[placeholder*="idea"]'),
        { label: "tags input revealed" },
      );
      typeInto(tagsInput, "sprint");

      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Batch task alpha");
      const bodyContainer = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-composer-body"]');
      expect(bodyContainer).not.toBeNull();

      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));

      await waitForCondition(
        () => (createdPayloads.length === 1 && titleInput?.value === "" ? true : null),
        { label: "task submitted and synchronously reset" },
      );
      expect(createdPayloads[0]?.title).toBe("Batch task alpha");
      expect(createdPayloads[0]?.spaceId).toBe("spc_work");
      expect(createdPayloads[0]?.priority).toBe("p1");
      expect(createdPayloads[0]?.scheduledDate).toBeTruthy();

      expect(bodyContainer!.getAttribute("data-resetting")).toBeNull();
      expect(bodyContainer!.className).not.toContain("opacity-0");
      expect(bodyContainer!.className).not.toContain("-translate-y-1");
      expect(dialog.querySelector('[data-created="true"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-intent-tabs"] [data-intent="task"]')?.getAttribute("aria-pressed")).toBe("true");
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')?.textContent).toContain("Work");
      expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Priority"]')?.textContent).toContain("P1 Urgent");
      expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Schedule"]')?.textContent).toContain("Today");
      expect(dialog.querySelector('[data-slot="tag-pill"]')?.textContent).toContain("sprint");
      expect(toastTitles.some((msg) => msg.includes("Created"))).toBe(true);
    } finally {
      toastManager.add = origToastAdd;
      await handle.unmount();
    }
  });

  it("does not render the expand toggle in mobile Drawer mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const mobileSpaces = [makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })];
    const mobilePrefill: QuickCapturePrefill = { intent: "task", destination: "space" };
    const noop = (): void => undefined;
    const noopNav = (_docId: string): void => undefined;
    const noopKeyDown = (_event: React.KeyboardEvent): void => undefined;
    const noopOpenChange = (_open: boolean): void => undefined;

    function MobileSurfaceHost(): React.ReactElement {
      const ingest = useQuickCaptureIngest({
        open: true,
        spaces: mobileSpaces,
        prefill: mobilePrefill,
        expanded: false,
        onToggleExpanded: noop,
        createMore: false,
        onToggleCreateMore: noopOpenChange,
        onClose: noop,
      });
      const guard = useDraftCloseGuard(ingest.draft.hasDraftContent, noopOpenChange, { open: true });
      return (
        <QuickCaptureProvider value={ingest}>
          <QuickCaptureSurface
            fields={<QuickCaptureFormFields onNavigateDoc={noopNav} />}
            guard={guard}
            isMobile
            onKeyDownCapture={noopKeyDown}
            onOpenChange={noopOpenChange}
            open
          />
        </QuickCaptureProvider>
      );
    }

    const router = createCaptureRouter(<MobileSurfaceHost />);
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const mobileBody = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-composer-body"]'),
        { label: "mobile quick capture drawer body" },
      );
      expect(mobileBody).not.toBeNull();
      expect(harness.document.body.querySelector('[data-testid="quick-capture-expand-toggle"]')).toBeNull();
      expect(harness.document.body.querySelector('[data-testid="quick-capture-dialog"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("retains local originals after a reclaimed attachment bind failure and re-uploads & binds without creating a second document", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const uploadedFiles: string[] = [];
    const boundAttempts: string[] = [];
    const createdDocs: string[] = [];
    let uploadSeq = 0;
    let bindSeq = 0;

    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.attachments.upload = (input) => {
      uploadSeq += 1;
      uploadedFiles.push(input.filename);
      const id = asAttachmentId(`att_recover_${uploadSeq}`);
      return Promise.resolve({
        attachment: {
          id,
          workspaceId: makeTestSpace().workspaceId,
          mimeType: input.mimeType ?? "application/octet-stream",
          byteSize: input.data instanceof Uint8Array ? input.data.byteLength : 12,
          sha256: `sha_${uploadSeq}`,
          storageKey: `attachments/${input.filename}`,
          filename: input.filename,
          createdAt: new Date().toISOString(),
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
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
        workspaceId: makeTestSpace().workspaceId,
        spaceId: asSpaceId("spc_work"),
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
      return Promise.resolve(
        makeTestDoc({ id: asDocumentId("doc_recover_1"), title: input.title ?? "Recover" }),
      );
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "note", destination: "space" }}
        spaces={[makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );
      const form = dialog.querySelector("form")!;
      const file = new File(["draft-payload"], "draft.txt", { type: "text/plain" });
      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", {
          value: { types: ["Files"], files: [file] },
        });
        form.dispatchEvent(dropEvent);
      });
      await waitForCondition(
        () => (dialog.querySelector('[data-testid="quick-capture-attach-count"]')?.textContent?.trim() === "1" ? true : null),
        { label: "attachment staged" },
      );
      await waitForCondition(
        () => (dialog.querySelector('[data-attachment-status="ready"]') ? true : null),
        { label: "attachment upload ready" },
      );

      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Recover me");
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
      // Binding fails terminally: the drawer stays open, the tray shows the recovery CTA, and the
      // committed body is never re-created by a blind retry.
      const recovery = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-attachment-bind-recovery"]'),
        { label: "attachment bind recovery banner" },
      );
      expect(recovery).not.toBeNull();
      expect(createdDocs).toEqual(["Recover me"]);
      expect(uploadedFiles).toEqual(["draft.txt"]);
      expect(dialog.querySelector('[data-testid="quick-capture-attachment-item"]')).not.toBeNull();

      click(
        harness.document.body.querySelector<HTMLButtonElement>('[data-testid="quick-capture-attachment-bind-retry"]'),
      );
      await waitForCondition(() => (boundAttempts.length === 2 ? true : null), {
        label: "attachment re-uploaded and bound",
      });

      expect(uploadedFiles).toEqual(["draft.txt", "draft.txt"]);
      expect(boundAttempts).toEqual([
        "att_recover_1->doc_recover_1",
        "att_recover_2->doc_recover_1",
      ]);
      expect(createdDocs).toEqual(["Recover me"]);
    } finally {
      await handle.unmount();
    }
  });

  it("displays concrete destination summary for each mode and follows active historical daily date", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "note", destination: "daily", spaceId: asSpaceId("spc_work") }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
      ["/daily/2026-04-10"],
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );
      const dest = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-destination"]');
      expect(dest?.textContent).toContain("2026-04-10");

      await selectDestinationOption(harness.document, dialog, "space");
      expect(dialog.querySelector('[data-testid="quick-capture-destination"]')?.textContent).toContain("Work");
      const tabs = [...dialog.querySelectorAll<HTMLElement>('[data-testid="quick-capture-intent-tabs"] [data-intent]')];
      click(tabs[1]);
      expect(dialog.querySelector('[data-testid="quick-capture-destination"]')?.textContent).toContain("Work");
      click(tabs[0]);
      await selectDestinationOption(harness.document, dialog, "inbox");
      expect(dialog.querySelector('[data-testid="quick-capture-destination"]')?.textContent).toContain("Inbox");
    } finally {
      await handle.unmount();
    }
  });

  it("confirms before dropping non-inheritable attachments or task-only fields on mode switch, preserving text either way", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.attachments.upload = (input) =>
      Promise.resolve({
        attachment: {
          id: asAttachmentId("att_switch_1"),
          workspaceId: makeTestSpace().workspaceId,
          mimeType: input.mimeType ?? "text/plain",
          byteSize: 12,
          sha256: "sha_sw",
          storageKey: `attachments/${input.filename}`,
          filename: input.filename,
          createdAt: new Date().toISOString(),
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        downloadUrl: "/api/v1/attachments/att_switch_1/download",
      });

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "task", destination: "space", spaceId: asSpaceId("spc_work") }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );

      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Keep this shared title");
      click(dialog.querySelector<HTMLButtonElement>('button[aria-label="Priority"]'));
      click(
        await waitForCondition(
          () => harness!.document.body.querySelector<HTMLElement>('[data-picker-option="p1"]'),
          { label: "P1 priority option" },
        ),
      );

      // Switching away from task with task-only priority set prompts confirmation.
      const tabs = [...dialog.querySelectorAll<HTMLElement>('[data-testid="quick-capture-intent-tabs"] [data-intent]')];
      click(tabs[0]);
      const warningBar = await waitForCondition(
        () => dialog.querySelector<HTMLElement>('[data-testid="quick-capture-mode-switch-bar"]'),
        { label: "mode switch warning bar for task fields" },
      );
      expect(warningBar.textContent).toContain("Task-only fields");
      expect(tabs[1]?.getAttribute("aria-pressed")).toBe("true");

      // Cancelling keeps intent and priority intact.
      click(dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-mode-switch-cancel"]'));
      expect(tabs[1]?.getAttribute("aria-pressed")).toBe("true");
      expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Priority"]')?.textContent).toContain("P1 Urgent");

      // Confirming switches to Note and preserves the shared title.
      click(tabs[0]);
      click(
        await waitForCondition(
          () => dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-mode-switch-confirm"]'),
          { label: "confirm mode switch button" },
        ),
      );
      expect(tabs[0]?.getAttribute("aria-pressed")).toBe("true");
      expect(dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]')?.value).toBe(
        "Keep this shared title",
      );

      // Attach a file in Note mode, then attempt switching destination to Daily: prompts attachment warning.
      const form = dialog.querySelector("form")!;
      const file = new File(["payload"], "spec.txt", { type: "text/plain" });
      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", {
          value: { types: ["Files"], files: [file] },
        });
        form.dispatchEvent(dropEvent);
      });
      await waitForCondition(
        () => (dialog.querySelector('[data-attachment-status="ready"]') ? true : null),
        { label: "attachment staged" },
      );
      await selectDestinationOption(harness.document, dialog, "daily");
      const attachWarning = await waitForCondition(
        () => dialog.querySelector<HTMLElement>('[data-testid="quick-capture-mode-switch-bar"]'),
        { label: "mode switch warning bar for attachments" },
      );
      expect(attachWarning.textContent).toContain("Attached files");
      expect(tabs[0]?.getAttribute("aria-pressed")).toBe("true");

      click(dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-mode-switch-cancel"]'));
      expect(dialog.querySelector('[data-testid="quick-capture-attachment-item"]')).not.toBeNull();

      // Remove attachment, switch to Daily, enable Mark as to-do inside More properties, then verify leaving Daily prompts confirmation.
      click(dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-attachment-remove"]'));
      await waitForCondition(
        () => (dialog.querySelector('[data-testid="quick-capture-attachment-item"]') === null ? true : null),
        { label: "attachment removed" },
      );
      await selectDestinationOption(harness.document, dialog, "daily");
      click(dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-more-props-toggle"]'));
      const todoChip = await waitForCondition(
        () => findButton(dialog, "Mark as to-do"),
        { label: "Mark as to-do chip inside daily More properties" },
      );
      click(todoChip);
      click(tabs[1]);
      const dailyTodoWarning = await waitForCondition(
        () => dialog.querySelector<HTMLElement>('[data-testid="quick-capture-mode-switch-bar"]'),
        { label: "daily todo switch warning bar" },
      );
      expect(dailyTodoWarning.textContent).toContain("Mark as to-do");
      click(dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-mode-switch-cancel"]'));
      expect(tabs[0]?.getAttribute("aria-pressed")).toBe("true");
    } finally {
      await handle.unmount();
    }
  });

  it("removes a failed attachment to clear bind recovery deadlock and retries safely when upload throws", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let uploadSeq = 0;
    const uploadedNames: string[] = [];
    const bindCalls: string[] = [];
    let failInitialBind = true;
    let throwDuringRetryBind = false;
    let failSecondUpload = false;
    const errorCalls: unknown[] = [];
    const errorSpy = spyOn(inkadeNotifier, "error").mockImplementation((message) => {
      errorCalls.push(message);
    });

    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.attachments.upload = (input) => {
      if (failSecondUpload && input.filename === "b.txt") {
        return Promise.reject(new InkadeApiError(503, "UNAVAILABLE", "Upload outage"));
      }
      uploadSeq += 1;
      uploadedNames.push(input.filename);
      const id = asAttachmentId(`att_rec_${uploadSeq}`);
      return Promise.resolve({
        attachment: {
          id,
          workspaceId: makeTestSpace().workspaceId,
          mimeType: input.mimeType ?? "application/octet-stream",
          byteSize: input.data instanceof Uint8Array ? input.data.byteLength : 10,
          sha256: `sha_${uploadSeq}`,
          storageKey: `attachments/${input.filename}`,
          filename: input.filename,
          createdAt: new Date().toISOString(),
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        downloadUrl: `/api/v1/attachments/${id}/download`,
      });
    };
    client.entityAttachments.bind = (attachmentId, input) => {
      bindCalls.push(attachmentId);
      if (throwDuringRetryBind) {
        return Promise.reject(new Error("Unexpected transport crash"));
      }
      if (failInitialBind) {
        return Promise.reject(
          new InkadeApiError(404, "NOT_FOUND", "Attachment was reclaimed", {
            attachmentStatus: "reclaimed",
            attachmentId,
          }),
        );
      }
      return Promise.resolve({
        id: asEntityAttachmentId(`eat_${attachmentId}`),
        workspaceId: makeTestSpace().workspaceId,
        spaceId: asSpaceId("spc_work"),
        entityType: input.entityType,
        entityId: input.entityId,
        attachmentId,
        role: input.role ?? "inline",
        createdAt: new Date().toISOString(),
        deletedAt: null,
      });
    };
    client.documents.create = (input) =>
      Promise.resolve(
        makeTestDoc({ id: asDocumentId("doc_unlock_1"), title: input.title ?? "Unlock doc" }),
      );

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "note", destination: "space" }}
        spaces={[makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );
      const form = dialog.querySelector("form")!;
      const fileA = new File(["aaa"], "a.txt", { type: "text/plain" });
      const fileB = new File(["bbb"], "b.txt", { type: "text/plain" });
      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", {
          value: { types: ["Files"], files: [fileA, fileB] },
        });
        form.dispatchEvent(dropEvent);
      });
      await waitForCondition(
        () => (dialog.querySelectorAll('[data-attachment-status="ready"]').length === 2 ? true : null),
        { label: "two attachments ready" },
      );

      typeInto(
        dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]')!,
        "Recover two attachments",
      );
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));

      await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>(
            '[data-testid="quick-capture-attachment-bind-recovery"]',
          ),
        { label: "bind recovery active after both binds fail" },
      );

      // Retry #1: a.txt re-uploads (att_rec_3), b.txt upload rejects, bind fails transiently.
      // Must catch cleanly (zero unhandled rejection), notify error, and retain att_rec_3 for a.txt.
      failInitialBind = false;
      failSecondUpload = true;
      throwDuringRetryBind = true;
      click(
        harness.document.body.querySelector<HTMLButtonElement>(
          '[data-testid="quick-capture-attachment-bind-retry"]',
        ),
      );
      await waitForCondition(() => (errorCalls.length === 1 ? true : null), {
        label: "retry failure surfaced via notifier without unhandled rejection",
      });

      // Wait until retry finished settling (`rebindingAttachments === false`), then retry #2:
      // b.txt upload still fails, a.txt binds directly with preserved att_rec_3 without re-uploading a.txt!
      failSecondUpload = true;
      throwDuringRetryBind = false;
      await waitForCondition(
        () =>
          !harness!.document.body
            .querySelector<HTMLButtonElement>('[data-testid="quick-capture-attachment-bind-retry"]')
            ?.disabled
            ? true
            : null,
        { label: "retry button re-enabled" },
      );
      click(
        harness.document.body.querySelector<HTMLButtonElement>(
          '[data-testid="quick-capture-attachment-bind-retry"]',
        ),
      );
      await waitForCondition(
        () =>
          bindCalls.includes("att_rec_3") &&
          errorCalls.length >= 2 &&
          !harness!.document.body.querySelector<HTMLButtonElement>(
            '[data-testid="quick-capture-attachment-bind-retry"]',
          )?.disabled
            ? true
            : null,
        { label: "a.txt bound using retained att_rec_3 without re-upload and retry settled" },
      );
      expect(uploadedNames).toEqual(["a.txt", "b.txt", "a.txt"]);

      // Removing remaining failed b.txt clears pendingBindRecovery deadlock so drawer unlocks.
      const removeButtons = dialog.querySelectorAll<HTMLButtonElement>(
        '[data-testid="quick-capture-attachment-remove"]',
      );
      const bRemoveBtn = removeButtons[removeButtons.length - 1];
      click(bRemoveBtn);
      expect(
        harness.document.body.querySelector('[data-testid="quick-capture-attachment-bind-recovery"]') ===
        null,
      ).toBe(true);
    } finally {
      errorSpy.mockRestore();
      await handle.unmount();
    }
  });

  it("auto-clears markEscape after the event turn and clears attachments + pendingModeSwitch on prefill reopen or non-retained close", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastTitles: string[] = [];
    const origToastAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      if (typeof opts.title === "string") toastTitles.push(opts.title);
      return origToastAdd(opts);
    }) as typeof toastManager.add;

    // 1. markEscape() auto-resets after turn so a subsequent outside close isn't misclassified as Escape
    let latestGuard!: ReturnType<typeof useDraftCloseGuard>;
    const openChanges: boolean[] = [];
    function GuardProbe({ open, dirty }: { readonly open: boolean; readonly dirty: boolean }) {
      const guard = useDraftCloseGuard(dirty, (next) => openChanges.push(next), { open });
      latestGuard = guard;
      return <div data-bar={String(guard.draftBarOpen)} />;
    }

    const guardHandle = await renderWithApp(<GuardProbe dirty open />, { container: harness.container });
    try {
      act(() => {
        latestGuard.markEscape();
      });
      await new Promise((r) => setTimeout(r, 15));
      act(() => {
        latestGuard.handleOpenChange(false);
      });
      expect(latestGuard.draftBarOpen).toBe(true);
      expect(openChanges).toEqual([]);
      expect(toastTitles).toEqual([]);
    } finally {
      await guardHandle.unmount();
    }

    // 2. QuickCaptureDrawer clears attachments + pendingModeSwitch on non-retained close and prefill reopen
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.attachments.upload = (input) => {
      const id = asAttachmentId("att_clear_1");
      return Promise.resolve({
        attachment: {
          id,
          workspaceId: makeTestSpace().workspaceId,
          mimeType: input.mimeType ?? "application/octet-stream",
          byteSize: 4,
          sha256: "sha_clear",
          storageKey: `attachments/${input.filename}`,
          filename: input.filename,
          createdAt: new Date().toISOString(),
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        downloadUrl: `/api/v1/attachments/${id}/download`,
      });
    };

    const spaces = [makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })];
    let setDrawerState!: (next: { readonly open: boolean; readonly prefill: QuickCapturePrefill | null }) => void;

    function DrawerHost() {
      const [drawer, setDrawer] = useState<{
        readonly open: boolean;
        readonly prefill: QuickCapturePrefill | null;
      }>({ open: true, prefill: null });
      setDrawerState = setDrawer;
      return (
        <QuickCaptureDrawer
          onOpenChange={(next) => setDrawer((prev) => ({ ...prev, open: next }))}
          open={drawer.open}
          prefill={drawer.prefill}
          spaces={spaces}
        />
      );
    }

    const router = createCaptureRouter(<DrawerHost />);
    const drawerHandle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "drawer dialog ready" },
      );
      const form = dialog.querySelector("form")!;
      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", {
          value: { types: ["Files"], files: [new File(["data"], "note.txt", { type: "text/plain" })] },
        });
        form.dispatchEvent(dropEvent);
      });
      await waitForCondition(
        () => (dialog.querySelectorAll('[data-attachment-status="ready"]').length === 1 ? true : null),
        { label: "attachment staged" },
      );

      // Switch from current destination to daily -> opens pendingCaptureSwitch confirmation bar
      await selectDestinationOption(harness.document, dialog, "daily");
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="quick-capture-mode-switch-bar"]'),
        { label: "mode switch confirm bar shown" },
      );

      // Reopen with prefill -> synchronously clears attachments and pendingCaptureSwitch
      act(() => {
        setDrawerState({ open: true, prefill: { intent: "note", destination: "space", title: "Prefilled Title" } });
      });
      await waitForCondition(
        () =>
          dialog.querySelectorAll('[data-attachment-status]').length === 0 &&
          harness!.document.body.querySelector('[data-testid="quick-capture-mode-switch-bar"]') === null
            ? true
            : null,
        { label: "prefill cleared attachments and pendingModeSwitch" },
      );

      // Stage attachment + mode switch again, then non-retained close via Discard bar clears both
      act(() => {
        const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, "dataTransfer", {
          value: { types: ["Files"], files: [new File(["data"], "note2.txt", { type: "text/plain" })] },
        });
        form.dispatchEvent(dropEvent);
      });
      await waitForCondition(
        () => (dialog.querySelectorAll('[data-attachment-status="ready"]').length === 1 ? true : null),
        { label: "second attachment staged" },
      );
      await selectDestinationOption(harness.document, dialog, "daily");
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="quick-capture-mode-switch-bar"]'),
        { label: "second mode switch bar shown" },
      );
      // QuickCaptureDrawer uses persistDraft=true by default: outside backdrop press triggers DraftBar ("Discard draft"), whereas Cancel retains draft cleanly.
      const backdrop = harness.document.body.querySelector<HTMLElement>(
        '[data-control-family="popup"][data-slot="backdrop"], [data-popup-part="backdrop"]',
      );
      if (!backdrop) throw new Error("Expected dialog backdrop for outside press");
      const activeWin = harness.window;
      act(() => {
        backdrop.dispatchEvent(new activeWin.MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
        backdrop.dispatchEvent(new activeWin.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        backdrop.dispatchEvent(new activeWin.MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      const discardBtn = await waitForCondition(
        () => findButton(harness!.document.body, "Discard draft"),
        { label: "discard draft button" },
      );
      click(discardBtn);
      await waitForCondition(
        () => (harness!.document.body.querySelector('[data-testid="quick-capture-dialog"]') === null ? true : null),
        { label: "drawer closed after discard" },
      );
      act(() => {
        setDrawerState({ open: true, prefill: null });
      });
      const reopenedDialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "drawer reopened after discard" },
      );
      await waitForCondition(
        () =>
          reopenedDialog.querySelectorAll("[data-attachment-status]").length === 0 &&
          harness!.document.body.querySelector('[data-testid="quick-capture-mode-switch-bar"]') === null
            ? true
            : null,
        { label: "discard cleared attachments and pendingModeSwitch" },
      );
    } finally {
      toastManager.add = origToastAdd;
      await drawerHandle.unmount();
    }
  });

  it("passes selected docKind='outline' through main submit, blocks double-submit via inFlightRef, and preserves typed text when cold-start spaces arrive", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    const createdDocs: Array<{ readonly kind?: string | undefined; readonly title?: string | undefined }> = [];
    let resolveCreate!: () => void;
    let createCalls = 0;
    client.documents.create = (input) => {
      createCalls += 1;
      createdDocs.push({ kind: input.kind, title: input.title });
      return new Promise((resolve) => {
        resolveCreate = () =>
          resolve(
            makeTestDoc({
              id: asDocumentId("doc_outline_qc"),
              spaceId: input.spaceId,
              kind: input.kind ?? "article",
              title: input.title ?? "Outline",
            }),
          );
      });
    };

    let setSpaces!: (next: readonly ReturnType<typeof makeTestSpace>[]) => void;
    function ColdStartHarness(): React.ReactElement {
      const [spaces, updateSpaces] = useState<readonly ReturnType<typeof makeTestSpace>[]>([]);
      setSpaces = updateSpaces;
      return <QuickCaptureDrawer onOpenChange={() => undefined} open prefill={{ intent: "note", destination: "space", text: "- Outline branch" }} spaces={spaces} />;
    }

    const router = createCaptureRouter(<ColdStartHarness />);
    const app = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog open on cold start" },
      );
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput).not.toBeNull();
      typeInto(titleInput!, "Preserved outline title");

      // Cold-start space catalog resolves while drawer is already open; user's title must survive.
      act(() => {
        setSpaces([makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })]);
      });
      await waitForCondition(
        () => dialog.querySelector('[data-testid="quick-capture-space-picker"]'),
        { label: "cold-start space picker mounted" },
      );
      expect(titleInput!.value).toBe("Preserved outline title");

      click(dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-more-props-toggle"]'));
      await waitForCondition(() => (findButton(dialog, "Article") ? true : null), { label: "docKind chip inside More properties" });
      const docKindChip = findButton(dialog, "Article");
      click(docKindChip);
      await waitForCondition(
        () => (dialog.textContent?.includes("Outline") ? true : null),
        { label: "docKind toggled to Outline" },
      );

      const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(submitBtn).not.toBeNull();
      click(submitBtn);
      click(submitBtn);
      await waitForCondition(() => (createCalls >= 1 ? true : null), { label: "first create dispatched" });
      expect(createCalls).toBe(1);
      expect(createdDocs[0]?.kind).toBe("outline");
      act(() => {
        resolveCreate();
      });
    } finally {
      await app.unmount();
    }
  });

  it("guards QuickCaptureFormFields title Enter against IME composition and humanizes attachment errors with mx-4 aligned bars", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.attachments.upload = () => Promise.reject(new Error("signal timed out"));

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ intent: "note", destination: "space" }}
        spaces={[makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })]}
      />,
    );
    const app = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput).not.toBeNull();
      act(() => {
        titleInput!.focus();
      });

      const imeEnter = new harness.window.KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        titleInput!.dispatchEvent(imeEnter);
      });
      expect(imeEnter.defaultPrevented).toBe(false);
      expect(harness.document.activeElement).toBe(titleInput);

      // Trigger attachment upload error and verify humanized callout + collapsed details
      const attachInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-attach-input"]');
      expect(attachInput).not.toBeNull();
      const badFile = new harness.window.File(["data"], "report.pdf", { type: "application/pdf" });
      Object.defineProperty(attachInput!, "files", { configurable: true, value: [badFile] });
      act(() => {
        attachInput!.dispatchEvent(new harness!.window.Event("change", { bubbles: true }));
      });

      const errCallout = await waitForCondition(
        () => dialog.querySelector<HTMLElement>('[data-testid="quick-capture-attachment-upload-error"]'),
        { label: "humanized attachment upload error callout" },
      );
      expect(errCallout.textContent).toContain("The request timed out");
      const details = errCallout.querySelector("details");
      expect(details?.open).toBe(false);
      expect(details?.textContent).toContain("signal timed out");
    } finally {
      await app.unmount();
    }
  });

  it("uses transcript-only mode for dirty/structured drafts without creating orphan docs, while empty Inbox clips still navigate", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const openChanges: boolean[] = [];
    const transcribeCalls: Array<{
      readonly target?: string | undefined;
      readonly mode?: string | undefined;
      readonly userNotesMarkdown?: string | undefined;
    }> = [];
    const clipDoc = makeTestDoc({
      id: asDocumentId("doc_voice_clip_1"),
      spaceId: asSpaceId("spc_work"),
      title: "Voice Clip",
    });
    let transcribeText = "Transcribed task note";
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.ingestAudio.transcribe = (input) => {
      transcribeCalls.push({
        target: input.target,
        mode: input.mode,
        userNotesMarkdown: input.userNotesMarkdown,
      });
      const isTranscriptOnly = input.target === "transcript";
      const downloadUrl = "/api/v1/attachments/att_voice_1";
      const formattedMarkdown =
        input.mode === "merge_notes" && input.userNotesMarkdown
          ? `${input.userNotesMarkdown}\n\n### Voice Supplement\n\n${transcribeText}\n\n[memo.webm](${downloadUrl})`
          : `${transcribeText}\n\n[memo.webm](${downloadUrl})`;
      return Promise.resolve({
        text: transcribeText,
        language: "en",
        durationSec: 4,
        attachmentId: asAttachmentId("att_voice_1"),
        assetId: asDocumentAssetId("ast_voice_1"),
        mode: input.mode ?? "raw_only",
        ...(isTranscriptOnly ? { formattedMarkdown, downloadUrl } : {}),
        document: isTranscriptOnly ? null : clipDoc,
        node: null,
      });
    };

    const uploadVoiceFile = async (
      dialog: HTMLElement,
      options?: { readonly toggleMergeOff?: boolean | undefined },
    ): Promise<void> => {
      const voiceToggle = dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-voice-toggle"]');
      click(voiceToggle);
      const bar = await waitForCondition(
        () => dialog.querySelector<HTMLElement>('[data-testid="voice-capture-bar"]'),
        { label: "voice capture bar mounted" },
      );
      if (options?.toggleMergeOff) {
        const mergeBtn = bar.querySelector<HTMLButtonElement>('[data-testid="voice-merge-mode-toggle"]');
        expect(mergeBtn?.getAttribute("aria-pressed")).toBe("true");
        click(mergeBtn);
      }
      const fileInput = bar.querySelector<HTMLInputElement>('input[type="file"]');
      expect(fileInput).not.toBeNull();
      const audioFile = new harness!.window.File(["audio"], "memo.webm", { type: "audio/webm" });
      Object.defineProperty(fileInput!, "files", { configurable: true, value: [audioFile] });
      act(() => {
        fileInput!.dispatchEvent(new harness!.window.Event("change", { bubbles: true }));
      });
    };

    // 1. Task mode with dirty title and body (merge_notes on): sends target="transcript" (no orphan doc), merges notes + audio link.
    const taskRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={(next) => openChanges.push(next)}
        open
        prefill={{ intent: "task", destination: "space", text: "Step 1" }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const taskApp = await renderWithApp(<RouterProvider router={taskRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "task quick capture dialog" },
      );
      const taskTitleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(taskTitleInput).not.toBeNull();
      typeInto(taskTitleInput!, "Ship release");
      await uploadVoiceFile(dialog);
      await waitForCondition(
        () => (dialog.textContent?.includes("Transcribed task note") ? true : null),
        { label: "voice transcript merged into task body" },
      );
      expect(transcribeCalls.at(-1)).toEqual({
        target: "transcript",
        mode: "merge_notes",
        userNotesMarkdown: "Step 1",
      });
      expect(openChanges).not.toContain(false);
      expect(taskRouter.state.location.pathname).toBe("/");
      expect(dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]')?.value).toBe("Ship release");
      expect(dialog.textContent).toContain("Step 1");
      expect(dialog.textContent).toContain("memo.webm");
    } finally {
      await taskApp.unmount();
    }

    // 2. Space note mode with merge_notes toggled off: sends target="transcript" + mode="raw_only" and appends transcript + audio link.
    transcribeText = "Transcribed space note";
    openChanges.length = 0;
    const spaceRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={(next) => openChanges.push(next)}
        open
        prefill={{ intent: "note", destination: "space", text: "Intro" }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const spaceApp = await renderWithApp(<RouterProvider router={spaceRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "space quick capture dialog" },
      );
      const spaceTitleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(spaceTitleInput).not.toBeNull();
      typeInto(spaceTitleInput!, "Design Spec");
      await uploadVoiceFile(dialog, { toggleMergeOff: true });
      await waitForCondition(
        () => (dialog.textContent?.includes("Transcribed space note") ? true : null),
        { label: "voice transcript appended to space body" },
      );
      expect(transcribeCalls.at(-1)).toEqual({
        target: "transcript",
        mode: "raw_only",
        userNotesMarkdown: undefined,
      });
      expect(openChanges).not.toContain(false);
      expect(spaceRouter.state.location.pathname).toBe("/");
      expect(dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]')?.value).toBe("Design Spec");
      expect(dialog.textContent).toContain("Intro");
      expect(dialog.textContent).toContain("memo.webm");
    } finally {
      await spaceApp.unmount();
    }

    // 3. Empty Inbox clip: still sends target="clip" and navigates to the standalone voice clip document.
    transcribeText = "Standalone clip transcript";
    openChanges.length = 0;
    const inboxRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={(next) => openChanges.push(next)}
        open
        prefill={{ intent: "note", destination: "inbox" }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const inboxApp = await renderWithApp(<RouterProvider router={inboxRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "empty inbox quick capture dialog" },
      );
      await uploadVoiceFile(dialog);
      await waitForCondition(
        () => (inboxRouter.state.location.pathname === `/docs/${clipDoc.id}` ? true : null),
        { label: "empty inbox voice clip navigated to created document" },
      );
      expect(transcribeCalls.at(-1)?.target).toBe("clip");
      expect(openChanges).toContain(false);
    } finally {
      await inboxApp.unmount();
    }

    // 4. In-flight race (A-P1-1a): empty Inbox sends target="clip", user starts typing before
    // response resolves -> surfaces clip receipt instead of silently discarding res.document.
    let resolveClipUpload!: (value: Awaited<ReturnType<typeof client.ingestAudio.transcribe>>) => void;
    client.ingestAudio.transcribe = () =>
      new Promise((resolve) => {
        resolveClipUpload = resolve;
      });
    openChanges.length = 0;
    const raceRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={(next) => openChanges.push(next)}
        open
        prefill={{ intent: "note", destination: "inbox" }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const raceApp = await renderWithApp(<RouterProvider router={raceRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "race inbox quick capture dialog" },
      );
      await uploadVoiceFile(dialog);
      // User starts drafting while upload is still in flight (adds tag text to make draft dirty).
      const addTagsBtn = findButton(dialog, "Add tags");
      expect(addTagsBtn).toBeDefined();
      click(addTagsBtn);
      const tagsInput = await waitForCondition(
        () => dialog.querySelector<HTMLInputElement>('input[placeholder*="idea"]'),
        { label: "tags input opened during in-flight voice upload" },
      );
      typeInto(tagsInput, "in-flight");
      act(() => {
        tagsInput.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await act(async () => {
        resolveClipUpload({
          text: "Race clip text",
          language: "en",
          durationSec: 2,
          attachmentId: asAttachmentId("att_race_1"),
          assetId: asDocumentAssetId("ast_race_1"),
          document: clipDoc,
          node: null,
        });
        await Promise.resolve();
      });
      const receipt = await waitForCondition(
        () => dialog.querySelector<HTMLElement>('[data-testid="quick-capture-voice-clip-receipt"]'),
        { label: "voice clip receipt surfaced instead of discarding res.document" },
      );
      expect(receipt.textContent).toContain("Voice Clip");
      expect(openChanges).not.toContain(false);
    } finally {
      await raceApp.unmount();
    }

    // 5. In-flight attachment race: empty Inbox sends target="clip", user attaches a file before
    // response resolves -> must read fresh attachment state via ref (not stale closure) and keep
    // the drawer open without wiping attachments.
    let resolveAttachRace!: (value: Awaited<ReturnType<typeof client.ingestAudio.transcribe>>) => void;
    client.ingestAudio.transcribe = () =>
      new Promise((resolve) => {
        resolveAttachRace = resolve;
      });
    client.attachments.upload = () =>
      Promise.resolve({
        attachment: {
          id: asAttachmentId("att_inflight_file_1"),
          workspaceId: asWorkspaceId("ws_default"),
          documentId: null,
          filename: "spec.pdf",
          mimeType: "application/pdf",
          byteSize: 128,
          sha256: "abc",
          storageKey: "k",
          lifecycle: "draft" as const,
          draftLeaseExpiresAt: "2026-12-25T00:00:00.000Z",
          extractedText: null,
          extractionStatus: "none" as const,
          uploadedByActorKey: "user:test",
          deletedAt: null,
          createdAt: "2026-12-24T00:00:00.000Z",
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
        downloadUrl: "/api/v1/attachments/att_inflight_file_1",
      });
    openChanges.length = 0;
    const activeHarness = harness;
    const attachRaceRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={(next) => openChanges.push(next)}
        open
        prefill={{ intent: "note", destination: "inbox" }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const attachRaceApp = await renderWithApp(<RouterProvider router={attachRaceRouter} />, {
      container: activeHarness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => activeHarness.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "attachment race quick capture dialog" },
      );
      await uploadVoiceFile(dialog);
      const attachInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-attach-input"]');
      expect(attachInput).not.toBeNull();
      const docFile = new activeHarness.window.File(["pdf"], "spec.pdf", { type: "application/pdf" });
      Object.defineProperty(attachInput!, "files", { configurable: true, value: [docFile] });
      act(() => {
        attachInput!.dispatchEvent(new activeHarness.window.Event("change", { bubbles: true }));
      });
      await waitForCondition(
        () => (dialog.textContent?.includes("spec.pdf") ? true : null),
        { label: "in-flight attachment staged in tray" },
      );
      await act(async () => {
        resolveAttachRace({
          text: "Attach race clip",
          language: "en",
          durationSec: 2,
          attachmentId: asAttachmentId("att_race_2"),
          assetId: asDocumentAssetId("ast_race_2"),
          document: clipDoc,
          node: null,
        });
        await Promise.resolve();
      });
      const receipt = await waitForCondition(
        () => dialog.querySelector<HTMLElement>('[data-testid="quick-capture-voice-clip-receipt"]'),
        { label: "voice clip receipt surfaced while preserving in-flight attachment" },
      );
      expect(receipt.textContent).toContain("Voice Clip");
      expect(dialog.textContent).toContain("spec.pdf");
      expect(openChanges).not.toContain(false);
    } finally {
      await attachRaceApp.unmount();
    }
  });

  it("consumes linkedDocumentId, dailyTaskMode, and unscheduled prefill fields end-to-end on task submit (D4)", async () => {
    const { asLinkId } = await import("@inkade/core");
    const { inkadeQueryKeys } = await import("@inkade/sdk");
    const { createTestQueryClient } = await import("../test-utils/render-with-app.tsx");
    const { getTodayDailyDate } = await import("../features/shell/dates.ts");

    harness = installWebDomHarness({ locale: "en-US" });
    const createdTasks: Array<Parameters<typeof client.tasks.create>[0]> = [];
    const createdLinks: Array<Parameters<typeof client.links.create>[0]> = [];
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.tasks.create = (input) => {
      createdTasks.push(input);
      return Promise.resolve(
        makeTestTask({
          id: asTaskId(`tsk_d4_${createdTasks.length}`),
          spaceId: input.spaceId,
          title: input.title,
          scheduledDate: input.scheduledDate ?? null,
          scheduledSlot: input.scheduledSlot ?? null,
        }),
      );
    };
    client.links.create = (input) => {
      createdLinks.push(input);
      return Promise.resolve({
        id: asLinkId("lnk_d4_1"),
        workspaceId: asWorkspaceId("ws_default"),
        srcType: input.srcType,
        srcId: input.srcId,
        srcSpaceId: asSpaceId("spc_work"),
        dstType: input.dstType ?? null,
        dstId: input.dstId ?? null,
        dstSpaceId: asSpaceId("spc_work"),
        dstUnresolvedKey: null,
        relationKind: input.relationKind ?? "derived_from",
        anchor: null,
        reanchorStatus: "anchored",
        version: 1,
        createdAt: "2026-12-24T00:00:00.000Z",
        updatedAt: "2026-12-24T00:00:00.000Z",
      });
    };

    const spaces = [makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })];
    const linkedDocId = asDocumentId("doc_d4_source");
    const today = getTodayDailyDate();

    // 1. linkedDocumentId: splits title & rich markdown body and creates derived_from link.
    const linkedRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{
          intent: "task",
          destination: "space",
          spaceId: asSpaceId("spc_work"),
          linkedDocumentId: linkedDocId,
          title: "Follow up RFC !p1",
          text: "- Check edge case",
        }}
        spaces={spaces}
      />,
    );
    const linkedApp = await renderWithApp(<RouterProvider router={linkedRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "linked task dialog" },
      );
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput?.value).toBe("Follow up RFC !p1");
      await waitForCondition(
        () => (dialog.textContent?.includes("Check edge case") ? true : null),
        { label: "prefilled task body hydrated" },
      );
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
      await waitForCondition(() => createdTasks.length === 1 && createdLinks.length === 1, {
        label: "linked task and entity link created",
      });
      expect(createdTasks[0]).toMatchObject({
        title: "Follow up RFC",
        priority: "p1",
        spaceId: asSpaceId("spc_work"),
      });
      expect(String(createdTasks[0]?.descriptionMarkdown ?? "")).toContain("Check edge case");
      expect(createdLinks[0]).toMatchObject({
        srcType: "task",
        dstType: "document",
        dstId: linkedDocId,
        relationKind: "derived_from",
      });
    } finally {
      await linkedApp.unmount();
    }

    // 2. dailyTaskMode: defaults scheduledDate to today and invalidates daily query cache.
    const queryClient = createTestQueryClient();
    const dailyKey = inkadeQueryKeys.dailyOutline(today);
    queryClient.setQueryDefaults(dailyKey, { gcTime: 60_000 });
    queryClient.setQueryData(dailyKey, { document: makeTestDoc({ id: asDocumentId("doc_daily_d4") }), nodes: [] });
    const invalidateSpy = spyOn(queryClient, "invalidateQueries");
    const dailyRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{
          intent: "task",
          destination: "space",
          spaceId: asSpaceId("spc_work"),
          dailyTaskMode: true,
          title: "Focus check-in",
        }}
        spaces={spaces}
      />,
      ["/daily"],
    );
    const dailyApp = await renderWithApp(<RouterProvider router={dailyRouter} />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "daily task dialog" },
      );
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
      await waitForCondition(
        () =>
          createdTasks.length === 2 &&
          invalidateSpy.mock.calls.some(
            (call) =>
              JSON.stringify(call[0]?.queryKey) === JSON.stringify(inkadeQueryKeys.dailyPrefix()),
          ),
        { label: "daily task created and daily cache invalidated" },
      );
      expect(createdTasks[1]).toMatchObject({
        title: "Focus check-in",
        scheduledDate: today,
      });
      expect(queryClient.getQueryState(dailyKey)?.isInvalidated).toBe(true);
    } finally {
      invalidateSpy.mockRestore();
      await dailyApp.unmount();
    }

    // 3. unscheduled: never fills today even when opened with daily route context.
    const unscheduledRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{
          intent: "task",
          destination: "space",
          spaceId: asSpaceId("spc_work"),
          unscheduled: true,
          dailyTaskMode: true,
          title: "Archive someday item",
        }}
        spaces={spaces}
      />,
      ["/daily"],
    );
    const unscheduledApp = await renderWithApp(<RouterProvider router={unscheduledRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "unscheduled task dialog" },
      );
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
      await waitForCondition(() => createdTasks.length === 3, { label: "unscheduled task created" });
      expect(createdTasks[2]).toMatchObject({
        title: "Archive someday item",
        scheduledDate: null,
        scheduledSlot: null,
      });
    } finally {
      await unscheduledApp.unmount();
    }

    // 4. Switching ScheduleChip to "Anytime" after expanding from dailyTaskMode sets unscheduled=true and avoids falling back to today.
    const dailyToAnytimeRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{
          intent: "task",
          destination: "space",
          spaceId: asSpaceId("spc_work"),
          dailyTaskMode: true,
          scheduledDate: today,
          title: "Backlog research follow-up",
        }}
        spaces={spaces}
      />,
      ["/daily"],
    );
    const dailyToAnytimeApp = await renderWithApp(<RouterProvider router={dailyToAnytimeRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "daily-to-anytime dialog" },
      );
      const scheduleBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Schedule"]');
      expect(scheduleBtn).not.toBeNull();
      click(scheduleBtn);
      const anytimeOption = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>('[data-schedule-preset="anytime"]'),
        { label: "Anytime preset option" },
      );
      click(anytimeOption);
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
      await waitForCondition(() => createdTasks.length === 4, {
        label: "daily task cleared to anytime created",
      });
      expect(createdTasks[3]).toMatchObject({
        title: "Backlog research follow-up",
        scheduledDate: null,
        scheduledSlot: null,
        timezone: resolveUserTimeZone(),
      });
    } finally {
      await dailyToAnytimeApp.unmount();
    }
  });

  it("F-P2-12 & F-P2-19: enforces maxLength per intent, rejects over-limit prefill, and prevents <400ms submitted draft resurrection", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const spaces = [makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })];
    let createdTasks = 0;
    let createdDocs = 0;
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.tasks.create = (input) => {
      createdTasks += 1;
      return Promise.resolve(makeTestTask({ title: input.title }));
    };
    client.documents.create = (input) => {
      createdDocs += 1;
      return Promise.resolve(makeTestDoc({ title: input.title ?? "" }));
    };

    // 1. Over-limit programmatic Task prefill (> TASK_TITLE_MAX_LENGTH) is rejected
    const overTaskRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{
          intent: "task",
          destination: "space",
          spaceId: asSpaceId("spc_work"),
          title: "t".repeat(TASK_TITLE_MAX_LENGTH + 1),
        }}
        spaces={spaces}
      />,
    );
    const overTaskApp = await renderWithApp(<RouterProvider router={overTaskRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "over-limit task dialog" },
      );
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput?.maxLength).toBe(TASK_TITLE_MAX_LENGTH);
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
      await waitForCondition(
        () => (dialog.textContent?.includes(String(TASK_TITLE_MAX_LENGTH)) ? true : null),
        { label: "task maxLength validation message" },
      );
      expect(createdTasks).toBe(0);
    } finally {
      await overTaskApp.unmount();
    }

    // 2. Over-limit programmatic Note prefill (> DOCUMENT_TITLE_MAX_LENGTH) is rejected
    const overNoteRouter = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{
          intent: "note",
          destination: "space",
          spaceId: asSpaceId("spc_work"),
          title: "n".repeat(DOCUMENT_TITLE_MAX_LENGTH + 1),
          text: "body",
        }}
        spaces={spaces}
      />,
    );
    const overNoteApp = await renderWithApp(<RouterProvider router={overNoteRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "over-limit note dialog" },
      );
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput?.maxLength).toBe(DOCUMENT_TITLE_MAX_LENGTH);
      typeInto(titleInput!, "n".repeat(DOCUMENT_TITLE_MAX_LENGTH + 1));
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
      await waitForCondition(
        () => (dialog.textContent?.includes(String(DOCUMENT_TITLE_MAX_LENGTH)) ? true : null),
        { label: "note maxLength validation message" },
      );
      expect(createdDocs).toBe(0);
    } finally {
      await overNoteApp.unmount();
    }

    // 3. Submit note + close within 400ms + reopen must be empty (no resurrection)
    function ResurrectProbe(): React.ReactElement {
      const [open, setOpen] = useState(true);
      return (
        <div>
          <button data-testid="reopen-probe" onClick={() => setOpen(true)} type="button">
            Reopen
          </button>
          <QuickCaptureDrawer onOpenChange={setOpen} open={open} prefill={null} spaces={spaces} />
        </div>
      );
    }
    const resRouter = createCaptureRouter(<ResurrectProbe />);
    const resApp = await renderWithApp(<RouterProvider router={resRouter} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "resurrect probe dialog" },
      );
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Ephemeral submitted note");
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
      await waitForCondition(
        () => (createdDocs === 1 && !harness!.document.body.querySelector('[data-testid="quick-capture-dialog"]') ? true : null),
        { label: "submitted note closed within 400ms" },
      );
      click(harness.document.body.querySelector<HTMLButtonElement>('[data-testid="reopen-probe"]'));
      const reopened = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "reopened drawer after submit" },
      );
      expect(reopened.textContent).not.toContain("Ephemeral submitted note");
      expect(
        [...Array(harness.window.localStorage.length).keys()]
          .map((i) => harness!.window.localStorage.key(i) ?? "")
          .filter((k) => k.startsWith("inkade:quick-capture-draft:v1:"))
          .map((k) => harness!.window.localStorage.getItem(k) ?? "")
          .join(""),
      ).not.toContain("Ephemeral submitted note");
    } finally {
      await resApp.unmount();
    }
  });
});
