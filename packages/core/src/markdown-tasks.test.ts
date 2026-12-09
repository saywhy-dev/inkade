import { describe, expect, test } from "bun:test";
import {
  appendMarkdownTaskLineSafe,
  extractMarkdownTasks,
  findMatchingMarkdownTask,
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

  test("parses ~1.5h/~30m durations, RRULE recurrence, 24:00 end time, null field clearing, and multi-backtick inline code masks", () => {
    const markdown = [
      "- [ ] Review `` `code with !p1 📅2026-01-01 ~2h 🔁daily` `` docs ~1.5h 🔁FREQ=WEEKLY;BYDAY=MO,WE !p2",
      "- [ ] Late night deploy 📅2026-12-06 ⏰23:00-24:00",
      "- [ ] Quick triage ~30m 🔁daily",
    ].join("\n");

    const tasks = extractMarkdownTasks(markdown);
    expect(tasks).toHaveLength(3);

    expect(tasks[0]).toMatchObject({
      priority: "p2",
      scheduledDate: null,
      durationMin: 90,
      recurrenceRule: "FREQ=WEEKLY;BYDAY=MO,WE",
    });
    expect(tasks[0]!.bodyMarkdown).toContain("`` `code with !p1 📅2026-01-01 ~2h 🔁daily` ``");

    expect(tasks[1]).toMatchObject({
      scheduledDate: "2026-12-06",
      scheduledStartMin: 23 * 60,
      durationMin: 60,
    });

    expect(tasks[2]).toMatchObject({
      durationMin: 30,
      recurrenceRule: "daily",
    });

    // Updating late-night 23:00-24:00 task must preserve 24:00 end time and full 60m duration on round-trip
    const midnightToggled = updateMarkdownTaskLine(markdown, { lineIndex: 1 }, { completed: true });
    expect(midnightToggled?.markdown.split("\n")[1]).toBe(
      "- [x] Late night deploy 📅2026-12-06 ⏰23:00-24:00",
    );
    expect(midnightToggled?.updatedTask.durationMin).toBe(60);

    // Passing null clears scheduledDate, scheduledStartMin, durationMin, priority, and recurrenceRule
    const cleared = updateMarkdownTaskLine(
      midnightToggled!.markdown,
      { lineIndex: 0 },
      { priority: null, durationMin: null, recurrenceRule: null },
    );
    expect(cleared?.updatedTask).toMatchObject({
      priority: null,
      durationMin: null,
      recurrenceRule: null,
    });
    expect(cleared?.markdown.split("\n")[0]).toBe(
      "- [ ] Review `` `code with !p1 📅2026-01-01 ~2h 🔁daily` `` docs",
    );
  });

  test("rejects invalid time ranges, out-of-bounds durations, invalid due dates, and invalid recurrence rules while preserving literal tokens", () => {
    const markdown = [
      "- [ ] Reversed range ⏰15:00-14:00",
      "- [ ] Overflow range ⏰23:00-24:30",
      "- [ ] Minimum duration ~1m",
      "- [ ] Overlong duration ~25h",
      "- [ ] Sub-minute duration ~0.001h",
      "- [ ] Invalid due date ⏳2026-02-30",
      "- [ ] Invalid recurrence 🔁not-a-valid-rule",
    ].join("\n");

    const tasks = extractMarkdownTasks(markdown);
    expect(tasks).toHaveLength(7);

    expect(tasks[0]).toMatchObject({ scheduledStartMin: 15 * 60, durationMin: null });
    expect(tasks[1]).toMatchObject({ scheduledStartMin: 23 * 60, durationMin: null });
    expect(tasks[2]).toMatchObject({ durationMin: 1, bodyMarkdown: "Minimum duration" });
    expect(tasks[3]).toMatchObject({ durationMin: null });
    expect(tasks[3]!.bodyMarkdown).toContain("~25h");
    expect(tasks[4]).toMatchObject({ durationMin: null });
    expect(tasks[4]!.bodyMarkdown).toContain("~0.001h");
    expect(tasks[5]).toMatchObject({ dueDate: null });
    expect(tasks[5]!.bodyMarkdown).toContain("⏳2026-02-30");
    expect(tasks[6]).toMatchObject({ recurrenceRule: null });
    expect(tasks[6]!.bodyMarkdown).toContain("🔁not-a-valid-rule");
  });

  test("handles GFM non-task bullets, continuation-line titles, title renames, and zero-duration formatting", () => {
    const markdown = [
      "- [x]NoSpaceAfterBracketIsNotATask",
      "- [ ]",
      "  Continuation paragraph title",
      "- [ ] Original title !p2",
    ].join("\n");

    const tasks = extractMarkdownTasks(markdown);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toMatchObject({
      lineIndex: 1,
      title: "Continuation paragraph title",
      bodyMarkdown: "",
    });
    expect(tasks[1]).toMatchObject({ lineIndex: 3, title: "Original title", priority: "p2" });

    // Explicit title rename updates bodyMarkdown when new title differs from current title
    const renamed = updateMarkdownTaskLine(markdown, { lineIndex: 3 }, { title: "Renamed title" });
    expect(renamed?.markdown.split("\n")[3]).toBe("- [ ] Renamed title !p2");
    expect(renamed?.updatedTask.title).toBe("Renamed title");

    // Zero duration with scheduledStartMin must emit single start time rather than a zero-width range
    const zeroDur = appendMarkdownTaskLineSafe("# Log", {
      title: "Zero duration ping",
      scheduledStartMin: 9 * 60,
      durationMin: 0,
    });
    expect(zeroDur.markdown).toBe("# Log\n- [ ] Zero duration ping ⏰09:00\n");

    // Blank title with metadata must not introduce a double space after the checkbox
    const metaOnly = appendMarkdownTaskLineSafe("# Log", {
      title: "   ",
      scheduledDate: "2026-12-06",
    });
    expect(metaOnly.markdown).toBe("# Log\n- [ ] 📅2026-12-06\n");
  });

  test("distinguishes inline backtick code, tilde fences with backticks, and nested shorter fences when closing unclosed blocks", () => {
    // Backtick fence line whose info string contains another backtick is inline code, not an open fence
    const inlineBackticks = "```inline`code```\n";
    const afterInline = appendMarkdownTaskLineSafe(inlineBackticks, { title: "After inline" });
    expect(afterInline.closedUnclosedFence).toBe(false);
    expect(afterInline.createdTask?.title).toBe("After inline");

    // Tilde fence info string MAY contain backticks in CommonMark and remains open until closed by tildes
    const unclosedTilde = "~~~info`tick\nconst a = 1;";
    const afterTilde = appendMarkdownTaskLineSafe(unclosedTilde, { title: "After tilde" });
    expect(afterTilde.closedUnclosedFence).toBe(true);
    expect(afterTilde.markdown).toContain("~~~\n\n- [ ] After tilde\n");
    expect(afterTilde.createdTask?.title).toBe("After tilde");

    // Shorter inner backticks or mismatched tildes must not prematurely close a 4-backtick outer fence
    const nestedShorter = "````markdown\n```\n~~~\nstill inside outer fence";
    const afterNested = appendMarkdownTaskLineSafe(nestedShorter, { title: "After 4-tick" });
    expect(afterNested.closedUnclosedFence).toBe(true);
    expect(afterNested.markdown).toContain("````\n\n- [ ] After 4-tick\n");
    expect(afterNested.createdTask?.title).toBe("After 4-tick");
  });

  test("removeMarkdownTaskLine supports lineIndex and case-insensitive title selectors and returns null on misses", () => {
    const markdown = [
      "- [ ] First task",
      "- [ ] Second task",
      "- [ ] Third task",
    ].join("\n");

    const byLineIndex = removeMarkdownTaskLine(markdown, { lineIndex: 1 });
    expect(byLineIndex).not.toBeNull();
    expect(byLineIndex!.removedTask.title).toBe("Second task");
    expect(byLineIndex!.markdown).toBe("- [ ] First task\n- [ ] Third task");

    const byTitle = removeMarkdownTaskLine(byLineIndex!.markdown, {
      lineIndex: null,
      title: "  THIRD TASK  ",
    });
    expect(byTitle).not.toBeNull();
    expect(byTitle!.removedTask.title).toBe("Third task");
    expect(byTitle!.markdown).toBe("- [ ] First task");

    expect(removeMarkdownTaskLine(byTitle!.markdown, { title: "Nonexistent" })).toBeNull();
  });

  test("rejects invalid calendar dates and non-positive durations, handles empty-title metadata tasks, and formats non-negative durations cleanly", () => {
    const extracted = extractMarkdownTasks([
      "- [ ] Bad calendar date 📅2026-02-30",
      "- [ ] Zero duration ~0m",
      "- [ ] ⏰09:00",
      "- [ ] ~30m",
    ].join("\n"));

    expect(extracted[0]?.scheduledDate).toBeNull();
    expect(extracted[0]?.title).toContain("📅2026-02-30");
    expect(extracted[1]?.durationMin).toBeNull();
    expect(extracted[1]?.title).toContain("~0m");
    expect(extracted[2]?.scheduledStartMin).toBe(9 * 60);
    expect(extracted[2]?.title).toBe("");
    expect(extracted[3]?.durationMin).toBe(30);
    expect(extracted[3]?.title).toBe("");

    const zeroDurNoStart = appendMarkdownTaskLineSafe("# Log", {
      title: "Untimed",
      durationMin: 0,
    });
    expect(zeroDurNoStart.markdown).toBe("# Log\n- [ ] Untimed\n");

    const positiveDurNoStart = appendMarkdownTaskLineSafe("# Log", {
      title: "Timed block",
      durationMin: 45,
    });
    expect(positiveDurNoStart.markdown).toBe("# Log\n- [ ] Timed block ~45m\n");

    const foundByZeroIndex = findMatchingMarkdownTask(extracted, { lineIndex: 0 });
    expect(foundByZeroIndex?.lineIndex).toBe(0);
    const missedNullIndex = findMatchingMarkdownTask(extracted, { lineIndex: null, title: "Nonexistent" });
    expect(missedNullIndex).toBeUndefined();
  });

  test("stale lineIndex never toggles the wrong task when the title no longer matches", () => {
    const staleReplica = "# List\n\n- [ ] Task B\n- [ ] Task C\n";
    const staleTask = extractMarkdownTasks(staleReplica)[0]!;
    const selector = {
      blockKey: staleTask.blockKey,
      title: staleTask.title,
      lineIndex: staleTask.lineIndex,
    };

    // Another device renamed Task B; the current document holds an unrelated task on that line.
    const currentDocument = "# List\n\n- [ ] Buy gift for Anna\n- [ ] Task C\n";
    const patched = updateMarkdownTaskLine(currentDocument, selector, { completed: true });
    expect(patched).toBeNull();
    expect(updateMarkdownTaskLine(currentDocument, selector, { completed: true })).toBeNull();

    // When the title still exists elsewhere, the title (not the stale line) wins.
    const reorderedDocument = "# List\n\n- [ ] Buy gift for Anna\n- [ ] Task B\n";
    const reordered = updateMarkdownTaskLine(reorderedDocument, selector, { completed: true });
    expect(reordered?.markdown).toBe("# List\n\n- [ ] Buy gift for Anna\n- [x] Task B\n");
    expect(reordered?.updatedTask.title).toBe("Task B");

    expect(
      removeMarkdownTaskLine(currentDocument, { lineIndex: 2, title: "Task B" }),
    ).toBeNull();
  });

  test("toggling or removing one task preserves every other line's original line ending", () => {
    const mixed = "First paragraph with LF.\n- [ ] Task one 📅2026-02-01\r\nSecond paragraph with CRLF.\n- [ ] Task two\nTail line.\n";
    const taskOne = extractMarkdownTasks(mixed)[0]!;
    const toggled = updateMarkdownTaskLine(mixed, { blockKey: taskOne.blockKey }, { completed: true });
    expect(toggled?.markdown).toBe(
      "First paragraph with LF.\n- [x] Task one 📅2026-02-01\r\nSecond paragraph with CRLF.\n- [ ] Task two\nTail line.\n",
    );
    expect(Buffer.byteLength(toggled!.markdown)).toBe(Buffer.byteLength(mixed));

    const removed = removeMarkdownTaskLine(mixed, { blockKey: taskOne.blockKey });
    expect(removed?.markdown).toBe(
      "First paragraph with LF.\nSecond paragraph with CRLF.\n- [ ] Task two\nTail line.\n",
    );

    // Documents with lone-CR terminators keep them too.
    const crOnly = "Intro\r- [ ] Lone CR task\rTail\r";
    const crTask = extractMarkdownTasks(crOnly)[0]!;
    expect(updateMarkdownTaskLine(crOnly, { blockKey: crTask.blockKey }, { completed: true })?.markdown).toBe(
      "Intro\r- [x] Lone CR task\rTail\r",
    );
  });
});
