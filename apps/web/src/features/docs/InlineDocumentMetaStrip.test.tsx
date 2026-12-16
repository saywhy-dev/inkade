import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { InlineDocumentMetaStrip } from "./InlineDocumentMetaStrip.tsx";

describe("InlineDocumentMetaStrip quiet state", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("keeps every real control mounted and directly clickable with no hover ghost overlay", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_quiet_meta"),
      spaceId: asSpaceId("spc_quiet"),
    });
    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve([]);
    client.links.list = () => Promise.resolve([]);
    client.workflows.listStates = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);
    let propsToggles = 0;

    rendered = await renderWithApp(
      <InlineDocumentMetaStrip
        activeSpaces={[makeTestSpace({ id: doc.spaceId })]}
        doc={doc}
        isReadOnly={false}
        onChangeSpace={() => undefined}
        onToggleAttachments={() => undefined}
        onTogglePropsComposer={() => {
          propsToggles += 1;
        }}
        onUpdateTags={() => undefined}
        spaceSchemaFields={[]}
      />,
      { container: harness.container, client },
    );

    const strip = harness.container.querySelector('[data-testid="inline-document-meta-strip"]');
    expect(strip).not.toBeNull();
    expect(strip?.getAttribute("data-quiet")).toBe("true");
    // The z-10 hover-swap hint must not exist any more.
    expect(harness.container.querySelector('[data-testid="doc-meta-quiet-hint"]')).toBeNull();

    const controls = harness.container.querySelector<HTMLElement>('[data-testid="doc-meta-strip-controls"]');
    if (!controls) throw new Error("Expected doc-meta-strip-controls");
    expect(controls.className).not.toContain("opacity-65");
    expect(controls.className).not.toContain("opacity-0");
    expect(controls.className).not.toContain("pointer-events-none");
    expect(controls.className).not.toContain("group-hover/meta-strip:opacity-0");

    for (const testId of ["doc-meta-space-select", "doc-meta-add-tag-btn", "doc-meta-props-toggle"]) {
      const el = harness.container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      expect(el).not.toBeNull();
      for (let node: HTMLElement | null = el; node; node = node.parentElement) {
        // Exact class token only: Button's `[&_svg]:pointer-events-none` targets icons, not the control.
        expect(node.className.split(/\s+/)).not.toContain("pointer-events-none");
      }
    }

    const addTagBtn = harness.container.querySelector('[data-testid="doc-meta-add-tag-btn"]');
    if (!addTagBtn) throw new Error("Expected add-tag button");
    act(() => {
      addTagBtn.dispatchEvent(new harness!.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="doc-meta-tag-input"]'),
        { label: "quiet add-tag button opens real editor" },
      ),
    ).not.toBeNull();

    const propsToggle = harness.container.querySelector('[data-testid="doc-meta-props-toggle"]');
    if (!propsToggle) throw new Error("Expected props toggle");
    act(() => {
      propsToggle.dispatchEvent(new harness!.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(propsToggles).toBe(1);
  });
});
