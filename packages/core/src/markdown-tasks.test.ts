import { describe, expect, test } from "bun:test";
import {
  appendMarkdownTaskLineSafe,
  extractMarkdownTasks,
  removeMarkdownTaskLine,
  updateMarkdownTaskLine,
} from "./markdown-tasks.ts";

describe("markdown GFM task AST extractor and surgical updater", () => {
  test("ignores fenced code blocks, indented code blocks, and inline code metadata", () => {
    const markdown = [
      "# Project Notes",
      "",
      "```markdown",
      "- [ ] Fake task inside fenced block 📅2026-12-01 !p1",
      "```",
      "",
      "    - [ ] Indented code sample",
      "",
      "- [ ] Inspect `!p1 📅2026-12-01` token parsing 📅2026-11-26 ⏰14:00-15:30 ⏳2026-11-28 !p2",
      "- [x] Buy milk",
    ].join("\n");

    const tasks = extractMarkdownTasks(markdown);
    expect(tasks).toHaveLength(2);

    expect(tasks[0]).toMatchObject({
      lineIndex: 8,
      completed: false,
      title: "Inspect !p1 📅2026-12-01 token parsing",
      priority: "p2",
      scheduledDate: "2026-11-26",
      scheduledStartMin: 14 * 60,
      durationMin: 90,
      dueDate: "2026-11-28",
    });

    expect(tasks[1]).toMatchObject({
      lineIndex: 9,
      completed: true,
      title: "Buy milk",
      priority: null,
      scheduledDate: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
    });
  });

  test("preserves clean Markdown without redundant metadata and keeps non-task lines byte-identical", () => {
    const markdown = [
      "# Reading Log",
      "",
      "Paragraph with   exact spacing.",
      "- [ ] Clean plain task",
      "- [ ] Nested child check",
      "  - [ ] Sub-item [link](https://example.com) 📅2026-11-27",
      "",
      "Footer note.",
    ].join("\n");

    const firstPass = updateMarkdownTaskLine(markdown, { lineIndex: 3 }, { completed: true });
    expect(firstPass).not.toBeNull();
    expect(firstPass!.markdown.split("\n")[3]).toBe("- [x] Clean plain task");
    expect(firstPass!.markdown.split("\n")[2]).toBe("Paragraph with   exact spacing.");
    expect(firstPass!.markdown.split("\n")[7]).toBe("Footer note.");

    const secondPass = updateMarkdownTaskLine(
      firstPass!.markdown,
      { lineIndex: 5 },
      { scheduledStartMin: 9 * 60, durationMin: 45, dueDate: "2026-11-30" },
    );
    expect(secondPass).not.toBeNull();
    expect(secondPass!.markdown.split("\n")[5]).toBe(
      "  - [ ] Sub-item [link](https://example.com) 📅2026-11-27 ⏰09:00-09:45 ⏳2026-11-30",
    );
  });

  test("appends clean GFM tasks and preserves CRLF line endings", () => {
    const crlf = "# Spec\r\n\r\n- [ ] Existing\r\n";
    const appended = appendMarkdownTaskLineSafe(crlf, {
      title: "Ship Phase 41",
      scheduledDate: "2026-11-26",
      scheduledStartMin: 600,
      durationMin: 60,
      priority: "p1",
    });
    expect(appended.closedUnclosedFence).toBe(false);
    expect(appended.markdown).toBe(
      "# Spec\r\n\r\n- [ ] Existing\r\n- [ ] Ship Phase 41 📅2026-11-26 ⏰10:00-11:00 !p1\r\n",
    );
    expect(appended.createdTask?.title).toBe("Ship Phase 41");
  });

  test("extracts and updates blockquote tasks without duplicating metadata-only tokens", () => {
    const markdown = [
      "> - [ ] Review RFC 📅2026-12-01 !p1",
      "> > * [x] Deep quoted",
      "- [ ] 📅2026-01-01 ⏰09:00-10:00",
    ].join("\n");

    const tasks = extractMarkdownTasks(markdown);
    expect(tasks).toHaveLength(3);
    expect(tasks[0]).toMatchObject({
      lineIndex: 0,
      completed: false,
      title: "Review RFC",
      scheduledDate: "2026-12-01",
      priority: "p1",
    });
    expect(tasks[1]).toMatchObject({
      lineIndex: 1,
      completed: true,
      title: "Deep quoted",
    });
    expect(tasks[2]).toMatchObject({
      lineIndex: 2,
      completed: false,
      title: "",
      bodyMarkdown: "",
      scheduledDate: "2026-01-01",
      scheduledStartMin: 9 * 60,
      durationMin: 60,
    });

    const toggledQuote = updateMarkdownTaskLine(markdown, { lineIndex: 0 }, { completed: true });
    expect(toggledQuote?.markdown.split("\n")[0]).toBe("> - [x] Review RFC 📅2026-12-01 !p1");

    const toggledMetaOnly = updateMarkdownTaskLine(
      toggledQuote!.markdown,
      { lineIndex: 2 },
      { completed: true },
    );
    expect(toggledMetaOnly?.markdown.split("\n")[2]).toBe("- [x] 📅2026-01-01 ⏰09:00-10:00");
  });

  test("appendMarkdownTaskLineSafe auto-closes trailing unclosed fences and removeMarkdownTaskLine deletes cleanly", () => {
    const unclosed = "# Draft\n\n- [ ] Earlier task\n\n```ts\nconst hanging = true;";
    const safeRes = appendMarkdownTaskLineSafe(unclosed, {
      title: "Recover after fence",
      scheduledDate: "2026-12-05",
    });
    expect(safeRes.closedUnclosedFence).toBe(true);
    expect(safeRes.createdTask).not.toBeNull();
    expect(safeRes.createdTask?.title).toBe("Recover after fence");
    expect(safeRes.markdown).toContain("```\n\n- [ ] Recover after fence 📅2026-12-05\n");

    const removed = removeMarkdownTaskLine(safeRes.markdown, {
      blockKey: safeRes.createdTask!.blockKey,
    });
    expect(removed).not.toBeNull();
    expect(removed!.removedTask.title).toBe("Recover after fence");
    expect(removed!.markdown).not.toContain("Recover after fence");
  });

  test("preserves inline Markdown when plain title is echoed back alongside metadata changes", () => {
    const markdown =
      "- [ ] **Bold task** `code` [[Wiki]] [link](https://example.com) !p1\n";
    const [extracted] = extractMarkdownTasks(markdown);
    expect(extracted).toBeDefined();
    expect(extracted!.title).toBe("Bold task code [[Wiki]] link");
    expect(extracted!.bodyMarkdown).toBe(
      "**Bold task** `code` [[Wiki]] [link](https://example.com)",
    );

    // Echoing stripped plaintext title (e.g., MCP upsert_task) must not clobber inline Markdown
    const echoed = updateMarkdownTaskLine(
      markdown,
      { blockKey: extracted!.blockKey },
      { title: extracted!.title, dueDate: "2026-12-29" },
    );
    expect(echoed?.markdown.trim()).toBe(
      "- [ ] **Bold task** `code` [[Wiki]] [link](https://example.com) ⏳2026-12-29 !p1",
    );

    // Explicit contentMarkdown update from rich composer preserves edited Markdown verbatim
    const edited = updateMarkdownTaskLine(
      echoed!.markdown,
      { blockKey: extracted!.blockKey },
      { contentMarkdown: "**Bold task**! `code` [[Wiki]] [link](https://example.com)" },
    );
    expect(edited?.markdown.trim()).toBe(
      "- [ ] **Bold task**! `code` [[Wiki]] [link](https://example.com) ⏳2026-12-29 !p1",
    );
  });
});
