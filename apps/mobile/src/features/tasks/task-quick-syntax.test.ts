import { describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import {
  appendDismissedTokenId,
  buildMobileTaskCreateInput,
  buildTaskQuickSyntaxPreview,
} from "./task-quick-syntax.ts";

const REFERENCE_DATE = "2026-12-08";
const SAMPLE_TITLE = "评审方案 !p1 #规划 45m 明天 15:00";

function previewInput(rawTitle: string) {
  return {
    rawTitle,
    referenceDate: REFERENCE_DATE,
    contextDefaults: { scheduledDate: REFERENCE_DATE },
  };
}

describe("Mobile quick-syntax preview", () => {
  test("resolves the full structured payload from one mixed-language title", () => {
    const preview = buildTaskQuickSyntaxPreview(previewInput(SAMPLE_TITLE));

    expect(preview.title).toBe("评审方案");
    expect(preview.fields.priority).toBe("p1");
    expect(preview.fields.tags).toEqual(["规划"]);
    expect(preview.fields.durationMin).toBe(45);
    expect(preview.fields.scheduledDate).toBe("2026-12-09");
    expect(preview.fields.scheduledStartMin).toBe(15 * 60);
    expect(preview.fields.scheduledSlot).toBe("afternoon");
    expect(preview.chips.map((chip) => chip.kind)).toEqual([
      "priority",
      "tag",
      "durationMin",
      "scheduledDate",
      "scheduledStartMin",
    ]);
    expect(preview.chips.map((chip) => chip.raw)).toContain("!p1");
    expect(preview.chips.map((chip) => chip.raw)).toContain("#规划");
  });

  test("dismissing the natural-language date keeps 明天 literal and drops the parsed date", () => {
    const first = buildTaskQuickSyntaxPreview(previewInput("评审 明天 #规划"));
    const dateChip = first.chips.find((chip) => chip.kind === "scheduledDate");
    expect(dateChip).toBeDefined();
    if (!dateChip) throw new Error("expected a scheduledDate chip");
    expect(first.fields.scheduledDate).toBe("2026-12-09");

    const dismissed = appendDismissedTokenId([], dateChip.id);
    const second = buildTaskQuickSyntaxPreview({
      ...previewInput("评审 明天 #规划"),
      dismissedTokenIds: dismissed,
    });

    expect(second.title).toBe("评审 明天");
    expect(second.fields.scheduledDate).toBe(REFERENCE_DATE);
    expect(second.chips.some((chip) => chip.kind === "scheduledDate")).toBe(false);
    expect(second.chips.some((chip) => chip.kind === "tag")).toBe(true);
  });

  test("dismissing every token restores the verbatim title and context defaults", () => {
    const first = buildTaskQuickSyntaxPreview({
      rawTitle: "评审方案 !p1 #规划 45m 明天 15:00",
      referenceDate: REFERENCE_DATE,
      contextDefaults: { scheduledDate: REFERENCE_DATE, priority: "p3" },
    });
    const dismissed = first.chips.reduce<readonly string[]>(
      (ids, chip) => appendDismissedTokenId(ids, chip.id),
      [],
    );
    const second = buildTaskQuickSyntaxPreview({
      rawTitle: SAMPLE_TITLE,
      referenceDate: REFERENCE_DATE,
      contextDefaults: { scheduledDate: REFERENCE_DATE, priority: "p3" },
      dismissedTokenIds: dismissed,
    });

    expect(second.chips).toHaveLength(0);
    expect(second.title).toBe(SAMPLE_TITLE);
    expect(second.fields.priority).toBe("p3");
    expect(second.fields.durationMin).toBeNull();
    expect(second.fields.scheduledStartMin).toBeNull();
    expect(second.fields.tags).toEqual([]);
    expect(second.fields.scheduledDate).toBe(REFERENCE_DATE);
  });

  test("explicit composer picks override text syntax while the title still loses the phrase", () => {
    const preview = buildTaskQuickSyntaxPreview({
      rawTitle: SAMPLE_TITLE,
      referenceDate: REFERENCE_DATE,
      contextDefaults: { scheduledDate: REFERENCE_DATE },
      explicitOverrides: { priority: "p2", scheduledDate: null },
    });

    expect(preview.title).toBe("评审方案");
    expect(preview.fields.priority).toBe("p2");
    expect(preview.fields.scheduledDate).toBeNull();
    // Untouched fields still come from the text tokens, not from context defaults.
    expect(preview.fields.scheduledStartMin).toBe(15 * 60);
    expect(preview.fields.durationMin).toBe(45);
    expect(preview.fields.tags).toEqual(["规划"]);
  });

  test("tags union inherited context, parsed syntax, and explicit picks without duplicates", () => {
    const preview = buildTaskQuickSyntaxPreview({
      rawTitle: "评审 #规划",
      referenceDate: REFERENCE_DATE,
      contextDefaults: { tags: ["Inbox"] },
      explicitOverrides: { tags: ["规划", "P0"] },
    });

    expect(preview.fields.tags).toEqual(["inbox", "规划", "p0"]);
  });
});

describe("Mobile task create payload", () => {
  test("forwards structured fields and disables the server-side second parse", () => {
    const tags = ["规划", "评审"];
    const input = buildMobileTaskCreateInput({
      title: "评审方案",
      descriptionMarkdown: "notes",
      spaceId: asSpaceId("spc_1"),
      projectId: null,
      priority: "p1",
      scheduledDate: "2026-12-09",
      scheduledSlot: "afternoon",
      scheduledStartMin: 900,
      durationMin: 45,
      dueDate: "2026-12-10",
      dueTimeMin: 1080,
      recurrenceRule: "weekly",
      tags,
    });
    tags.push("mutated");

    expect(input).toEqual({
      spaceId: asSpaceId("spc_1"),
      projectId: null,
      title: "评审方案",
      descriptionMarkdown: "notes",
      priority: "p1",
      scheduledDate: "2026-12-09",
      scheduledSlot: "afternoon",
      scheduledStartMin: 900,
      durationMin: 45,
      dueDate: "2026-12-10",
      dueTimeMin: 1080,
      recurrenceRule: "weekly",
      tags: ["规划", "评审"],
      parseQuickSyntax: false,
    });
  });

  test("appends dismissed token ids idempotently", () => {
    const once = appendDismissedTokenId([], "tag:1:4");
    expect(appendDismissedTokenId(once, "tag:1:4")).toBe(once);
    expect(appendDismissedTokenId(once, "priority:5:8")).toEqual(["tag:1:4", "priority:5:8"]);
  });
});
