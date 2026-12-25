import { afterEach, describe, expect, test } from "bun:test";
import { countBpeTokens, getTokenCountingMode } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  startTestServer,
} from "./test/harness.ts";

afterEach(cleanupAllTestServers);

describe("POST /api/v1/context-packs/render-adhoc", () => {
  test("lets an ordinary read token export authorized context with honest token accounting", async () => {
    const { baseUrl } = await startTestServer();
    const admin = createInkadeClient({ baseUrl });
    const allowed = await admin.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Adhoc Research Note",
      tags: ["public"],
      contentMarkdown: "Rendered only for readers with research space access.",
    });
    const token = await admin.tokens.create({
      name: "adhoc-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const reader = createInkadeClient({ baseUrl, token: token.rawToken });

    await admin.comments.create({
      targetType: "document",
      targetId: allowed.id,
      anchor: { quote: "Rendered only for readers" },
      bodyMarkdown: "Owner highlight quote for the export.",
      color: "amber",
    });

    const rendered = await reader.contextPacks.renderAdhoc({
      entityIds: [allowed.id],
      includeHighlights: true,
      promptPreset: "compare_matrix",
    });

    expect(rendered.markdown).toContain("Adhoc Research Note");
    expect(rendered.markdown).toContain("Owner highlight quote for the export.");
    expect(rendered.markdown).toContain("Highlight: “Rendered only for readers”");
    expect(rendered.markdown).toContain("research space access");
    expect(rendered.markdown).not.toContain("inkade://pack/");
    expect(rendered.includedCount).toBe(2);
    expect(rendered.omittedCount).toBe(0);
    expect(rendered.truncated).toBe(false);
    expect(rendered.budgetTokens).toBe(16_000);
    expect(rendered.tokenCountingMode).toBe(getTokenCountingMode());
    expect(rendered.totalTokens).toBe(countBpeTokens(rendered.markdown));
    expect(rendered.promptPreset).toBe("compare_matrix");
    expect(rendered.scopeSummary.documentCount).toBe(1);
    expect(rendered.scopeSummary.highlightCount).toBe(1);
    expect(rendered.scopeSummary.spaceCount).toBe(1);
  });

  test("a standalone highlight export carries its quote and source document title", async () => {
    const { baseUrl } = await startTestServer();
    const admin = createInkadeClient({ baseUrl });
    const source = await admin.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Highlight Source Note",
      contentMarkdown: "Distributed vector index keeps local-first sync honest.",
    });
    const comment = await admin.comments.create({
      targetType: "document",
      targetId: source.id,
      anchor: { quote: "Distributed vector index" },
      bodyMarkdown: "Worth quoting in an external brief.",
      color: "sky",
    });

    const rendered = await admin.contextPacks.renderAdhoc({
      entityRefs: [{ entityType: "entity_comment", entityId: comment.id }],
    });

    expect(rendered.markdown).toContain("Highlight Source Note");
    expect(rendered.markdown).toContain("Highlight: “Distributed vector index”");
    expect(rendered.markdown).toContain("Worth quoting in an external brief.");
    expect(rendered.scopeSummary.highlightCount).toBe(1);
  });

  test("includes in-scope open tasks when includeTasks is requested", async () => {
    const { baseUrl } = await startTestServer();
    const admin = createInkadeClient({ baseUrl });
    const document = await admin.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Adhoc Task Context",
      contentMarkdown: "Document that accompanies a task.",
    });
    await admin.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Adhoc Follow-up Task",
      descriptionMarkdown: "Task body selected through includeTasks.",
    });
    const token = await admin.tokens.create({
      name: "adhoc-task-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const reader = createInkadeClient({ baseUrl, token: token.rawToken });

    const rendered = await reader.contextPacks.renderAdhoc({
      entityIds: [document.id],
      includeTasks: true,
    });

    expect(rendered.markdown).toContain("Adhoc Follow-up Task");
    expect(rendered.scopeSummary.taskCount).toBe(1);
  });

  test("fail-closed filters out-of-scope entities without leaking their titles or bodies", async () => {
    const { baseUrl } = await startTestServer();
    const admin = createInkadeClient({ baseUrl });
    const allowed = await admin.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Adhoc Allowed Note",
      contentMarkdown: "Public research context.",
    });
    const secret = await admin.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Adhoc Secret Payroll",
      contentMarkdown: "Private compensation forecast that must never be exported.",
    });
    const token = await admin.tokens.create({
      name: "adhoc-scoped-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const reader = createInkadeClient({ baseUrl, token: token.rawToken });

    const rendered = await reader.contextPacks.renderAdhoc({
      entityIds: [allowed.id, secret.id],
    });

    expect(rendered.includedCount).toBe(1);
    expect(rendered.omittedCount).toBe(1);
    expect(rendered.markdown).toContain("Adhoc Allowed Note");
    expect(rendered.markdown).not.toContain("Adhoc Secret Payroll");
    expect(rendered.markdown).not.toContain("compensation forecast");
    expect(rendered.scopeSummary.documentCount).toBe(1);
  });

  test("reports truncation and omissions when selected context exceeds maxTokens", async () => {
    const { baseUrl } = await startTestServer();
    const admin = createInkadeClient({ baseUrl });
    const longBody = Array.from(
      { length: 40 },
      (_, index) => `Section ${index}: ${"detailed context payload ".repeat(8)}`,
    ).join("\n\n");
    const first = await admin.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Adhoc Large One",
      contentMarkdown: longBody,
    });
    const second = await admin.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Adhoc Large Two",
      contentMarkdown: longBody,
    });

    const rendered = await admin.contextPacks.renderAdhoc({
      entityIds: [first.id, second.id],
      maxTokens: 120,
    });

    expect(rendered.budgetTokens).toBe(120);
    expect(rendered.truncated).toBe(true);
    expect(rendered.omittedCount).toBeGreaterThan(0);
    expect(rendered.totalTokens).toBe(countBpeTokens(rendered.markdown));
    expect(rendered.totalTokens).toBeLessThanOrEqual(120);
    expect(rendered.totalTokens).toBeGreaterThanOrEqual(90);
    expect(rendered.markdown).not.toContain("inkade://pack/");
  });
});
