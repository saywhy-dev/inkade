import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  appendMarkdownTaskLineSafe,
  extractMarkdownTasks,
  slotForScheduledStartMin,
  updateMarkdownTaskLine,
  type MarkdownTaskPatch,
  type TaskPriority,
  type TaskRecurrenceRule,
} from "./index.ts";

const FC_OPTIONS = { seed: 42, numRuns: 100 } as const;

const SAFE_WORDS = [
  "Review",
  "Ship",
  "Audit",
  "Refactor",
  "Draft",
  "文档",
  "架构",
  "验证",
  "索引",
  "Alpha",
  "Beta",
  "Phase",
  "RFC",
  "API",
] as const;

const arbSafeWord: fc.Arbitrary<string> = fc.constantFrom(...SAFE_WORDS);

const arbIsoDate: fc.Arbitrary<string> = fc
  .tuple(
    fc.integer({ min: 2024, max: 2030 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 28 }),
  )
  .map(
    ([y, m, d]) =>
      `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
  );

const arbRecurrenceRule: fc.Arbitrary<TaskRecurrenceRule> = fc.constantFrom(
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "FREQ=WEEKLY;BYDAY=MO,WE",
  "FREQ=MONTHLY;BYDAY=-1FR",
);

const arbConcretePriority: fc.Arbitrary<Exclude<TaskPriority, "none">> = fc.constantFrom(
  "p1",
  "p2",
  "p3",
  "p4",
);

const arbInlineFakeMeta: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom("`", "``"),
    fc.constantFrom(
      "- [ ] fake !p1 📅2099-01-01",
      "!p2 ⏰09:00-10:30 ⏳2099-12-31",
      "~45m 🔁daily !p3",
      "📅2030-05-05 🔁FREQ=WEEKLY;BYDAY=FR",
    ),
  )
  .map(([ticks, payload]) => (ticks === "``" ? `\`\` ${payload} \`\`` : `\`${payload}\``));

const arbTaskBody: fc.Arbitrary<string> = fc
  .tuple(
    fc.array(arbSafeWord, { minLength: 1, maxLength: 3 }),
    fc.option(arbInlineFakeMeta, { nil: undefined }),
    fc.option(
      fc.constantFrom("**bold**", "[spec](https://example.com/spec)", "[[Core Note]]"),
      { nil: undefined },
    ),
  )
  .map(([words, inlineCode, rich]) =>
    [...words, inlineCode, rich].filter((part): part is string => Boolean(part)).join(" "),
  );

const arbProseLine: fc.Arbitrary<string> = fc.oneof(
  fc.array(arbSafeWord, { minLength: 1, maxLength: 5 }).map((w) => w.join(" ")),
  fc.array(arbSafeWord, { minLength: 1, maxLength: 3 }).map((w) => `## ${w.join(" ")}`),
  fc.array(arbSafeWord, { minLength: 1, maxLength: 4 }).map((w) => `> Note: ${w.join(" ")}`),
);

const arbFencedCodeBlock: fc.Arbitrary<readonly string[]> = fc
  .tuple(
    fc.constantFrom("```", "````", "~~~", "~~~~"),
    fc.constantFrom("markdown", "ts", "yaml", ""),
    fc.array(
      fc.constantFrom(
        "- [ ] Fake fenced task 📅2026-01-01 !p1",
        "* [x] Another fake task ⏰10:00-11:00 ⏳2026-02-02 🔁daily",
        "1. [ ] Numbered fake task ~30m !p2",
        "const x = '- [ ] not a task';",
      ),
      { minLength: 1, maxLength: 3 },
    ),
  )
  .map(([fence, lang, bodyLines]) => [`${fence}${lang}`, ...bodyLines, fence]);

const arbInitialTaskLine: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom("- [ ] ", "- [x] ", "* [ ] ", "  - [ ] ", "> - [ ] "),
    arbTaskBody,
    fc.option(arbIsoDate, { nil: undefined }),
    fc.option(arbConcretePriority, { nil: undefined }),
    fc.option(arbIsoDate, { nil: undefined }),
  )
  .map(([prefix, body, sched, prio, due]) => {
    const parts = [body];
    if (sched) parts.push(`📅${sched}`);
    if (due) parts.push(`⏳${due}`);
    if (prio) parts.push(`!${prio}`);
    return `${prefix}${parts.join(" ")}`;
  });

const arbMetadataPatch: fc.Arbitrary<MarkdownTaskPatch> = fc.record({
  completed: fc.option(fc.boolean(), { nil: undefined }),
  priority: fc.option(fc.oneof(arbConcretePriority, fc.constant(null)), { nil: undefined }),
  scheduledDate: fc.option(fc.oneof(arbIsoDate, fc.constant(null)), { nil: undefined }),
  scheduledStartMin: fc.option(
    fc.oneof(fc.integer({ min: 0, max: 1439 }), fc.constant(null)),
    { nil: undefined },
  ),
  durationMin: fc.option(
    fc.oneof(fc.integer({ min: 1, max: 1440 }), fc.constant(null)),
    { nil: undefined },
  ),
  dueDate: fc.option(fc.oneof(arbIsoDate, fc.constant(null)), { nil: undefined }),
  recurrenceRule: fc.option(fc.oneof(arbRecurrenceRule, fc.constant(null)), { nil: undefined }),
});

describe("markdown-tasks property invariants (fast-check)", () => {
  test("updateMarkdownTaskLine preserves fenced code blocks, fake tasks, and surrounding prose byte-for-byte while converging on re-extraction", () => {
    fc.assert(
      fc.property(
        fc.array(arbProseLine, { minLength: 1, maxLength: 3 }),
        arbFencedCodeBlock,
        fc.array(arbInitialTaskLine, { minLength: 1, maxLength: 4 }),
        arbFencedCodeBlock,
        fc.array(arbProseLine, { minLength: 1, maxLength: 3 }),
        fc.boolean(),
        fc.integer({ min: 0, max: 100 }),
        arbMetadataPatch,
        (headProse, fenceA, taskLines, fenceB, tailProse, useCrlf, rawIdx, patch) => {
          const eol = useCrlf ? "\r\n" : "\n";
          const allLines = [
            ...headProse,
            "",
            ...fenceA,
            "",
            ...taskLines,
            "",
            ...fenceB,
            "",
            ...tailProse,
          ];
          const markdown = allLines.join(eol);

          const beforeTasks = extractMarkdownTasks(markdown);
          expect(beforeTasks).toHaveLength(taskLines.length);

          const target = beforeTasks[rawIdx % beforeTasks.length]!;
          const res1 = updateMarkdownTaskLine(markdown, { blockKey: target.blockKey }, patch);
          expect(res1).not.toBeNull();
          if (!res1) return;

          // Every line except the updated task line MUST remain byte-for-byte identical
          const nextLines = res1.markdown.split(eol);
          expect(nextLines).toHaveLength(allLines.length);
          for (let i = 0; i < allLines.length; i += 1) {
            if (i === target.lineIndex) continue;
            expect(nextLines[i]).toBe(allLines[i]);
          }

          // Re-extraction converges identically with updatedTask and keeps all other tasks intact
          const afterTasks = extractMarkdownTasks(res1.markdown);
          expect(afterTasks).toHaveLength(beforeTasks.length);

          const reExtractedTarget = afterTasks.find((t) => t.lineIndex === target.lineIndex);
          expect(reExtractedTarget).toEqual(res1.updatedTask);

          // Body Markdown (including any inline-code pseudo-metadata) is preserved verbatim
          expect(res1.updatedTask.bodyMarkdown).toBe(target.bodyMarkdown);
          expect(res1.updatedTask.completed).toBe(patch.completed ?? target.completed);
          expect(res1.updatedTask.priority).toBe(
            patch.priority !== undefined ? patch.priority : target.priority,
          );
          expect(res1.updatedTask.scheduledDate).toBe(
            patch.scheduledDate !== undefined ? patch.scheduledDate : target.scheduledDate,
          );
          const expectedStartMin =
            patch.scheduledStartMin !== undefined
              ? patch.scheduledStartMin
              : target.scheduledStartMin;
          expect(res1.updatedTask.scheduledStartMin).toBe(expectedStartMin);
          expect(res1.updatedTask.scheduledSlot).toBe(
            expectedStartMin !== null ? slotForScheduledStartMin(expectedStartMin) : null,
          );
          expect(res1.updatedTask.durationMin).toBe(
            patch.durationMin !== undefined ? patch.durationMin : target.durationMin,
          );
          expect(res1.updatedTask.dueDate).toBe(
            patch.dueDate !== undefined ? patch.dueDate : target.dueDate,
          );
          expect(res1.updatedTask.recurrenceRule).toBe(
            patch.recurrenceRule !== undefined ? patch.recurrenceRule : target.recurrenceRule,
          );

          for (const prev of beforeTasks) {
            if (prev.lineIndex === target.lineIndex) continue;
            const matchedAfter = afterTasks.find((t) => t.lineIndex === prev.lineIndex);
            expect(matchedAfter).toEqual(prev);
          }

          // Idempotence: applying the exact same patch a second time produces byte-identical markdown
          const res2 = updateMarkdownTaskLine(
            res1.markdown,
            { lineIndex: target.lineIndex },
            patch,
          );
          expect(res2).not.toBeNull();
          expect(res2?.markdown).toBe(res1.markdown);
          expect(res2?.updatedTask).toEqual(res1.updatedTask);
        },
      ),
      FC_OPTIONS,
    );
  });

  test("inline code spans containing pseudo-metadata never leak into extracted task metadata", () => {
    fc.assert(
      fc.property(
        fc.array(arbSafeWord, { minLength: 1, maxLength: 3 }),
        arbInlineFakeMeta,
        fc.array(arbSafeWord, { minLength: 0, maxLength: 2 }),
        (prefixWords, inlineCode, suffixWords) => {
          const body = [...prefixWords, inlineCode, ...suffixWords].join(" ");
          const markdown = `- [ ] ${body}\n`;
          const tasks = extractMarkdownTasks(markdown);
          expect(tasks).toHaveLength(1);
          const task = tasks[0]!;
          expect(task.bodyMarkdown).toBe(body);
          expect(task.priority).toBeNull();
          expect(task.scheduledDate).toBeNull();
          expect(task.scheduledStartMin).toBeNull();
          expect(task.durationMin).toBeNull();
          expect(task.dueDate).toBeNull();
          expect(task.recurrenceRule).toBeNull();
        },
      ),
      FC_OPTIONS,
    );
  });

  test("appendMarkdownTaskLineSafe always produces an extractable task even after arbitrary unclosed code fences", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("", "> ", "  "),
        fc.constantFrom("```", "````", "~~~", "~~~~"),
        fc.constantFrom("ts", "markdown", ""),
        fc.boolean(),
        arbSafeWord,
        fc.option(arbIsoDate, { nil: undefined }),
        fc.option(arbConcretePriority, { nil: undefined }),
        (quotePrefix, fence, lang, leaveUnclosed, word, scheduledDate, priority) => {
          const baseLines = [
            "# Notes",
            "",
            `${quotePrefix}${fence}${lang}`,
            `${quotePrefix}- [ ] Fake inside fence !p1`,
            ...(leaveUnclosed ? [] : [`${quotePrefix}${fence}`]),
          ];
          const baseDoc = baseLines.join("\n");
          const result = appendMarkdownTaskLineSafe(baseDoc, {
            title: `${word} task`,
            scheduledDate,
            priority,
          });

          expect(result.closedUnclosedFence).toBe(leaveUnclosed);
          expect(result.createdTask).not.toBeNull();
          expect(result.createdTask?.title).toBe(`${word} task`);
          expect(result.createdTask?.scheduledDate).toBe(scheduledDate ?? null);
          expect(result.createdTask?.priority).toBe(priority ?? null);

          const extracted = extractMarkdownTasks(result.markdown);
          expect(extracted).toHaveLength(1);
          expect(extracted[0]).toEqual(result.createdTask!);
        },
      ),
      FC_OPTIONS,
    );
  });
});
