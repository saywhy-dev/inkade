import { afterEach, describe, expect, test } from "bun:test";
import {
  formatLocalIsoDate,
  type TaskRecord,
} from "@inkade/core";
import {
  parseQuickTaskSyntax,
  resolveTaskCreateIntent,
} from "@inkade/core/schedule-runtime";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  callMcpToolJson,
  cleanupAllTestServers,
  connectMcpClient,
  startTestServer,
} from "./test/harness.ts";

afterEach(cleanupAllTestServers);

const QUICK_SYNTAX_TITLE = "评审产品方案 !p1 #规划 45m 明天 15:00";

function pickCreateFields(task: TaskRecord): Record<string, unknown> {
  return {
    title: task.title,
    priority: task.priority,
    scheduledDate: task.scheduledDate ?? null,
    scheduledSlot: task.scheduledSlot ?? null,
    scheduledStartMin: task.scheduledStartMin ?? null,
    durationMin: task.durationMin ?? null,
    dueDate: task.dueDate ?? null,
    dueTimeMin: task.dueTimeMin ?? null,
    recurrenceRule: task.recurrenceRule ?? null,
    tags: task.tags,
  };
}

describe("Server quick-syntax create parity with @inkade/core resolveTaskCreateIntent", () => {
  test("REST create applies the full intent (title cleanup, priority, tags, duration, time, date)", async () => {
    const { baseUrl } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });
    const referenceDate = "2026-11-25";
    const expected = resolveTaskCreateIntent({ rawText: QUICK_SYNTAX_TITLE, referenceDate });

    expect(expected.title).toBe("评审产品方案");
    expect(expected.fields).toMatchObject({
      priority: "p1",
      tags: ["规划"],
      durationMin: 45,
      scheduledStartMin: 900,
      scheduledSlot: "afternoon",
      scheduledDate: "2026-11-26",
    });

    const created = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: QUICK_SYNTAX_TITLE,
      referenceDate,
      parseQuickSyntax: true,
    });

    expect(pickCreateFields(created)).toEqual({
      title: expected.title,
      priority: expected.fields.priority,
      scheduledDate: expected.fields.scheduledDate,
      scheduledSlot: expected.fields.scheduledSlot,
      scheduledStartMin: expected.fields.scheduledStartMin,
      durationMin: expected.fields.durationMin,
      dueDate: expected.fields.dueDate,
      dueTimeMin: expected.fields.dueTimeMin,
      recurrenceRule: expected.fields.recurrenceRule,
      tags: expected.fields.tags,
    });

    const persisted = await sdk.tasks.get(created.id);
    expect(pickCreateFields(persisted)).toEqual(pickCreateFields(created));
    expect(persisted.title).not.toContain("!p1");
    expect(persisted.title).not.toContain("#规划");
    expect(persisted.title).not.toContain("45m");
    expect(persisted.title).not.toContain("明天");
  });

  test("parseQuickSyntax: false keeps raw text and explicit overrides beat parsed quick syntax", async () => {
    const { baseUrl } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });

    const literal = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Keep raw !p1 #literal 明天 45m",
      parseQuickSyntax: false,
    });
    expect(literal.title).toBe("Keep raw !p1 #literal 明天 45m");
    expect(literal.priority).toBe("none");
    expect(literal.tags).toEqual([]);
    expect(literal.scheduledDate).toBeNull();
    expect(literal.durationMin).toBeNull();

    const overridden = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "评估候选方案 !p1 明天 45m",
      referenceDate: "2026-11-25",
      parseQuickSyntax: true,
      priority: "p3",
      scheduledDate: "2026-12-01",
      tags: ["Ops"],
    });
    expect(overridden.title).toBe("评估候选方案");
    expect(overridden.priority).toBe("p3");
    expect(overridden.scheduledDate).toBe("2026-12-01");
    expect(overridden.durationMin).toBe(45);
    expect(overridden.tags).toEqual(["ops"]);
  });

  test("MCP manage_task create parses the same quick syntax as REST", async () => {
    const { baseUrl } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });
    const issued = await sdk.tokens.create({
      name: "quick-syntax-parity",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const mcpConn = await connectMcpClient(baseUrl, {
      name: "quick-syntax-parity",
      token: issued.rawToken,
    });
    const expected = resolveTaskCreateIntent({
      rawText: QUICK_SYNTAX_TITLE,
      referenceDate: formatLocalIsoDate(new Date()),
    });

    try {
      const response = await callMcpToolJson<{
        action: string;
        task: TaskRecord;
      }>(mcpConn.client, "manage_task", {
        action: "create",
        spaceId: DEFAULT_SPACE_IDS.research,
        title: QUICK_SYNTAX_TITLE,
      });
      expect(response.isError).toBe(false);
      expect(response.json.action).toBe("create");
      expect(pickCreateFields(response.json.task)).toEqual({
        title: expected.title,
        priority: expected.fields.priority,
        scheduledDate: expected.fields.scheduledDate,
        scheduledSlot: expected.fields.scheduledSlot,
        scheduledStartMin: expected.fields.scheduledStartMin,
        durationMin: expected.fields.durationMin,
        dueDate: expected.fields.dueDate,
        dueTimeMin: expected.fields.dueTimeMin,
        recurrenceRule: expected.fields.recurrenceRule,
        tags: expected.fields.tags,
      });
    } finally {
      await mcpConn.close();
    }
  });

  test("token dismissal keeps the literal phrase in the core title", () => {
    const parsed = parseQuickTaskSyntax(QUICK_SYNTAX_TITLE, {
      referenceDate: new Date(2026, 10, 25),
    });
    const dateToken = parsed.tokens.find((token) => token.kind === "scheduledDate")!;
    const dismissed = parseQuickTaskSyntax(QUICK_SYNTAX_TITLE, {
      referenceDate: new Date(2026, 10, 25),
      dismissedTokenIds: [dateToken.id],
    });
    expect(dismissed.title).toBe("评审产品方案 明天");
    expect(dismissed.scheduledDate).toBe("2026-11-25");
    expect(dismissed.durationMin).toBe(45);
    expect(dismissed.scheduledStartMin).toBe(900);
  });
});
