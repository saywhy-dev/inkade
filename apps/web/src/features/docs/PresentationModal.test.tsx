import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asTaskId } from "@inkade/core";
import { buildStandaloneDocumentHtml, renderExportMarkdownToHtml } from "@inkade/editor/core";
import { ArticleReader } from "@inkade/editor/reader";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestDoc } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  formatPresentationSlideLabel,
  PresentationModal,
  PresentationStage,
} from "./PresentationModal.tsx";

describe("PresentationModal & speaker notes isolation", () => {
  let harness: WebDomHarness | null = null;

  beforeAll(() => {
    initInkadeI18n("en-US");
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("strips <!-- notes: ... --> from ArticleReader and standalone HTML export", () => {
    initInkadeI18n("en-US");
    const markdown = [
      "# Quarterly Research",
      "",
      "Public insight paragraph.",
      "",
      "<!-- notes: Secret presenter cue: do not show to normal readers -->",
      "",
      "```html",
      "<!-- notes: Literal example in code block should remain -->",
      "```",
    ].join("\n");

    const doc = makeTestDoc({
      id: asDocumentId("doc_presentation_reader"),
      title: "Quarterly Research",
      slug: "quarterly-research",
      excerpt: "",
      contentMarkdown: markdown,
      contentText: "",
      sourceMeta: null,
      properties: {},
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:00:00.000Z",
    });

    const readerHtml = renderToStaticMarkup(
      <InkadeI18nProvider>
        <ArticleReader document={doc} showToc={false} />
      </InkadeI18nProvider>,
    );
    expect(readerHtml).toContain("Public insight paragraph.");
    expect(readerHtml).not.toContain("Secret presenter cue");
    expect(readerHtml).toContain("Literal example in code block should remain");

    const exportFragment = renderExportMarkdownToHtml(markdown);
    expect(exportFragment).toContain("Public insight paragraph.");
    expect(exportFragment).not.toContain("Secret presenter cue");

    const standaloneHtml = buildStandaloneDocumentHtml({
      title: "Quarterly Research",
      markdown,
    });
    expect(standaloneHtml).not.toContain("Secret presenter cue");
  });

  it("navigates slides via buttons/keyboard/select, toggles speaker notes drawer (N), fullscreen (F) & Esc", async () => {
    harness = installWebDomHarness({ locale: "en-US" });

    const presentationMarkdown = [
      "# Executive Deck",
      "",
      "Opening slide content.",
      "",
      "<!-- notes: Welcome remarks for slide 1 -->",
      "",
      "---",
      "",
      "## Architecture Deep Dive",
      "",
      "```ts",
      "// divider inside code block:",
      "const sep = '---';",
      "```",
      "",
      "<!-- notes:",
      "Explain why --- inside code block does not split",
      "-->",
      "",
      "---",
      "",
      "## Next Quarter Plan",
      "",
      "- Ship milestones",
    ].join("\n");

    let closedCount = 0;
    const handle = await renderWithApp(
      <PresentationStage
        active
        markdown={presentationMarkdown}
        onRequestClose={() => {
          closedCount += 1;
        }}
        title="Executive Deck"
        typographyPrefs={{
          fontFamily: "sans",
          fontSize: "base",
          measure: "72ch",
          paper: "sepia",
        }}
      />,
      { container: harness.container },
    );

    try {
      const container = harness.container;
      const win = harness.window;
      const rootEl = container.querySelector('[data-testid="presentation-stage-root"]');
      expect(rootEl).not.toBeNull();

      const stage = container.querySelector('[data-testid="presentation-slide-stage"]');
      expect(stage?.getAttribute("data-slide-index")).toBe("0");
      expect(stage?.getAttribute("data-paper")).toBe("sepia");
      expect(stage?.textContent).toContain("Opening slide content.");
      expect(stage?.textContent).not.toContain("Welcome remarks for slide 1");
      expect(container.textContent).toContain("Slide 1 / 3");

      // Toggle speaker notes drawer via keyboard 'n'
      act(() => {
        win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "n", bubbles: true }));
      });
      const notesDrawer = container.querySelector('[data-testid="presentation-notes-drawer"]');
      expect(notesDrawer).not.toBeNull();
      expect(notesDrawer?.textContent).toContain("Welcome remarks for slide 1");

      // Navigate to slide 2 via Space key
      act(() => {
        win.dispatchEvent(
          new win.KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
        );
      });
      expect(
        container.querySelector('[data-testid="presentation-slide-stage"]')?.getAttribute("data-slide-index"),
      ).toBe("1");
      expect(container.textContent).toContain("Slide 2 / 3");
      expect(container.querySelector('[data-testid="presentation-notes-drawer"]')?.textContent).toContain(
        "Explain why --- inside code block does not split",
      );

      // Navigate to slide 3 via Next button
      const nextBtn = container.querySelector<HTMLButtonElement>('[data-testid="presentation-next"]');
      expect(nextBtn).not.toBeNull();
      act(() => {
        nextBtn?.click();
      });
      expect(
        container.querySelector('[data-testid="presentation-slide-stage"]')?.getAttribute("data-slide-index"),
      ).toBe("2");
      expect(container.textContent).toContain("Slide 3 / 3");

      // Navigate back via ArrowLeft even if a background element outside the stage is contentEditable
      const externalEditable = harness.document.createElement("div");
      externalEditable.setAttribute("contenteditable", "true");
      externalEditable.tabIndex = 0;
      harness.document.body.appendChild(externalEditable);
      Object.defineProperty(externalEditable, "isContentEditable", {
        configurable: true,
        value: true,
      });
      act(() => {
        externalEditable.dispatchEvent(
          new win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
        );
      });
      expect(
        container.querySelector('[data-testid="presentation-slide-stage"]')?.getAttribute("data-slide-index"),
      ).toBe("1");

      // Inside stage, inputs must NOT trigger presentation navigation shortcuts
      const innerInput = harness.document.createElement("input");
      container.querySelector('[data-testid="presentation-stage-root"]')?.appendChild(innerInput);
      act(() => {
        innerInput.dispatchEvent(
          new win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
        );
      });
      expect(
        container.querySelector('[data-testid="presentation-slide-stage"]')?.getAttribute("data-slide-index"),
      ).toBe("1");

      // ArrowRight still advances even when a dialog wrapper stops bubbling propagation
      const stageRoot = container.querySelector<HTMLElement>('[data-testid="presentation-stage-root"]')!;
      const stopBubble = (e: Event) => {
        if ((e as KeyboardEvent).key === "ArrowRight") e.stopPropagation();
      };
      stageRoot.addEventListener("keydown", stopBubble);
      act(() => {
        stageRoot.dispatchEvent(
          new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
        );
      });
      stageRoot.removeEventListener("keydown", stopBubble);
      expect(
        container.querySelector('[data-testid="presentation-slide-stage"]')?.getAttribute("data-slide-index"),
      ).toBe("2");
      act(() => {
        win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      });
      expect(
        container.querySelector('[data-testid="presentation-slide-stage"]')?.getAttribute("data-slide-index"),
      ).toBe("1");

      // Slide switcher uses Control UI SelectTrigger (zero raw <select> elements)
      expect(container.querySelector("select")).toBeNull();
      const selectTrigger = container.querySelector<HTMLButtonElement>(
        '[data-testid="presentation-slide-select"]',
      );
      expect(selectTrigger).not.toBeNull();
      expect(selectTrigger?.textContent).toContain("2.");

      // Navigate back to slide 0 via Home shortcut
      act(() => {
        win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Home", bubbles: true }));
      });
      expect(
        container.querySelector('[data-testid="presentation-slide-stage"]')?.getAttribute("data-slide-index"),
      ).toBe("0");

      // Toggle fullscreen via 'f' key
      await act(async () => {
        win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "f", bubbles: true }));
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          container
            .querySelector('[data-testid="presentation-stage-root"]')
            ?.getAttribute("data-fullscreen") === "true",
        { label: "presentation fullscreen toggle" },
      );

      // Close notes drawer via button click
      const toggleNotesBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="presentation-toggle-notes"]',
      );
      act(() => {
        toggleNotesBtn?.click();
      });
      expect(container.querySelector('[data-testid="presentation-notes-drawer"]')).toBeNull();

      // Exit via Escape key
      act(() => {
        win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(closedCount).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("mounts PresentationModal via Base UI Dialog portal cleanly and closes on Escape", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let closed = false;
    const handle = await renderWithApp(
      <PresentationModal
        markdown={"# Slide 1\n\n---\n\n## Slide 2"}
        onOpenChange={(v) => {
          if (!v) closed = true;
        }}
        open
        title="Dialog Deck"
      />,
      { container: harness.container },
    );

    try {
      const modal = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="presentation-modal"]'),
        { label: "PresentationModal dialog portal" },
      );
      expect(modal.textContent).toContain("Slide 1 / 2");
      expect(modal.className).toContain("h-dvh");
      expect(modal.className).toContain("w-dvw");
      const backdrop = harness.document.body.querySelector('[data-popup-part="backdrop"]');
      expect(backdrop?.className).toContain("bg-black/85");
      expect(backdrop?.className).toContain("backdrop-blur-md");

      await act(async () => {
        harness!.window.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
        await Promise.resolve();
      });
      expect(closed).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  it("propagates paperSepia to DialogPopup and uses warm muted ground in Sepia presentation mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <PresentationModal
        markdown={"# Warm Slide"}
        onOpenChange={() => {}}
        open
        title="Sepia Deck"
        typographyPrefs={{
          fontFamily: "serif",
          fontSize: "base",
          measure: "72ch",
          paper: "sepia",
        }}
      />,
      { container: harness.container },
    );

    try {
      const modal = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="presentation-modal"]'),
        { label: "Sepia PresentationModal dialog portal" },
      );
      expect(modal.classList.contains("inkade-paper-sepia")).toBe(true);
      expect(modal.getAttribute("data-paper")).toBe("sepia");
      expect(modal.className).toContain("bg-muted");
      expect(modal.className).not.toContain("bg-[var(--studio-ground");
    } finally {
      await handle.unmount();
    }
  });

  it("avoids duplicate numeric prefixes in presentation slide selector options and renders no native <select>", () => {
    expect(formatPresentationSlideLabel("报告总览", 0)).toBe("1. 报告总览");
    expect(formatPresentationSlideLabel("2. 超宽 8 列表格与嵌套示例", 1)).toBe(
      "2. 超宽 8 列表格与嵌套示例",
    );
    expect(formatPresentationSlideLabel("1. 手工编号错位章节", 2)).toBe(
      "3 · 1. 手工编号错位章节",
    );

    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <PresentationStage
          markdown={[
            "Overview intro",
            "",
            "---",
            "",
            "## 2. 超宽 8 列表格与嵌套示例",
            "",
            "---",
            "",
            "## 1. 手工编号错位章节",
          ].join("\n")}
          onRequestClose={() => {}}
          title="报告总览"
        />
      </InkadeI18nProvider>,
    );

    expect(html).not.toContain("<select");
    expect(html).toContain('data-testid="presentation-slide-select"');
    expect(html).toContain("1. 报告总览");
  });

  it("shows friendly empty state for blank markdown and restores focus + scroll position on close (W41)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const triggerBtn = harness.document.createElement("button");
    triggerBtn.textContent = "Present";
    harness.document.body.appendChild(triggerBtn);
    triggerBtn.focus();

    const scrollCalls: Array<readonly [number, number]> = [];
    Object.defineProperty(harness.window, "scrollX", { configurable: true, value: 0 });
    Object.defineProperty(harness.window, "scrollY", { configurable: true, value: 240 });
    harness.window.scrollTo = ((x: number, y: number) => {
      scrollCalls.push([x, y]);
    }) as typeof window.scrollTo;

    const handle = await renderWithApp(
      <PresentationStage
        active
        markdown={"   \n\n  "}
        onRequestClose={() => {}}
        title="Empty Deck"
      />,
      { container: harness.container },
    );

    try {
      expect(harness.container.querySelector('[data-testid="presentation-slide-stage"]')).toBeNull();
      expect(harness.container.textContent).toContain("No presentation content available for this document.");
    } finally {
      await handle.unmount();
    }
    expect(scrollCalls).toEqual([[0, 240]]);
    expect(harness.document.activeElement).toBe(triggerBtn);
    triggerBtn.remove();
  });

  it("renders resolved ```inkade-task``` embeds when resolveTask is provided and keeps missing fallback otherwise (F-P2-03)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const markdown = [
      "# Sprint Demo",
      "",
      "```inkade-task",
      "title: Live Task",
      "id: tsk_pres_1",
      "```",
    ].join("\n");

    const resolvedHandle = await renderWithApp(
      <PresentationStage
        active
        markdown={markdown}
        onRequestClose={() => {}}
        resolveTask={(id) =>
          id === "tsk_pres_1"
            ? {
                id: asTaskId("tsk_pres_1"),
                taskKey: "INK-9",
                title: "Live Task Inline",
                priority: "p1",
                statusName: "Doing",
                statusCategory: "started",
                completed: false,
              }
            : null
        }
        title="Sprint Demo"
      />,
      { container: harness.container },
    );
    try {
      expect(harness.container.textContent).toContain("Live Task Inline");
      expect(harness.container.textContent).toContain("INK-9");
      expect(harness.container.textContent).not.toContain("Task not found or unavailable");
    } finally {
      await resolvedHandle.unmount();
    }

    const fallbackHandle = await renderWithApp(
      <PresentationStage
        active
        markdown={markdown}
        onRequestClose={() => {}}
        title="Sprint Demo"
      />,
      { container: harness.container },
    );
    try {
      expect(fallbackHandle.container.textContent).toContain("Task not found or no access");
    } finally {
      await fallbackHandle.unmount();
    }
  });
});
