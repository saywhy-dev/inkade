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
import { SavedViewCreateDialog } from "./SavedViewCreateDialog.tsx";

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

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

describe("SavedViewCreateDialog", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("validates the name, switches display mode/color and submits a saved view payload", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = requestUrl(input);
      if (url.includes("/api/v1/saved-views") && init?.method === "POST") {
        requests.push({ url, body: JSON.parse(requestBody(init.body)) as Record<string, unknown> });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: "sv_created",
              name: "Research Queue",
              icon: "Bookmark",
              color: "rose",
              displayMode: "board",
              groupByField: "status",
              sortOrder: 10,
              filter: { viewMode: "board", tag: "research" },
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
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
    const handle = await renderWithApp(
      <SavedViewCreateDialog
        existingCount={1}
        onOpenChange={(open) => changes.push(open)}
        open
        spaces={[makeTestSpace({ id: asSpaceId("spc_saved"), name: "Saved Space" })]}
      />,
      { container: harness!.container, client },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "saved view form" },
      );
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await Promise.resolve();
      expect(requests).toHaveLength(0);

      const nameInput = harness!.document.body.querySelector<HTMLInputElement>("input");
      setInputValue(nameInput!, "  Research Queue  ");

      const colorSwatches = harness!.document.body.querySelectorAll<HTMLButtonElement>(
        "button[aria-pressed]",
      );
      expect(colorSwatches.length).toBeGreaterThan(0);
      click(colorSwatches[1]);

      const comboboxes = harness!.document.body.querySelectorAll<HTMLElement>('[role="combobox"]');
      click(comboboxes[comboboxes.length - 1]);
      const boardOption = await waitForCondition(
        () =>
          [...harness!.document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
            (option) => option.textContent?.includes("Board"),
          ),
        { label: "board display mode option" },
      );
      act(() => {
        boardOption.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
        boardOption.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true }));
        boardOption.click();
      });

      const inputs = harness!.document.body.querySelectorAll<HTMLInputElement>("input");
      const groupByInput = [...inputs].find(
        (input) => input.placeholder?.toLowerCase().includes("field"),
      );
      if (groupByInput) setInputValue(groupByInput, " status ");

      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(() => requests.length > 0, { label: "saved view create request" });
      expect(requests[0]!.body.name).toBe("Research Queue");
      expect(requests[0]!.body.displayMode).toBe("board");
      expect(requests[0]!.body.sortOrder).toBe(10);
      expect(requests[0]!.body.filter).toMatchObject({ viewMode: "board" });
      expect(changes).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });
});
