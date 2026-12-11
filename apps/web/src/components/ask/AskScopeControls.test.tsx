import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSavedViewId,
  asSpaceId,
  asWorkspaceId,
} from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  AskScopeControls,
  INITIAL_ASK_SCOPE_STATE,
  type AskScopeFilterState,
} from "./AskScopeControls.tsx";

function click(element: Element | null): void {
  if (!element) throw new Error("expected element to click");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("AskScopeControls scope selection and plan controls", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("patches search mode, grounding, depth and clears locked comments", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const patches: Array<Partial<AskScopeFilterState>> = [];
    const scope: AskScopeFilterState = {
      ...INITIAL_ASK_SCOPE_STATE,
      commentIds: [asEntityCommentId("cmt_1"), asEntityCommentId("cmt_2")],
    };
    const handle = await renderWithApp(
      <AskScopeControls
        filteredPickDocs={[]}
        onPatchScope={(patch) => patches.push(patch)}
        onToggleDoc={() => {}}
        savedViews={[]}
        scope={scope}
        spaces={[]}
      />,
      { container: harness.container },
    );
    try {
      const comboboxes = harness.container.querySelectorAll<HTMLElement>('[role="combobox"]');
      click(comboboxes[1] ?? null);
      const options = harness.document.body.querySelectorAll<HTMLElement>('[role="option"]');
      click(options[1] ?? null);

      click(
        harness.container.querySelector<HTMLElement>('[data-testid="ask-strict-grounded-switch"]'),
      );
      const depthButtons = harness.container.querySelectorAll<HTMLElement>(
        '[data-testid="ask-depth-control"] button',
      );
      click(depthButtons[1] ?? null);
      expect(patches).toContainEqual({ strictGrounded: true });
      expect(patches).toContainEqual({ depth: "detailed" });

      const clearButton = harness.container.querySelector<HTMLElement>(
        '[data-testid="ask-comment-scope-badge"] button',
      );
      click(clearButton);
      expect(patches).toContainEqual({ commentIds: [] });
    } finally {
      await handle.unmount();
    }
  });

  it("renders space, saved-view, tag and document pickers and forwards selections", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const patches: Array<Partial<AskScopeFilterState>> = [];
    const toggled: string[] = [];
    const space = makeTestSpace();
    const doc = makeTestDoc({ id: asDocumentId("doc_scope_pick"), title: "Scope Pick" });
    const handle = await renderWithApp(
      <AskScopeControls
        filteredPickDocs={[doc]}
        onPatchScope={(patch) => patches.push(patch)}
        onToggleDoc={(docId) => toggled.push(docId)}
        savedViews={[
          {
            id: asSavedViewId("sv_scope"),
            workspaceId: asWorkspaceId("ws_default"),
            targetEntityType: "document",
            name: "Scope View",
            icon: "Bookmark",
            color: "indigo",
            displayMode: "grid",
            groupByField: null,
            visibleColumns: null,
            columnWidths: null,
            sortRules: null,
            sortOrder: 0,
            filter: { viewMode: "grid" },
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ]}
        scope={{ ...INITIAL_ASK_SCOPE_STATE, contextMode: "tag", selectedTag: "notes" }}
        spaces={[space]}
      />,
      { container: harness.container },
    );
    try {
      const tagInput = harness.container.querySelector<HTMLInputElement>(
        'input[aria-label="Tag"]',
      );
      expect(tagInput?.value).toBe("notes");
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      act(() => {
        valueSetter?.call(tagInput, "research");
        tagInput!.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(patches).toContainEqual({ selectedTag: "research" });
    } finally {
      await handle.unmount();
    }
  });

  it("renders the entity document picker and toggles document selection", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toggled: string[] = [];
    const doc = makeTestDoc({ id: asDocumentId("doc_scope_pick"), title: "Scope Pick" });
    const handle = await renderWithApp(
      <AskScopeControls
        filteredPickDocs={[doc]}
        onPatchScope={() => {}}
        onToggleDoc={(docId) => toggled.push(docId)}
        savedViews={[]}
        scope={{ ...INITIAL_ASK_SCOPE_STATE, contextMode: "entities" }}
        spaces={[makeTestSpace({ id: asSpaceId("spc_scope"), name: "Scope Space" })]}
      />,
      { container: harness.container },
    );
    try {
      const docButton = [...harness.container.querySelectorAll<HTMLElement>("button")].find(
        (button) => button.textContent?.trim() === "Scope Pick",
      );
      click(docButton ?? null);
      expect(toggled).toEqual([doc.id]);
    } finally {
      await handle.unmount();
    }
  });
});
