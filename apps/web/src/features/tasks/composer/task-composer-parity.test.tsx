import { describe, expect, test } from "bun:test";
import { asProjectId, asSpaceId } from "@inkade/core";
import { resolveUserTimeZone } from "../agenda/agenda-timezone.ts";
import { buildQuickCaptureTaskPayload } from "../../../components/quick-capture/quick-capture-task-intent.ts";
import { buildCommandTodoCreateInput } from "../../../components/command-palette/command-todo-intent.ts";
import { resolveDailyQuickTaskInput } from "../../daily/daily-task-intent.ts";
import { resolveProjectQuickTaskInput } from "../../projects/project-task-intent.ts";
import { buildQuickAddCreateInput } from "../tasks-mutation-helpers.ts";

const TODAY = "2026-12-12";
const RAW = "评审产品方案 !p1 #规划 45m";
const SPACE_ID = asSpaceId("spc_daily");
const PROJECT_ID = asProjectId("prj_kernel");

interface SignatureSource {
  readonly title: string;
  readonly priority?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly durationMin?: number | null | undefined;
  readonly parseQuickSyntax?: boolean | undefined;
}

function signature(input: SignatureSource) {
  return {
    title: input.title,
    priority: input.priority,
    tags: input.tags,
    durationMin: input.durationMin,
    parseQuickSyntax: input.parseQuickSyntax,
  };
}

/**
 * Cross-surface parity: every Web creation entry point resolves the same quick-syntax text through
 * one pipeline, so the persisted title/priority/tags/duration never drift between surfaces.
 */
describe("task creation parity across Web surfaces", () => {
  test('"评审产品方案 !p1 #规划 45m" resolves identically everywhere', () => {
    const tasksList = buildQuickAddCreateInput({
      rawText: RAW,
      todayStr: TODAY,
      tomorrowStr: "2026-12-13",
      quickAddPreset: "today",
      spaceFilter: SPACE_ID,
      spaces: [{ id: SPACE_ID }] as never,
    });
    const boardColumn = buildQuickAddCreateInput({
      rawText: RAW,
      todayStr: TODAY,
      tomorrowStr: "2026-12-13",
      quickAddPreset: "today",
      contextDefaults: { scheduledDate: "2026-12-16" },
      spaceFilter: SPACE_ID,
      spaces: [{ id: SPACE_ID }] as never,
    });
    const daily = resolveDailyQuickTaskInput({ rawText: RAW, activeDate: TODAY, spaceId: SPACE_ID });
    const project = resolveProjectQuickTaskInput({
      rawText: RAW,
      referenceDate: TODAY,
      spaceId: SPACE_ID,
      projectId: PROJECT_ID,
    });
    const quickCapture = buildQuickCaptureTaskPayload({
      values: {
        title: RAW,
        priority: "none",
        scheduledDate: "",
        scheduledSlot: "",
        tagsText: "",
      },
      referenceDate: TODAY,
      spaceId: SPACE_ID,
      descriptionMarkdown: "",
      bodyMarkdown: "",
      tagsText: "",
    }).input;
    const commandPalette = buildCommandTodoCreateInput({
      rawText: RAW,
      todayDate: TODAY,
      spaceId: SPACE_ID,
    });

    const expected = {
      title: "评审产品方案",
      priority: "p1",
      tags: ["规划"],
      durationMin: 45,
      parseQuickSyntax: false,
    };
    expect(signature(tasksList)).toEqual(expected);
    expect(signature(boardColumn)).toEqual(expected);
    expect(signature(daily)).toEqual(expected);
    expect(signature(project)).toEqual(expected);
    expect(signature(quickCapture)).toEqual(expected);
    expect(signature(commandPalette)).toEqual(expected);

    // Surface context only decides the day; it never rewrites parsed fields.
    expect(tasksList.scheduledDate).toBe(TODAY);
    expect(daily.scheduledDate).toBe(TODAY);
    expect(commandPalette.scheduledDate).toBe(TODAY);
    expect(boardColumn.scheduledDate).toBe("2026-12-16");
    expect(project.scheduledDate).toBeNull();
    expect(quickCapture.scheduledDate).toBeNull();
    // F-P1-05: creation entries stamp user timezone
    const expectedTz = resolveUserTimeZone();
    expect(quickCapture.timezone).toBe(expectedTz);
    expect(commandPalette.timezone).toBe(expectedTz);
  });

  test("F-P2-07: empty Quick Capture task title stays empty instead of defaulting to fallback", () => {
    const payload = buildQuickCaptureTaskPayload({
      values: {
        title: "   ",
        priority: "none",
        scheduledDate: "",
        scheduledSlot: "",
        tagsText: "",
      },
      referenceDate: TODAY,
      spaceId: SPACE_ID,
      descriptionMarkdown: "",
      bodyMarkdown: "",
      tagsText: "",
    });
    expect(payload.title).toBe("");
    expect(payload.input.title).toBe("");
  });

  test("dismissing a chip keeps the phrase literal on every payload builder", () => {
    const raw = "阅读 1984 明天开会讨论 #规划";
    const quickCapture = buildQuickCaptureTaskPayload({
      values: { title: raw, priority: "none", scheduledDate: "", scheduledSlot: "", tagsText: "" },
      referenceDate: TODAY,
      spaceId: SPACE_ID,
      dismissedTokenIds: ["scheduledDate:8:10"],
      descriptionMarkdown: "",
      bodyMarkdown: "",
      tagsText: "",
    });
    expect(quickCapture.title).toContain("明天");

    const tasksList = buildQuickAddCreateInput({
      rawText: raw,
      todayStr: TODAY,
      tomorrowStr: "2026-12-13",
      quickAddPreset: "today",
      dismissedTokenIds: ["scheduledDate:8:10"],
      spaceFilter: SPACE_ID,
      spaces: [{ id: SPACE_ID }] as never,
    });
    expect(tasksList.title).toContain("明天");
    expect(tasksList.title).toBe(quickCapture.title);
    expect(tasksList.tags).toEqual(["规划"]);
  });

  test("explicit Quick Capture chips beat text syntax", () => {
    const payload = buildQuickCaptureTaskPayload({
      values: {
        title: "Ship release !p2 30m",
        priority: "p1",
        scheduledDate: "2026-12-20",
        scheduledSlot: "evening",
        tagsText: "release",
      },
      referenceDate: TODAY,
      spaceId: SPACE_ID,
      descriptionMarkdown: "",
      bodyMarkdown: "",
      tagsText: "release",
    });
    expect(payload.title).toBe("Ship release");
    expect(payload.input.priority).toBe("p1");
    expect(payload.input.scheduledDate).toBe("2026-12-20");
    expect(payload.input.scheduledSlot).toBe("evening");
    expect(payload.input.durationMin).toBe(30);
    expect(payload.input.tags).toEqual(["release"]);
  });
});
