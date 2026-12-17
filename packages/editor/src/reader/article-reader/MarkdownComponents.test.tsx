import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installEditorDomEnv } from "../../test-utils/dom-env.ts";
import { MemoizedMarkdownProse } from "./MarkdownComponents.tsx";
import { toggleMarkdownChecklistAtIndex } from "./reader-utils.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("MarkdownComponents safe URI decoding", () => {
  it("renders malformed percent escapes in wikilink: and ade-thread: hrefs without throwing URIError", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <MemoizedMarkdownProse
          bindings={[]}
          docsByKey={new Map()}
          renderedMarkdown={"See [broken](wikilink:%) and [thread](ade-thread:%E0%A4%A)"}
          spaceById={new Map()}
          theme="light"
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain("broken");
    expect(html).toContain("thread");
  });

  it("renders balanced <details>/<summary> toggles and <!-- inkade:columns --> containers safely without enabling raw XSS", () => {
    const md = [
      '<details open onclick="alert(1)">',
      '<summary><img src=x onerror=alert(2)>Architecture Notes</summary>',
      "",
      "Inside toggle with ==key point==.",
      "",
      "</details>",
      "",
      '<details data-open="false">',
      "<summary>Collapsed By Default</summary>",
      "Compact inner line.",
      "</details>",
      "",
      "<!-- inkade:columns -->",
      "",
      "Left column content.",
      "",
      "<!-- inkade:col -->",
      "",
      "Right column <script>alert(3)</script> content.",
      "",
      "<!-- /inkade:columns -->",
    ].join("\n");

    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <MemoizedMarkdownProse
          bindings={[]}
          docsByKey={new Map()}
          renderedMarkdown={md}
          spaceById={new Map()}
          theme="light"
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain('data-type="inkade-toggle"');
    expect(html).toContain("inkade-toggle");
    expect(html).toContain("<summary");
    expect(html).toContain("Architecture Notes");
    expect(html).toContain("Collapsed By Default");
    expect(html).toContain("Compact inner line.");
    expect(html).toContain('data-type="inkade-columns"');
    expect(html).toContain('data-type="inkade-column"');
    expect(html).toContain("sm:grid-cols-2");
    expect(html).toContain("Left column content.");
    expect(html).toContain("Right column");

    expect(html).not.toContain("onclick=");
    expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('node="[object Object]"');
  });

  it("renders ```inkade-task``` blocks with live resolved state and graceful missing-task fallback", () => {
    const md = [
      "```inkade-task",
      "id: tsk_live_1",
      "title: Verify Reader task embed",
      "display: card",
      "```",
      "",
      "```inkade-task",
      "id: tsk_missing_99",
      "title: Missing or unauthorized task",
      "display: compact",
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <MemoizedMarkdownProse
          bindings={[]}
          docsByKey={new Map()}
          readOnly
          renderedMarkdown={md}
          resolveTask={(taskId) =>
            taskId === "tsk_live_1"
              ? {
                  id: "tsk_live_1",
                  taskKey: "INK-42",
                  title: "Verify Reader task embed live",
                  priority: "p1",
                  statusName: "In Progress",
                  statusCategory: "started",
                }
              : null
          }
          spaceById={new Map()}
          theme="light"
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain('data-testid="inkade-task-block"');
    expect(html).toContain("INK-42");
    expect(html).toContain("Verify Reader task embed live");
    expect(html).toContain("In Progress");
    expect(html).toContain('data-testid="inkade-task-fallback"');
    expect(html).toContain("Missing or unauthorized task");
    expect(html).toContain("Task not found or no access");
  });

  it("aligns GFM task checkboxes in gutter, respects readOnly policy, and toggles real checklist items while ignoring fences", async () => {
    const md = [
      "```md",
      "- [ ] fake fenced item",
      "```",
      "",
      "- [ ] Open item",
      "- [x] Completed item",
    ].join("\n");

    const toggled = toggleMarkdownChecklistAtIndex(md, 0, true);
    expect(toggled).toContain("- [ ] fake fenced item");
    expect(toggled).toContain("- [x] Open item");

    const readOnlyHtml = renderToStaticMarkup(
      <InkadeI18nProvider>
        <MemoizedMarkdownProse
          bindings={[]}
          docsByKey={new Map()}
          readOnly
          renderedMarkdown={md}
          spaceById={new Map()}
          theme="light"
        />
      </InkadeI18nProvider>,
    );
    expect(readOnlyHtml).toContain("-ml-[1.5rem]");
    expect(readOnlyHtml).toContain('data-checked="true"');
    expect(readOnlyHtml).toContain("line-through");

    const domEnv = installEditorDomEnv({ locale: "en-US" });
    const root = createRoot(domEnv.container);
    const events: Array<{ index: number; next: boolean }> = [];
    try {
      await act(async () => {
        root.render(
          <InkadeI18nProvider>
            <MemoizedMarkdownProse
              bindings={[]}
              docsByKey={new Map()}
              onToggleChecklistItem={(index, next) => {
                events.push({ index, next });
              }}
              readOnly={false}
              renderedMarkdown={md}
              spaceById={new Map()}
              theme="light"
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });

      const checkboxes = domEnv.container.querySelectorAll<HTMLElement>('[role="checkbox"]');
      expect(checkboxes).toHaveLength(2);
      expect(checkboxes[0]!.getAttribute("aria-disabled")).not.toBe("true");
      await act(async () => {
        checkboxes[0]!.click();
        await Promise.resolve();
      });
      expect(events).toEqual([{ index: 0, next: true }]);
    } finally {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
      domEnv.cleanup();
    }
  });
});
