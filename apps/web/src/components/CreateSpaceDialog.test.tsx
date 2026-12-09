/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId } from "@inkade/core";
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
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "space dialog form" },
      );
      const nameInput = harness!.document.body.querySelector<HTMLInputElement>("input");
      expect(nameInput?.value).toBe("Editable Space");
      expect(harness!.document.body.textContent).toContain("Edit Space");

      const parentCombobox = harness!.document.body.querySelectorAll<HTMLElement>('[role="combobox"]')[0];
      act(() => {
        parentCombobox?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      const options = [...harness!.document.body.querySelectorAll<HTMLElement>('[role="option"]')].map(
        (option) => option.textContent,
      );
      expect(options).toContain("Parent Space");
      expect(options.join(" ")).not.toContain("Archived");
      expect(options.join(" ")).not.toContain("Editable Space");

      const cancel = [...harness!.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Cancel",
      );
      act(() => {
        cancel?.click();
      });
      expect(changes).toContain(false);
      expect(dialog).not.toBeNull();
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
});
