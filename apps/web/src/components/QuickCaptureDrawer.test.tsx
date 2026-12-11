import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asDocumentAssetId, asSpaceId, asWorkspaceId } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
} from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { QuickCaptureDrawer, type QuickCapturePrefill } from "./QuickCaptureDrawer.tsx";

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

const MODE_TABS = ["Note", "Task", "Daily", "Save to Inbox"] as const;

describe("QuickCaptureDrawer (UnifiedCreationComposer)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  async function renderDrawer(options: {
    readonly prefill?: QuickCapturePrefill | null;
    readonly onOpenChange?: (open: boolean) => void;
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

  it("renders the four creation modes and preselects Note from a space prefill", async () => {
    const { handle, dialog } = await renderDrawer({
      prefill: { title: "Prefilled title", text: "Prefilled body", target: "space" },
    });
    try {
      expect(dialog.textContent).toContain("Quick Capture");
      const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')];
      expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([...MODE_TABS]);
      expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
      // Note/Task modes expose a borderless title input; Daily/Inbox go straight to the canvas.
      expect(dialog.querySelector('[data-testid="quick-capture-title-input"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-composer"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')).not.toBeNull();

      click(tabs[2]);
      expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
      await waitForCondition(
        () => (dialog.querySelector('[data-testid="quick-capture-title-input"]') === null ? true : null),
        { label: "title input collapses when switching to daily mode" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("keeps the typed title when switching modes (lossless draft across tabs)", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { target: "space" } });
    try {
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput).not.toBeNull();
      typeInto(titleInput!, "Draft that must survive");

      const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')];
      click(tabs[1]);
      const taskTitle = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(taskTitle?.value).toBe("Draft that must survive");

      click(tabs[2]);
      click(tabs[0]);
      const restoredTitle = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(restoredTitle?.value).toBe("Draft that must survive");
    } finally {
      await handle.unmount();
    }
  });

  it("switches to the Inbox clip tab, reveals the URL field, and toggles tags/voice", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { target: "space", text: "Body" } });
    try {
      const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')];
      click(tabs[3]);
      expect(tabs[3]?.getAttribute("aria-selected")).toBe("true");
      // Inbox mode keeps the CLI clip copy but stays progressive: the URL field is chip-revealed.
      expect(dialog.querySelector('input[placeholder="https://..."]')).toBeNull();

      click(findButton(dialog, "Add tags"));
      expect(dialog.querySelector('input[placeholder*="idea"]')).not.toBeNull();

      // The URL chip toggles the inline URL field on/off without dropping the Inbox mode.
      click(findButton(dialog, "Add URL"));
      expect(dialog.querySelector('input[placeholder="https://..."]')).not.toBeNull();
      click(findButton(dialog, "Add URL"));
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
    const createdTasks: string[] = [];
    const client = createTestInkadeClient();
    client.tasks.create = (input) => {
      createdTasks.push(input.title ?? "");
      return Promise.resolve({
        node: makeTestNode({ contentMarkdown: input.title ?? "", checked: false }),
        document: makeTestDoc(),
      });
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ target: "task", sourceUrl: "https://example.com/craft/article" }}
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
      expect(dialog.querySelector('[data-testid="quick-capture-more-actions"]')).not.toBeNull();
      const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(submitBtn?.textContent).not.toContain("⌘⏎");

      const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')];
      click(tabs[3]);
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')).toBeNull();

      click(tabs[1]);
      const createMoreSwitch = dialog.querySelector<HTMLElement>("#quick-capture-create-more");
      click(createMoreSwitch);

      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Task one");
      click(submitBtn);

      await waitForCondition(() => (createdTasks.length === 1 ? true : null), { label: "task created" });
      await waitForCondition(
        () => (harness!.document.activeElement === titleInput && titleInput?.value === "" ? true : null),
        { label: "title input refocused after create-more" },
      );
      expect(dialog.querySelector('[data-created="true"]')).not.toBeNull();
      expect(createdTasks).toEqual(["Task one"]);
    } finally {
      await handle.unmount();
    }
  });

  it("uses distinct title vs body placeholders in task mode and deepens dialog backdrop scrim", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { target: "task" } });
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
          id: id as unknown as Parameters<typeof client.attachments.bindDocument>[0],
          workspaceId: makeTestSpace().workspaceId,
          documentId: null,
          mimeType: input.mimeType ?? "application/octet-stream",
          byteSize: input.data instanceof Uint8Array ? input.data.byteLength : 12,
          sha256: `sha_${seq}`,
          storageKey: `attachments/${input.filename}`,
          filename: input.filename,
          createdAt: new Date().toISOString(),
        },
        downloadUrl: `/api/v1/attachments/${id}/download`,
      });
    };
    client.attachments.bindDocument = (attachmentId, documentId) => {
      boundCalls.push({ attachmentId, documentId });
      return Promise.resolve({
        id: attachmentId,
        workspaceId: makeTestSpace().workspaceId,
        documentId,
        mimeType: "application/pdf",
        byteSize: 12,
        sha256: "sha_1",
        storageKey: "attachments/file",
        filename: "file",
        createdAt: new Date().toISOString(),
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
        prefill={{ target: "space" }}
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
      expect(dialog.querySelector('[data-slot="quick-capture-tab-indicator"]')).not.toBeNull();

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

  it("preserves non-image attachment links in task mode, binds to task document, and clears attachments on create-more/remove", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const createdTaskPayloads: Array<{ readonly title?: string | undefined; readonly noteMarkdown?: string | undefined }> = [];
    const boundCalls: Array<{ readonly attachmentId: string; readonly documentId: string }> = [];
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    let seq = 0;
    client.attachments.upload = (input) => {
      seq += 1;
      const id = `att_task_${seq}` as unknown as Parameters<typeof client.attachments.bindDocument>[0];
      return Promise.resolve({
        attachment: {
          id,
          workspaceId: makeTestSpace().workspaceId,
          documentId: null,
          mimeType: input.mimeType ?? "text/plain",
          byteSize: 64,
          sha256: `sha_${seq}`,
          storageKey: `attachments/${input.filename}`,
          filename: input.filename,
          createdAt: new Date().toISOString(),
        },
        downloadUrl: `/api/v1/attachments/${id}/download`,
      });
    };
    client.attachments.bindDocument = (attachmentId, documentId) => {
      boundCalls.push({ attachmentId, documentId });
      return Promise.resolve({
        id: attachmentId,
        workspaceId: makeTestSpace().workspaceId,
        documentId,
        mimeType: "text/plain",
        byteSize: 64,
        sha256: "sha_task",
        storageKey: "attachments/notes.txt",
        filename: "notes.txt",
        createdAt: new Date().toISOString(),
      });
    };
    client.tasks.create = (input) => {
      createdTaskPayloads.push({ title: input.title, noteMarkdown: input.noteMarkdown });
      return Promise.resolve({
        node: makeTestNode({ contentMarkdown: input.title ?? "", checked: false }),
        document: makeTestDoc({ id: asDocumentId("doc_task_bound_1") }),
      });
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ target: "task" }}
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
      expect(createdTaskPayloads[0]?.noteMarkdown).toContain("[notes.txt](/api/v1/attachments/att_task_1/download)");
      expect(boundCalls).toEqual([{ attachmentId: "att_task_1", documentId: "doc_task_bound_1" }]);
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
          id: "att_pdf_1" as unknown as Parameters<typeof client.attachments.bindDocument>[0],
          workspaceId: makeTestSpace().workspaceId,
          documentId: null,
          mimeType: "application/pdf",
          byteSize: 2048,
          sha256: "sha_pdf",
          storageKey: "attachments/paper.pdf",
          filename: input.filename,
          createdAt: new Date().toISOString(),
        },
        downloadUrl: "/api/v1/attachments/att_pdf_1/download",
      });
    client.pdf.upload = (input) => {
      pdfUploads.push(input.filename ?? "");
      return Promise.resolve({
        asset: {
          id: asDocumentAssetId("ast_pdf_1"),
          workspaceId: makeTestSpace().workspaceId,
          attachmentId: "att_pdf_1" as unknown as Parameters<typeof client.attachments.bindDocument>[0],
          companionDocumentId: asDocumentId("doc_pdf_study_1"),
          assetKind: "pdf",
          pageCount: 12,
          annotations: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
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
        prefill={{ target: "space" }}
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

  it("renders selected tags with TagPill workspace colors, loads candidates from useInkadeTags with doc fallback, and triggers 120ms lift-fade on Create more", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const createdTitles: string[] = [];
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
      createdTitles.push(input.title ?? "");
      return Promise.resolve(makeTestDoc({ id: asDocumentId("doc_cm_1"), title: input.title ?? "Note" }));
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ target: "space", text: "Initial body for reset" }}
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

      click(findButton(dialog, "Add tags"));
      const tagsInput = await waitForCondition(
        () => dialog.querySelector<HTMLInputElement>('input[placeholder*="idea"]'),
        { label: "tags input revealed" },
      );

      // Verify candidate tags loaded from useInkadeTags() appear in the tag picker popover.
      const tagPickerBtn = await waitForCondition(
        () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Tag"]'),
        { label: "tag picker button" },
      );
      click(tagPickerBtn);
      await waitForCondition(
        () => (harness!.document.body.textContent?.includes("roadmap") ? true : null),
        { label: "workspace tag candidate from useInkadeTags" },
      );
      // Close picker and type tag into tags input to verify TagPill rendering + removal.
      click(tagPickerBtn);
      typeInto(tagsInput, "roadmap");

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

      // Enable Create more and verify the 120ms lift-fade resetting phase & cleanup.
      click(dialog.querySelector<HTMLElement>("#quick-capture-create-more"));
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Lift fade note");
      click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));

      const bodyContainer = await waitForCondition(
        () => {
          const el = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-composer-body"]');
          return el?.getAttribute("data-resetting") === "true" ? el : null;
        },
        { label: "composer body enters 120ms resetting lift-fade phase" },
      );
      expect(bodyContainer.className).toContain("opacity-0");
      expect(bodyContainer.className).toContain("-translate-y-1");
      expect(bodyContainer.className).toContain("duration-[var(--duration-micro)]");
      expect(bodyContainer.className).toContain("motion-reduce:transition-none");

      await waitForCondition(
        () =>
          bodyContainer.getAttribute("data-resetting") === null &&
          titleInput?.value === "" &&
          !dialog.textContent?.includes("Initial body for reset")
            ? true
            : null,
        { label: "composer body resets after 120ms transition" },
      );
      expect(createdTitles).toEqual(["Lift fade note"]);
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
        prefill={{ target: "space" }}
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
      click(findButton(dialog, "Add tags"));
      const tagPickerBtn = await waitForCondition(
        () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Tag"]'),
        { label: "tag picker button" },
      );
      click(tagPickerBtn);
      await waitForCondition(
        () => (harness!.document.body.textContent?.includes("offline-tag") ? true : null),
        { label: "fallback tag candidate from composerDocs" },
      );
    } finally {
      await handle.unmount();
    }
  });
});
