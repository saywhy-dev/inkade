import "./test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import {
  buildReadSelectionChangeMessage,
  clearDomSelection,
  extractReadSelectionSnapshot,
  observeReadSelection,
  READ_SELECTION_DEBOUNCE_MS,
  type MobileReadSelectionChangeMessage,
  type ReadSelectionObserverScheduler,
} from "./mobile-editor-read-selection.ts";

let harness: EditorHostDomHarness | null = null;

afterEach(() => {
  harness?.cleanup();
  harness = null;
});

function createRect(partial: Partial<DOMRect>): DOMRect {
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    width: 0,
    height: 0,
    right: 0,
    bottom: 0,
    toJSON: () => ({}),
    ...partial,
  };
}

function selectTextRange(
  textNode: Text,
  start: number,
  end: number,
  rect?: DOMRect,
): Range {
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  if (rect) {
    range.getBoundingClientRect = () => rect;
  }
  const selection = window.getSelection();
  if (!selection) throw new Error("Expected a DOM Selection");
  selection.removeAllRanges();
  selection.addRange(range);
  return range;
}

function createProseContainer(text: string): {
  readonly container: HTMLDivElement;
  readonly prose: HTMLDivElement;
  readonly textNode: Text;
} {
  const container = document.createElement("div");
  const prose = document.createElement("div");
  prose.className = "inkade-prose";
  const textNode = document.createTextNode(text);
  prose.appendChild(textNode);
  container.appendChild(prose);
  document.body.appendChild(container);
  return { container, prose, textNode };
}

describe("mobile-editor-read-selection snapshots", () => {
  test("extracts trimmed quote, bounded 48-char context, and finite viewport rect inside .inkade-prose", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const text = `${"A".repeat(60)}  QUOTE  ${"B".repeat(60)}`;
    const { container, textNode } = createProseContainer(text);
    selectTextRange(
      textNode,
      60,
      69,
      createRect({ top: 120, left: 24, width: 90, height: 20, bottom: 140, right: 114 }),
    );

    const snapshot = extractReadSelectionSnapshot(container);
    expect(snapshot.active).toBe(true);
    expect(snapshot.quote).toBe("QUOTE");
    expect(snapshot.prefixContext).toBe("A".repeat(48));
    expect(snapshot.suffixContext).toBe("B".repeat(48));
    expect(snapshot.prefixContext?.length).toBe(48);
    expect(snapshot.suffixContext?.length).toBe(48);
    expect(snapshot.rect).toEqual({ top: 120, left: 24, width: 90, height: 20 });

    // Container itself can be the .inkade-prose scope.
    const snapshotFromProse = extractReadSelectionSnapshot(
      container.querySelector<HTMLElement>(".inkade-prose"),
    );
    expect(snapshotFromProse.active).toBe(true);
    expect(snapshotFromProse.quote).toBe("QUOTE");
  });

  test("returns inactive for missing scope, collapsed selection, whitespace-only quote, or selection outside prose", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const { container, textNode } = createProseContainer("alpha beta gamma");

    expect(extractReadSelectionSnapshot(null).active).toBe(false);
    expect(extractReadSelectionSnapshot(document.createElement("div")).active).toBe(false);

    const selection = window.getSelection();
    if (!selection) throw new Error("Expected a DOM Selection");
    selection.removeAllRanges();
    expect(extractReadSelectionSnapshot(container).active).toBe(false);

    const collapsed = document.createRange();
    collapsed.setStart(textNode, 2);
    collapsed.collapse(true);
    selection.removeAllRanges();
    selection.addRange(collapsed);
    expect(extractReadSelectionSnapshot(container).active).toBe(false);

    const outside = document.createElement("p");
    outside.textContent = "outside prose";
    document.body.appendChild(outside);
    selectTextRange(outside.firstChild as Text, 0, 7);
    expect(extractReadSelectionSnapshot(container).active).toBe(false);

    const whitespace = document.createElement("div");
    whitespace.className = "inkade-prose";
    const wsText = document.createTextNode("   ");
    whitespace.appendChild(wsText);
    document.body.appendChild(whitespace);
    selectTextRange(wsText, 0, 3);
    expect(extractReadSelectionSnapshot(whitespace).active).toBe(false);
  });

  test("omits non-finite rects, clamps out-of-bounds rects, and caps very long quotes", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const longText = "x".repeat(5000);
    const { container, textNode } = createProseContainer(longText);
    selectTextRange(
      textNode,
      0,
      5000,
      createRect({ top: Number.NaN, left: 0, width: 10, height: 10 }),
    );
    const noRect = extractReadSelectionSnapshot(container);
    expect(noRect.active).toBe(true);
    expect(noRect.rect).toBeUndefined();
    expect(noRect.quote?.length).toBe(4000);

    selectTextRange(
      textNode,
      0,
      10,
      createRect({ top: -200_000, left: 250_000, width: -5, height: 500_000 }),
    );
    const clamped = extractReadSelectionSnapshot(container);
    expect(clamped.rect).toEqual({
      top: -100_000,
      left: 100_000,
      width: 0,
      height: 100_000,
    });
  });

  test("builds active and inactive read_selection_change payloads without undefined optional fields", () => {
    expect(buildReadSelectionChangeMessage("doc_1", { active: false })).toEqual({
      kind: "read_selection_change",
      documentId: "doc_1",
      active: false,
    });
    expect(
      buildReadSelectionChangeMessage("doc_1", { active: true, quote: "  " }),
    ).toEqual({
      kind: "read_selection_change",
      documentId: "doc_1",
      active: false,
    });
    const active = buildReadSelectionChangeMessage("doc_2", {
      active: true,
      quote: "hello",
      prefixContext: "before",
      suffixContext: "after",
      rect: { top: 1, left: 2, width: 3, height: 4 },
    });
    expect(active).toEqual({
      kind: "read_selection_change",
      documentId: "doc_2",
      active: true,
      quote: "hello",
      prefixContext: "before",
      suffixContext: "after",
      rect: { top: 1, left: 2, width: 3, height: 4 },
    });
    expect("prefixContext" in active).toBe(true);
    const minimal = buildReadSelectionChangeMessage("doc_3", {
      active: true,
      quote: "solo",
    });
    expect(minimal).toEqual({
      kind: "read_selection_change",
      documentId: "doc_3",
      active: true,
      quote: "solo",
    });
    expect("prefixContext" in minimal).toBe(false);
    expect("rect" in minimal).toBe(false);
  });

  test("clearDomSelection clears an active DOM selection and fails closed when selection APIs are absent", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const { container, textNode } = createProseContainer("select me");
    selectTextRange(textNode, 0, 6);
    expect(clearDomSelection()).toBe(true);
    expect(window.getSelection()?.rangeCount).toBe(0);
    expect(clearDomSelection(document)).toBe(false);
    expect(clearDomSelection(null)).toBe(false);
    expect(
      clearDomSelection({ getSelection: () => null } as unknown as Document),
    ).toBe(false);
    expect(clearDomSelection({} as unknown as Document)).toBe(false);
    expect(extractReadSelectionSnapshot(container).active).toBe(false);
  });
});

describe("observeReadSelection debounce observer", () => {
  interface ScheduledTask {
    readonly callback: () => void;
    readonly delayMs: number;
  }

  function createFakeScheduler(): {
    readonly scheduler: ReadSelectionObserverScheduler;
    readonly scheduled: ScheduledTask[];
    readonly cancelled: unknown[];
  } {
    const scheduled: ScheduledTask[] = [];
    const cancelled: unknown[] = [];
    let nextHandle = 1;
    return {
      scheduler: {
        schedule: (callback, delayMs) => {
          const handle = nextHandle++;
          scheduled.push({ callback, delayMs });
          return handle;
        },
        cancel: (handle) => {
          cancelled.push(handle);
        },
      },
      scheduled,
      cancelled,
    };
  }

  test("debounces selectionchange by 80ms, coalesces bursts, and emits active/inactive snapshots", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const { container, textNode } = createProseContainer(
      `${"P".repeat(60)}QUOTED${"S".repeat(60)}`,
    );
    const fake = createFakeScheduler();
    const emitted: MobileReadSelectionChangeMessage[] = [];
    const cleanup = observeReadSelection({
      documentId: "doc_read",
      container,
      emit: (message) => emitted.push(message),
      scheduler: fake.scheduler,
    });

    selectTextRange(textNode, 60, 66, createRect({ top: 10, left: 5, width: 50, height: 16 }));
    document.dispatchEvent(new Event("selectionchange"));
    document.dispatchEvent(new Event("selectionchange"));
    expect(fake.scheduled.map((task) => task.delayMs)).toEqual([
      READ_SELECTION_DEBOUNCE_MS,
      READ_SELECTION_DEBOUNCE_MS,
    ]);
    expect(fake.cancelled).toEqual([1]);
    expect(emitted).toEqual([]);

    fake.scheduled[1]?.callback();
    expect(emitted).toEqual([
      {
        kind: "read_selection_change",
        documentId: "doc_read",
        active: true,
        quote: "QUOTED",
        prefixContext: "P".repeat(48),
        suffixContext: "S".repeat(48),
        rect: { top: 10, left: 5, width: 50, height: 16 },
      },
    ]);

    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    fake.scheduled[2]?.callback();
    expect(emitted[1]).toEqual({
      kind: "read_selection_change",
      documentId: "doc_read",
      active: false,
    });

    // Cleanup cancels a pending debounce and detaches the listener.
    document.dispatchEvent(new Event("selectionchange"));
    expect(fake.scheduled).toHaveLength(4);
    cleanup();
    expect(fake.cancelled).toEqual([1, 4]);
    document.dispatchEvent(new Event("selectionchange"));
    expect(fake.scheduled).toHaveLength(4);
    // A late scheduled callback after disposal must not emit.
    fake.scheduled[3]?.callback();
    expect(emitted).toHaveLength(2);
  });

  test("supports injected selection/document sources, missing containers, and default debounce scheduling", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const { container, textNode } = createProseContainer("default scheduler quote");
    const emitted: MobileReadSelectionChangeMessage[] = [];
    const noop = observeReadSelection({
      documentId: "doc_missing",
      container: null,
      emit: (message) => emitted.push(message),
    });
    noop();
    const noDoc = observeReadSelection({
      documentId: "doc_no_doc",
      container,
      doc: null,
      emit: (message) => emitted.push(message),
    });
    noDoc();

    const cleanup = observeReadSelection({
      documentId: "doc_default",
      container,
      doc: document,
      selection: () => window.getSelection(),
      emit: (message) => emitted.push(message),
    });
    selectTextRange(textNode, 0, 7);
    document.dispatchEvent(new Event("selectionchange"));
    await new Promise((resolve) => setTimeout(resolve, READ_SELECTION_DEBOUNCE_MS + 30));
    expect(emitted).toEqual([
      {
        kind: "read_selection_change",
        documentId: "doc_default",
        active: true,
        quote: "default",
        suffixContext: " scheduler quote",
        rect: { top: 0, left: 0, width: 0, height: 0 },
      },
    ]);

    document.dispatchEvent(new Event("selectionchange"));
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, READ_SELECTION_DEBOUNCE_MS + 30));
    expect(emitted).toHaveLength(1);
  });
});
