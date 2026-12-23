/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog.tsx";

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

describe("CreateWorkspaceDialog", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("validates required name and creates a workspace from trimmed input", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requests: Array<{ url: string; body: string }> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = requestUrl(input);
      if (url.includes("/api/v1/workspaces") && init?.method === "POST") {
        requests.push({ url, body: requestBody(init.body) });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspace: {
                workspaceId: "ws_created",
                slug: "created",
                name: "Created Workspace",
                role: "owner",
                ownerUserId: "usr_test",
                memberCount: 1,
                createdAt: "2026-12-01T00:00:00.000Z",
              },
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const changes: boolean[] = [];
    const created: string[] = [];
    const handle = await renderWithApp(
      <CreateWorkspaceDialog
        onCreated={(workspace) => created.push(workspace.workspaceId)}
        onOpenChange={(open) => changes.push(open)}
        open
      />,
      { container: harness!.container, client },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "workspace dialog form" },
      );
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await Promise.resolve();
      expect(requests).toHaveLength(0);

      const nameInput = harness!.document.body.querySelector<HTMLInputElement>("input");
      expect(nameInput).not.toBeNull();
      setInputValue(nameInput!, " Created Workspace ");
      const inputs = harness!.document.body.querySelectorAll<HTMLInputElement>("input");
      setInputValue(inputs[1]!, " created ");
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(() => requests.length > 0, { label: "create workspace request" });
      expect(JSON.parse(requests[0]!.body)).toEqual({
        name: "Created Workspace",
        slug: "created",
      });
      await waitForCondition(() => created.length > 0, { label: "onCreated callback" });
      expect(created).toEqual(["ws_created"]);
      expect(changes).toContain(false);
    } finally {
      await handle.queryClient.cancelQueries();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      await handle.unmount();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    }
  });

  it("shows a non-ASCII slug guidance hint when the suggested slug is empty", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();
    const handle = await renderWithApp(
      <CreateWorkspaceDialog onOpenChange={() => undefined} open />,
      { container: harness.container, client },
    );
    try {
      await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "workspace dialog form" },
      );
      const nameInput = harness.document.body.querySelector<HTMLInputElement>("input");
      expect(nameInput).not.toBeNull();
      setInputValue(nameInput!, "研发工作区");
      const hint = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="workspace-slug-non-ascii-hint"]'),
        { label: "non-ASCII slug hint" },
      );
      expect(hint.textContent).toContain("Non-ASCII");
    } finally {
      await handle.queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
