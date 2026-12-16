import "./test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import {
  isSmartTapToEditGesture,
  isTapSelectionCollapsed,
  isTapToEditDocumentKind,
  isTapToEditExcludedTarget,
  observeSmartTapToEdit,
  resolveTapDisplacementPx,
  TAP_TO_EDIT_EXCLUDED_SELECTOR,
  type SmartTapToEditContext,
} from "./mobile-editor-tap-to-edit.ts";

let harness: EditorHostDomHarness | null = null;

afterEach(() => {
  harness?.cleanup();
  harness = null;
});

function makeTarget(html: string): Element {
  const wrapper = document.createElement("div");
  wrapper.innerHTML = html;
  document.body.appendChild(wrapper);
  const target = wrapper.firstElementChild;
  if (!target) throw new Error("Expected target element");
  return target;
}

describe("mobile-editor-tap-to-edit pure guards", () => {
  test("excludes every interactive selector and descendant while allowing plain body content", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const interactiveMarkup = [
      '<a href="https://inkade.dev"><span>link</span></a>',
      "<button><span>button</span></button>",
      '<input type="checkbox" />',
      '<div role="checkbox"><span>checkbox</span></div>',
      '<span data-wikilink="Target">wikilink</span>',
      '<mark data-highlight-id="hl_1">highlight</mark>',
      '<mark data-comment-id="cmt_1">comment</mark>',
      '<mark data-binding-id="bnd_1">agent binding</mark>',
      '<div data-testid="inkade-pending-block">pending</div>',
      '<div data-testid="inkade-artifact-fallback-card"><span>artifact</span></div>',
      '<button data-mermaid-zoom="in">zoom</button>',
      '<div data-code-header="true">code header</div>',
      '<button data-outline-collapsed-pill="true">collapsed</button>',
      '<div data-testid="inkade-view-block">block</div>',
    ];
    for (const markup of interactiveMarkup) {
      const target = makeTarget(markup);
      expect(isTapToEditExcludedTarget(target)).toBe(true);
      const descendant = target.querySelector("span");
      if (descendant) expect(isTapToEditExcludedTarget(descendant)).toBe(true);
    }
    expect(TAP_TO_EDIT_EXCLUDED_SELECTOR).toContain('[data-testid="inkade-view-block"]');
    expect(TAP_TO_EDIT_EXCLUDED_SELECTOR).toContain("[data-binding-id]");
    expect(TAP_TO_EDIT_EXCLUDED_SELECTOR).toContain("summary");

    // A `<summary>` disclosure is interactive even when nested inside plain `<details>` prose.
    const disclosure = makeTarget("<details><summary>Architecture Notes</summary>body</details>");
    expect(isTapToEditExcludedTarget(disclosure.querySelector("summary"))).toBe(true);

    const plain = makeTarget("<p><em>plain body</em></p>");
    expect(isTapToEditExcludedTarget(plain)).toBe(false);
    expect(isTapToEditExcludedTarget(plain.firstChild ?? null)).toBe(false);
    const textNode = plain.firstChild?.firstChild;
    expect(textNode?.nodeType).toBe(3);
    expect(isTapToEditExcludedTarget(textNode ?? null)).toBe(false);

    expect(isTapToEditExcludedTarget(null)).toBe(true);
    expect(isTapToEditExcludedTarget(document)).toBe(true);
    expect(isTapToEditExcludedTarget({} as EventTarget)).toBe(true);
  });

  test("accepts only article/outline read-mode short collapsed taps below thresholds", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const plain = makeTarget("<p>body</p>");
    const base = {
      documentKind: "article" as const,
      mode: "read" as const,
      displacementPx: 7.99,
      durationMs: 349.9,
      selectionCollapsedAtPointerDown: true,
      selectionCollapsedAtPointerUp: true,
      target: plain,
    };
    expect(isTapToEditDocumentKind("article")).toBe(true);
    expect(isTapToEditDocumentKind("outline")).toBe(true);
    expect(isTapToEditDocumentKind("clip")).toBe(false);

    expect(isSmartTapToEditGesture(base)).toBe(true);
    expect(isSmartTapToEditGesture({ ...base, documentKind: "outline" })).toBe(true);
    expect(isSmartTapToEditGesture({ ...base, documentKind: "clip" })).toBe(false);
    expect(isSmartTapToEditGesture({ ...base, mode: "edit" })).toBe(false);
    expect(isSmartTapToEditGesture({ ...base, displacementPx: 8 })).toBe(false);
    expect(isSmartTapToEditGesture({ ...base, displacementPx: -0.1 })).toBe(false);
    expect(isSmartTapToEditGesture({ ...base, displacementPx: Number.NaN })).toBe(false);
    expect(isSmartTapToEditGesture({ ...base, durationMs: 350 })).toBe(false);
    expect(isSmartTapToEditGesture({ ...base, durationMs: -1 })).toBe(false);
    expect(isSmartTapToEditGesture({ ...base, durationMs: Number.NaN })).toBe(false);
    expect(isSmartTapToEditGesture({ ...base, selectionCollapsedAtPointerUp: false })).toBe(false);
    // A live selection at pointerdown means the tap itself dismissed it, not that the reader wants
    // to edit: requiring both edges keeps read-mode selection dismissal out of edit mode.
    expect(isSmartTapToEditGesture({ ...base, selectionCollapsedAtPointerDown: false })).toBe(false);
    expect(
      isSmartTapToEditGesture({
        ...base,
        target: makeTarget('<a href="https://inkade.dev">link</a>'),
      }),
    ).toBe(false);

    expect(resolveTapDisplacementPx(0, 0, 3, 4)).toBe(5);
    expect(resolveTapDisplacementPx(0, 0, 8, 0)).toBe(8);
    expect(resolveTapDisplacementPx(Number.NaN, 0, 1, 1)).toBe(
      Number.POSITIVE_INFINITY,
    );
  });

  test("detects collapsed DOM selection and fails closed without a document or selection", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    expect(isTapSelectionCollapsed()).toBe(true);
    expect(isTapSelectionCollapsed(null)).toBe(true);
    expect(isTapSelectionCollapsed({} as Document)).toBe(true);
    expect(
      isTapSelectionCollapsed({ getSelection: () => null } as unknown as Document),
    ).toBe(true);

    const paragraph = makeTarget("<p>selectable text</p>");
    const textNode = paragraph.firstChild as Text;
    const selection = window.getSelection();
    if (!selection) throw new Error("Expected a DOM Selection");
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 4);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(isTapSelectionCollapsed(document)).toBe(false);

    selection.removeAllRanges();
    const collapsed = document.createRange();
    collapsed.setStart(textNode, 1);
    collapsed.collapse(true);
    selection.addRange(collapsed);
    expect(isTapSelectionCollapsed(document)).toBe(true);
  });
});

describe("observeSmartTapToEdit pointer gesture controller", () => {
  function pointerEvent(type: string, x?: number, y?: number): Event {
    if (x === undefined || y === undefined) {
      return new window.Event(type, { bubbles: true });
    }
    return new window.MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    });
  }

  function setup(): {
    readonly container: HTMLDivElement;
    readonly body: HTMLParagraphElement;
    readonly requests: string[];
  } {
    const container = document.createElement("div");
    const body = document.createElement("p");
    body.textContent = "read body";
    container.appendChild(body);
    document.body.appendChild(container);
    return { container, body, requests: [] };
  }

  test("emits request_edit_mode for short collapsed body taps and ignores drags, long presses, selections, and interactive targets", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const fixture = setup();
    const cleanup = observeSmartTapToEdit({
      container: fixture.container,
      getContext: () => ({
        documentId: "doc_tap",
        documentKind: "article",
        mode: "read",
        hasReceivedDocument: true,
      }),
      onRequestEditMode: (documentId) => fixture.requests.push(documentId),
      now: () => currentNow,
    });
    let currentNow = 1_000;

    // Valid short tap.
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 20, 30));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 24, 32));
    expect(fixture.requests).toEqual(["doc_tap"]);

    // Drag >= 8px must not emit.
    currentNow = 2_000;
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 20, 30));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 28, 30));
    expect(fixture.requests).toEqual(["doc_tap"]);

    // Duration >= 350ms must not emit.
    currentNow = 3_000;
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 20, 30));
    currentNow = 3_350;
    fixture.body.dispatchEvent(pointerEvent("pointerup", 20, 30));
    expect(fixture.requests).toEqual(["doc_tap"]);

    // Duration just below threshold emits.
    currentNow = 4_000;
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 20, 30));
    currentNow = 4_349;
    fixture.body.dispatchEvent(pointerEvent("pointerup", 20, 30));
    expect(fixture.requests).toEqual(["doc_tap", "doc_tap"]);

    // Missing pointer coordinates fall back to 0 and still work.
    currentNow = 5_000;
    fixture.body.dispatchEvent(pointerEvent("pointerdown"));
    fixture.body.dispatchEvent(pointerEvent("pointerup"));
    expect(fixture.requests).toEqual(["doc_tap", "doc_tap", "doc_tap"]);

    // Non-collapsed selection blocks tap-to-edit.
    const textNode = fixture.body.firstChild as Text;
    const selection = window.getSelection();
    if (!selection) throw new Error("Expected a DOM Selection");
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 4);
    selection.removeAllRanges();
    selection.addRange(range);
    currentNow = 6_000;
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 10, 10));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 10, 10));
    expect(fixture.requests).toHaveLength(3);
    selection.removeAllRanges();

    // Interactive pointerdown or pointerup target blocks tap-to-edit.
    const button = document.createElement("button");
    fixture.body.appendChild(button);
    currentNow = 7_000;
    button.dispatchEvent(pointerEvent("pointerdown", 10, 10));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 10, 10));
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 10, 10));
    button.dispatchEvent(pointerEvent("pointerup", 10, 10));
    expect(fixture.requests).toHaveLength(3);

    // pointercancel discards the pending gesture.
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 10, 10));
    fixture.body.dispatchEvent(pointerEvent("pointercancel"));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 10, 10));
    // pointerup without pointerdown is ignored.
    fixture.body.dispatchEvent(pointerEvent("pointerup", 10, 10));
    expect(fixture.requests).toHaveLength(3);

    cleanup();
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 10, 10));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 10, 10));
    expect(fixture.requests).toHaveLength(3);
  });

  test("tapping prose to dismiss an active read-mode selection never requests edit mode", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const fixture = setup();
    const cleanup = observeSmartTapToEdit({
      container: fixture.container,
      getContext: () => ({
        documentId: "doc_dismiss",
        documentKind: "article",
        mode: "read",
        hasReceivedDocument: true,
      }),
      onRequestEditMode: (documentId) => fixture.requests.push(documentId),
    });
    const selectWord = (): void => {
      const textNode = fixture.body.firstChild as Text;
      const selection = window.getSelection();
      if (!selection) throw new Error("Expected a DOM Selection");
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 4);
      selection.removeAllRanges();
      selection.addRange(range);
    };
    const collapseSelection = (): void => {
      const selection = window.getSelection();
      if (!selection) throw new Error("Expected a DOM Selection");
      selection.removeAllRanges();
    };

    // Browser order for a tap that dismisses a selection: pointerdown fires while the old range is
    // still live and mousedown collapses it before pointerup, so only one edge looks collapsed.
    selectWord();
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 20, 30));
    collapseSelection();
    fixture.body.dispatchEvent(pointerEvent("pointerup", 20, 30));
    expect(fixture.requests).toEqual([]);

    // The next tap starts from an already-collapsed selection and is a genuine request.
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 20, 30));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 21, 31));
    expect(fixture.requests).toEqual(["doc_dismiss"]);

    cleanup();
  });

  test("ignores `<summary>` disclosures and agent binding marks inside read-mode prose", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const container = document.createElement("div");
    container.innerHTML =
      '<details open><summary>Architecture Notes</summary><p>toggle body</p></details>' +
      '<p><mark data-binding-id="bnd_1">agent binding</mark></p>';
    document.body.appendChild(container);
    const requests: string[] = [];
    const cleanup = observeSmartTapToEdit({
      container,
      getContext: () => ({
        documentId: "doc_disclosure",
        documentKind: "article",
        mode: "read",
        hasReceivedDocument: true,
      }),
      onRequestEditMode: (documentId) => requests.push(documentId),
    });

    const summary = container.querySelector("summary");
    const bindingMark = container.querySelector('mark[data-binding-id="bnd_1"]');
    if (!summary || !bindingMark) throw new Error("Expected disclosure fixtures");
    for (const target of [summary, bindingMark]) {
      target.dispatchEvent(pointerEvent("pointerdown", 10, 10));
      target.dispatchEvent(pointerEvent("pointerup", 10, 10));
    }
    expect(requests).toEqual([]);

    // Plain prose inside the same disclosure still flips into edit mode.
    const toggleBody = container.querySelector("details p");
    if (!toggleBody) throw new Error("Expected disclosure body");
    toggleBody.dispatchEvent(pointerEvent("pointerdown", 10, 10));
    toggleBody.dispatchEvent(pointerEvent("pointerup", 10, 10));
    expect(requests).toEqual(["doc_disclosure"]);

    cleanup();
    container.remove();
  });

  test("honors clip/edit/missing-document guards, injected selection/doc, and default clock", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const fixture = setup();
    let context: SmartTapToEditContext | null = {
      documentId: "doc_ctx",
      documentKind: "clip",
      mode: "read",
      hasReceivedDocument: true,
    };
    let collapsed = true;
    const cleanup = observeSmartTapToEdit({
      container: fixture.container,
      getContext: () => context,
      onRequestEditMode: (documentId) => fixture.requests.push(documentId),
      doc: document,
      selectionCollapsed: () => collapsed,
    });

    fixture.body.dispatchEvent(pointerEvent("pointerdown", 5, 5));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 5, 5));
    expect(fixture.requests).toEqual([]);

    context = {
      documentId: "doc_edit",
      documentKind: "article",
      mode: "edit",
      hasReceivedDocument: true,
    };
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 5, 5));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 5, 5));
    expect(fixture.requests).toEqual([]);

    context = {
      documentId: "doc_hidden",
      documentKind: "article",
      mode: "read",
      hasReceivedDocument: false,
    };
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 5, 5));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 5, 5));
    expect(fixture.requests).toEqual([]);

    context = null;
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 5, 5));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 5, 5));
    expect(fixture.requests).toEqual([]);

    context = {
      documentId: "doc_ok",
      documentKind: "outline",
      mode: "read",
      hasReceivedDocument: true,
    };
    collapsed = false;
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 5, 5));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 5, 5));
    expect(fixture.requests).toEqual([]);

    collapsed = true;
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 5, 5));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 6, 6));
    expect(fixture.requests).toEqual(["doc_ok"]);
    cleanup();

    // Default now/selection path works with an omitted doc option.
    const defaultRequests: string[] = [];
    const defaultCleanup = observeSmartTapToEdit({
      container: fixture.container,
      getContext: () => ({
        documentId: "doc_default_clock",
        documentKind: "article",
        mode: "read",
        hasReceivedDocument: true,
      }),
      onRequestEditMode: (documentId) => defaultRequests.push(documentId),
    });
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 0, 0));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 0, 0));
    expect(defaultRequests).toEqual(["doc_default_clock"]);
    defaultCleanup();

    const explicitDocRequests: string[] = [];
    const explicitDocCleanup = observeSmartTapToEdit({
      container: fixture.container,
      getContext: () => ({
        documentId: "doc_explicit_doc",
        documentKind: "outline",
        mode: "read",
        hasReceivedDocument: true,
      }),
      onRequestEditMode: (documentId) => explicitDocRequests.push(documentId),
      doc: document,
    });
    fixture.body.dispatchEvent(pointerEvent("pointerdown", 0, 0));
    fixture.body.dispatchEvent(pointerEvent("pointerup", 0, 0));
    expect(explicitDocRequests).toEqual(["doc_explicit_doc"]);
    explicitDocCleanup();

    const noop = observeSmartTapToEdit({
      container: null,
      getContext: () => null,
      onRequestEditMode: () => {},
    });
    noop();
  });
});
