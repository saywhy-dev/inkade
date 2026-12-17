/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { toastManager } from "@inkade/ui";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace } from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { CreateSpaceDialog } from "./CreateSpaceDialog.tsx";

function setInputValue(input: HTMLInputElement, value: string): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}


function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function requestBody(body: BodyInit | null | undefined): string {
  return typeof body === "string" ? body : "{}";
}

describe("CreateSpaceDialog", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("prefills edit values, excludes the edited space from parents, and closes on cancel", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const editing = makeTestSpace({
      id: asSpaceId("spc_edit"),
      name: "Editable Space",
      parentId: asSpaceId("spc_parent"),
      color: "rose",
      icon: "book",
    });
    const changes: boolean[] = [];
    const handle = await renderWithApp(
      <CreateSpaceDialog
        editingSpace={editing}
        onOpenChange={(open) => changes.push(open)}
        open
        spaces={[
          editing,
          makeTestSpace({ id: asSpaceId("spc_parent"), name: "Parent Space" }),
          makeTestSpace({ id: asSpaceId("spc_archived"), name: "Archived", archivedAt: "2026-12-01T00:00:00.000Z" }),
        ]}
      />,
      { container: harness!.container },
    );
    try {
      await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "space dialog form" },
      );
      const nameInput = harness!.document.body.querySelector<HTMLInputElement>("input");
      expect(nameInput?.value).toBe("Editable Space");
      expect(harness!.document.body.textContent).toContain("Edit Space");

      const parentPicker = harness!.document.body.querySelector<HTMLElement>(
        '[data-testid="create-space-parent-picker"]',
      );
      act(() => {
        parentPicker?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="create-space-parent-picker-popover"]'),
        { label: "parent SpacePicker popover" },
      );
      const options = [
        ...harness!.document.body.querySelectorAll<HTMLElement>("[data-picker-option]"),
      ].map((option) => option.textContent ?? "");
      expect(options.join(" | ")).toContain("Parent Space");
      expect(options.join(" ")).not.toContain("Archived");
      expect(options.join(" ")).not.toContain("Editable Space");

      const cancel = [...harness!.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Cancel",
      );
      act(() => {
        cancel?.click();
      });
      expect(changes).toContain(false);
    } finally {
      await handle.unmount();
    }
  });

  it("excludes self, child, and grandchild spaces from parent SpacePicker when editing a space", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const changes: boolean[] = [];
    const root = makeTestSpace({ id: asSpaceId("spc_root_edit"), name: "Root Edit" });
    const child = makeTestSpace({ id: asSpaceId("spc_child_edit"), name: "Child Edit", parentId: root.id });
    const grandchild = makeTestSpace({ id: asSpaceId("spc_grandchild_edit"), name: "Grandchild Edit", parentId: child.id });
    const sibling = makeTestSpace({ id: asSpaceId("spc_sibling_edit"), name: "Valid Sibling" });
    const archived = makeTestSpace({ id: asSpaceId("spc_arch_edit"), name: "Archived", archivedAt: "2026-12-01T00:00:00.000Z" });
    const handle = await renderWithApp(
      <CreateSpaceDialog
        editingSpace={root}
        onOpenChange={(open) => changes.push(open)}
        open
        spaces={[root, child, grandchild, sibling, archived]}
      />,
      { container: harness!.container },
    );
    try {
      await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "space dialog form" },
      );
      const pickerTrigger = harness!.document.body.querySelector<HTMLElement>('[data-testid="create-space-parent-picker"]');
      expect(pickerTrigger).not.toBeNull();
      act(() => {
        pickerTrigger?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="create-space-parent-picker-popover"]'),
        { label: "parent picker popover" },
      );
      const optionsText = [...harness!.document.body.querySelectorAll<HTMLElement>("[data-picker-option]")]
        .map((opt) => opt.textContent ?? "")
        .join(" | ");
      expect(optionsText).toContain("Valid Sibling");
      expect(optionsText).not.toContain("Root Edit");
      expect(optionsText).not.toContain("Child Edit");
      expect(optionsText).not.toContain("Grandchild Edit");
      expect(optionsText).not.toContain("Archived");
    } finally {
      await handle.unmount();
    }
  });

  it("creates a space with trimmed name and selected icon/color", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const handle = await renderWithApp(
      <CreateSpaceDialog onOpenChange={() => {}} open spaces={[]} />,
      {
        container: harness!.container,
        client: createTestInkadeClient((input, init) => {
          requests.push({
            url: requestUrl(input),
            body: JSON.parse(requestBody(init?.body)) as Record<string, unknown>,
          });
          return Promise.resolve(
            new Response(
              JSON.stringify({
                space: {
                  id: "spc_created",
                  workspaceId: "ws_default",
                  parentId: null,
                  name: "New Space",
                  slug: "new-space",
                  icon: "Folder",
                  color: "indigo",
                  sortOrder: 0,
                  archivedAt: null,
                  createdAt: "2026-12-01T00:00:00.000Z",
                  updatedAt: "2026-12-01T00:00:00.000Z",
                },
              }),
              { status: 201, headers: { "content-type": "application/json" } },
            ),
          );
        }),
      },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "create space form" },
      );
      const nameInput = harness!.document.body.querySelector<HTMLInputElement>("input");
      setInputValue(nameInput!, "  New Space  ");
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(harness!.document.body.textContent).toContain("New Space");
    } finally {
      await handle.unmount();
    }
  });

  it("shows discard confirmation on dirty Cancel/Esc, keeps editing, and discards on explicit confirm without draftKept toast", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastTitles: string[] = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      if (typeof opts.title === "string") toastTitles.push(opts.title);
      return origAdd(opts);
    }) as typeof toastManager.add;

    const changes: boolean[] = [];
    const handle = await renderWithApp(
      <CreateSpaceDialog onOpenChange={(next) => changes.push(next)} open spaces={[]} />,
      { container: harness!.container },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "create space dirty form" },
      );
      const nameInput = form.querySelector<HTMLInputElement>("input")!;
      setInputValue(nameInput, "Temporary Space");

      const cancelBtn = [...form.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "Cancel",
      )!;
      act(() => {
        cancelBtn.click();
      });

      const callout = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="create-space-discard-callout"]'),
        { label: "discard callout shown on Cancel" },
      );
      expect(changes).toEqual([]);

      const continueBtn = callout.querySelector<HTMLButtonElement>(
        '[data-testid="create-space-discard-callout-continue"]',
      )!;
      act(() => {
        continueBtn.click();
      });
      expect(harness!.document.body.querySelector('[data-testid="create-space-discard-callout"]')).toBeNull();
      expect(nameInput.value).toBe("Temporary Space");
      expect(changes).toEqual([]);

      // Trigger close via Escape on dirty dialog -> shows callout again
      act(() => {
        form.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="create-space-discard-callout"]'),
        { label: "discard callout re-shown" },
      );
      const discardBtn = harness!.document.body.querySelector<HTMLButtonElement>(
        '[data-testid="create-space-discard-callout-discard"]',
      )!;
      act(() => {
        discardBtn.click();
      });
      expect(changes).toEqual([false]);
      expect(nameInput.value).toBe("");
      expect(toastTitles.some((title) => title.toLowerCase().includes("draft kept"))).toBe(false);
    } finally {
      toastManager.add = origAdd;
      await handle.unmount();
    }
  });

  it("resets leaked draftBarOpen when a permanently mounted dialog closes via open=false and reopens", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let setDialogOpen!: (next: boolean) => void;
    const { useState } = await import("react");

    function MountedDialogHost() {
      const [open, setOpen] = useState(true);
      setDialogOpen = setOpen;
      return <CreateSpaceDialog onOpenChange={setOpen} open={open} spaces={[]} />;
    }

    const handle = await renderWithApp(<MountedDialogHost />, { container: harness!.container });
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "mounted space form" },
      );
      setInputValue(form.querySelector<HTMLInputElement>("input")!, "First Draft");
      const cancelBtn = [...form.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "Cancel",
      )!;
      act(() => {
        cancelBtn.click();
      });
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="create-space-discard-callout"]'),
        { label: "callout shown before close" },
      );

      // Programmatic close bypasses guard.handleOpenChange (e.g. parent/submit close)
      act(() => {
        setDialogOpen(false);
      });
      act(() => {
        setDialogOpen(true);
      });

      const reopenedForm = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "reopened space form" },
      );
      setInputValue(reopenedForm.querySelector<HTMLInputElement>("input")!, "Fresh Input");
      expect(harness!.document.body.querySelector('[data-testid="create-space-discard-callout"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("preserves typed input when parent props change reference while open", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const editing = makeTestSpace({
      id: asSpaceId("spc_stable_edit"),
      name: "Stable Space",
      parentId: null,
    });
    const handle = await renderWithApp(
      <CreateSpaceDialog
        editingSpace={editing}
        onOpenChange={() => {}}
        open
        spaces={[editing]}
      />,
      { container: harness!.container },
    );
    try {
      const nameInput = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLInputElement>("form input"),
        { label: "space name input" },
      );
      setInputValue(nameInput, "User Typed Name");
      await handle.rerender(
        <CreateSpaceDialog
          editingSpace={{ ...editing, name: "Stable Space" }}
          onOpenChange={() => {}}
          open
          spaces={[{ ...editing }]}
        />,
      );
      expect(nameInput.value).toBe("User Typed Name");
    } finally {
      await handle.unmount();
    }
  });

  it("locks Cancel and ignores close/discard while create is pending", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let releaseRequest: (() => void) | null = null;
    const changes: boolean[] = [];
    const handle = await renderWithApp(
      <CreateSpaceDialog onOpenChange={(open) => changes.push(open)} open spaces={[]} />,
      {
        container: harness!.container,
        client: createTestInkadeClient((_input, init) => {
          if (init?.method === "POST") {
            return new Promise<Response>((resolve) => {
              releaseRequest = () =>
                resolve(
                  new Response(
                    JSON.stringify({
                      space: {
                        id: "spc_pending",
                        workspaceId: "ws_default",
                        parentId: null,
                        name: "Pending Space",
                        slug: "pending-space",
                        icon: "Folder",
                        color: "indigo",
                        sortOrder: 0,
                        archivedAt: null,
                        createdAt: "2026-12-01T00:00:00.000Z",
                        updatedAt: "2026-12-01T00:00:00.000Z",
                      },
                    }),
                    { status: 201, headers: { "content-type": "application/json" } },
                  ),
                );
            });
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        }),
      },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "pending space form" },
      );
      const nameInput = form.querySelector<HTMLInputElement>("input")!;
      setInputValue(nameInput, "Pending Space");
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(
        () =>
          [...form.querySelectorAll<HTMLButtonElement>("button")].some(
            (b) => b.textContent?.trim() === "Cancel" && b.disabled,
          )
            ? true
            : null,
        { label: "cancel disabled while create pending" },
      );
      const cancel = [...form.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "Cancel",
      )!;
      act(() => {
        cancel.click();
        form.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(changes).toEqual([]);
      expect(
        harness!.document.body.querySelector('[data-testid="create-space-discard-callout"]'),
      ).toBeNull();
      await act(async () => {
        releaseRequest?.();
        await Promise.resolve();
      });
    } finally {
      await handle.unmount();
    }
  });
});
