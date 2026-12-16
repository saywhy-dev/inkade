import { afterEach, describe, expect, test } from "bun:test";
import { InkadeError, type OutlineNode } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { defineCommand } from "../application/command-contract.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import { createCalendarRefreshCommand } from "../services/calendar/commands.ts";
import { createTestApp, makeOwnerPrincipal } from "../test/harness.ts";
import {
  countDocuments,
  countOutlineNodes,
  documentInput,
  fixtureRegistry,
  ICS_FIXTURE,
  pokeReasons,
  rejectionOf,
  restCtx,
  schedulerCtx,
  tokenPrincipal,
  type PipelineFixture,
} from "../test/command-pipeline-fixture.ts";

const fixtures = fixtureRegistry();

afterEach(() => {
  fixtures.closeAll();
});

async function fixture(): Promise<PipelineFixture> {
  return fixtures.next();
}

describe("document commands", () => {
  test("update, patch-section, trash and restore run through the pipeline", async () => {
    const f = await fixture();
    const created = await f.pipeline.run(
      f.commands.createDocument,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.research, { contentMarkdown: "# Overview\n\nfirst" }),
      restCtx(),
    );

    const updated = await f.pipeline.run(
      f.commands.updateDocument,
      f.principal,
      { documentId: created.id, patch: { title: "Renamed" }, expectedVersion: created.version },
      restCtx(),
    );
    expect(updated.title).toBe("Renamed");

    const patched = await f.pipeline.run(
      f.commands.patchDocumentSection,
      f.principal,
      { documentId: created.id, headingPath: "Overview", markdown: "second" },
      restCtx(),
    );
    expect(patched.contentMarkdown).toContain("second");

    const trashed = await f.pipeline.run(
      f.commands.trashDocument,
      f.principal,
      created.id,
      restCtx(),
    );
    expect(trashed.trashedAt).not.toBeNull();

    const restored = await f.pipeline.run(
      f.commands.restoreDocument,
      f.principal,
      created.id,
      restCtx(),
    );
    expect(restored.trashedAt).toBeNull();
    expect(pokeReasons(f.published)).toEqual([
      "rest_write",
      "rest_write",
      "rest_write",
      "rest_write",
      "rest_write",
    ]);
  });

  test("stale expectedVersion is a conflict and persists nothing", async () => {
    const f = await fixture();
    const created = await f.pipeline.run(
      f.commands.createDocument,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.research),
      restCtx(),
    );

    const error = await rejectionOf(
      f.pipeline.run(
        f.commands.updateDocument,
        f.principal,
        {
          documentId: created.id,
          patch: { title: "Stale" },
          expectedVersion: created.version + 5,
        },
        restCtx(),
      ),
    );
    expect(error.message).toContain("is at version");
    const reloaded = await f.kernel.proseTree.getDocumentById(f.workspaceId, created.id);
    expect(reloaded?.title).toBe("Pipeline document");
  });
});

describe("outline commands", () => {
  test("append, update and batch mutate respect inline tag guards", async () => {
    const f = await fixture();
    const outlineDoc = await f.pipeline.run(
      f.commands.createDocument,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.daily, {
        kind: "outline",
        title: "Daily",
        contentMarkdown: "",
      }),
      restCtx(),
    );

    const first = await f.pipeline.run(
      f.commands.appendOutlineNode,
      f.principal,
      { documentId: outlineDoc.id, contentMarkdown: "first node" },
      restCtx(),
    );
    expect(first.contentMarkdown).toBe("first node");

    const second = await f.pipeline.run(
      f.commands.updateOutlineNode,
      f.principal,
      { documentId: outlineDoc.id, nodeId: first.id, patch: { contentMarkdown: "renamed node" } },
      restCtx(),
    );
    expect(second.contentMarkdown).toBe("renamed node");

    await f.pipeline.run(
      f.commands.batchMutateOutline,
      f.principal,
      {
        documentId: outlineDoc.id,
        create: [{ contentMarkdown: "batch created" }],
        update: [{ nodeId: first.id, patch: { checked: true } }],
      },
      restCtx(),
    );
    const nodes = await f.kernel.proseTree.listOutlineNodes(outlineDoc.id);
    expect(nodes.map((node) => node.contentMarkdown).sort()).toEqual([
      "batch created",
      "renamed node",
    ]);
  });

  test("rejects an outline node whose Markdown introduces a disallowed inline #tag", async () => {
    const f = await fixture();
    const outlineDoc = await f.pipeline.run(
      f.commands.createDocument,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.daily, {
        kind: "outline",
        title: "Daily",
        contentMarkdown: "",
        tags: ["allowed"],
      }),
      restCtx(),
    );
    const restricted = tokenPrincipal(
      f.workspaceId,
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        tagAllowlist: ["allowed"],
        denyHardDelete: true,
      },
      "outline_tags",
    );

    const before = countOutlineNodes(f.kernel);
    const outlineError = await rejectionOf(
      f.pipeline.run(
        f.commands.appendOutlineNode,
        restricted,
        { documentId: outlineDoc.id, contentMarkdown: "node with #forbidden tag" },
        restCtx(),
      ),
    );
    expect(outlineError).toBeInstanceOf(InkadeError);
    expect(countOutlineNodes(f.kernel)).toBe(before);
  });
});

describe("task commands", () => {
  test("create resolves quick syntax in prepare and reschedule/update commit", async () => {
    const f = await fixture();
    const created = await f.pipeline.run(
      f.commands.createTask,
      f.principal,
      {
        intent: {
          rawText: "Ship pipeline #shipping",
          referenceDate: "2026-02-10",
          explicitOverrides: { tags: [] },
        },
        input: {
          spaceId: DEFAULT_SPACE_IDS.projects,
          title: "Ship pipeline",
          parseQuickSyntax: false,
        },
      },
      restCtx(),
    );
    expect(created.title).toBe("Ship pipeline");
    expect(created.tags).toContain("shipping");

    const updated = await f.pipeline.run(
      f.commands.updateTask,
      f.principal,
      { taskId: created.id, patch: { title: "Ship pipeline (renamed)" } },
      restCtx(),
    );
    expect(updated.title).toBe("Ship pipeline (renamed)");

    const rescheduled = await f.pipeline.run(
      f.commands.rescheduleTask,
      f.principal,
      { taskId: created.id, scheduledDate: "2026-03-01" },
      restCtx(),
    );
    expect(rescheduled.scheduledDate).toBe("2026-03-01");
  });
});

describe("space commands", () => {
  test("create, update, archive and delete stay scope-guarded", async () => {
    const f = await fixture();
    const created = await f.pipeline.run(
      f.commands.createSpace,
      f.principal,
      { name: "Experiments" },
      restCtx(),
    );
    expect(created.name).toBe("Experiments");

    const updated = await f.pipeline.run(
      f.commands.updateSpace,
      f.principal,
      { spaceId: created.id, patch: { name: "Experiments v2" } },
      restCtx(),
    );
    expect(updated.name).toBe("Experiments v2");

    const archived = await f.pipeline.run(
      f.commands.archiveSpace,
      f.principal,
      { spaceId: created.id },
      restCtx(),
    );
    expect(archived.archivedAt).not.toBeNull();

    const deleted = await f.pipeline.run(
      f.commands.deleteSpace,
      f.principal,
      { spaceId: created.id },
      restCtx(),
    );
    expect(deleted).toBe(true);
    expect(pokeReasons(f.published)).toEqual([
      "rest_write",
      "rest_write",
      "rest_write",
      "rest_write",
    ]);
  });

  test("a space-scoped token cannot create a sibling space outside its whitelist", async () => {
    const f = await fixture();
    const restricted = tokenPrincipal(
      f.workspaceId,
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
      "space_scope",
    );
    const error = await rejectionOf(
      f.pipeline.run(f.commands.createSpace, restricted, { name: "Nope" }, restCtx()),
    );
    expect(error).toBeInstanceOf(InkadeError);
  });

  test("delete requires an archived, empty space", async () => {
    const f = await fixture();
    const created = await f.pipeline.run(
      f.commands.createSpace,
      f.principal,
      { name: "Not archived" },
      restCtx(),
    );
    const error = await rejectionOf(
      f.pipeline.run(f.commands.deleteSpace, f.principal, { spaceId: created.id }, restCtx()),
    );
    expect(error.message).toContain("must be archived");
  });
});

describe("calendar command", () => {
  test("fetches and parses ICS in prepare, persists in commit, pokes after commit", async () => {
    const f = await fixture();
    const subscription = await f.kernel.work.createCalendarSubscription(f.workspaceId, {
      name: "Team feed",
      url: "https://calendar.example.com/team.ics",
      color: "amber",
      enabled: true,
    });

    let fetchedInsideTransaction = true;
    const command = createCalendarRefreshCommand({
      fetchIcs: () => {
        fetchedInsideTransaction = f.sqlite.inTransaction;
        return { notModified: false, etag: "etag-1", rawText: ICS_FIXTURE };
      },
    });

    const result = await f.pipeline.run(
      command,
      f.principal,
      { subscriptionId: subscription.id },
      schedulerCtx(),
    );

    expect(fetchedInsideTransaction).toBe(false);
    expect(result.syncedCount).toBe(1);
    expect(result.subscription.etag).toBe("etag-1");
    expect(pokeReasons(f.published)).toEqual(["calendar_refresh"]);

    const cached = await f.kernel.work.listCalendarEventsCache(f.workspaceId, {
      subscriptionId: subscription.id,
      onlyEnabledSubscriptions: false,
    });
    expect(cached).toHaveLength(1);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
  });
});

describe("outline write wake handoff", () => {
  test("claims unowned wakes only after commit and never on rollback", async () => {
    const harness = await createTestApp({ prefix: "inkade-outline-write-wake-", inMemory: true });
    try {
      const { services } = harness.instance;
      const principal = makeOwnerPrincipal();
      const bridgeContext = { host: "claude-code" as const, sessionId: "cc_outline_wake_1" };
      const doc = await services.document.createDocument(principal, {
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "outline",
        title: "Wake Handoff Daily",
        contentMarkdown: "",
      });
      const enqueueWake = (summary: string) =>
        services.wake.enqueueWake(principal, {
          target: { entityType: "document", entityId: doc.id },
          reason: "comment_mention",
          summary,
          messageText: summary,
        });
      const writeCommand = defineCommand<{ readonly markdown: string }, undefined, OutlineNode>({
        kind: "test.outline_write_wake",
        commit: async ({ principal: writePrincipal, input, execCtx }) => {
          const node = await services.outline.createNode(
            writePrincipal,
            { documentId: doc.id, contentMarkdown: input.markdown },
            execCtx,
          );
          if (input.markdown === "rollback boom") {
            throw new InkadeError("CONFLICT", "rollback boom");
          }
          return node;
        },
      });
      const writeCtx = () =>
        createExecutionContext({ transport: "rest", commandTransport: "rest", bridgeContext });
      const wakesForSession = () =>
        services.wake.pollWakeEvents(
          principal,
          { externalThreadId: bridgeContext.sessionId, markDelivered: false },
          bridgeContext,
        );

      await enqueueWake("committed outline wake");
      await services.commandPipeline.run(
        writeCommand,
        principal,
        { markdown: "committed node" },
        writeCtx(),
      );
      // The post-commit cleanup handed the unowned wake to the writing session.
      const committed = await wakesForSession();
      expect(committed.map((wake) => wake.summary)).toEqual(["committed outline wake"]);
      expect(committed[0]?.targetExternalThreadId).toBe(bridgeContext.sessionId);

      await enqueueWake("rolled back outline wake");
      const error = await rejectionOf(
        services.commandPipeline.run(
          writeCommand,
          principal,
          { markdown: "rollback boom" },
          writeCtx(),
        ),
      );
      expect(error.message).toContain("rollback boom");
      // The rollback discarded the queued claim: the session never receives that wake.
      expect((await wakesForSession()).map((wake) => wake.summary)).toEqual([
        "committed outline wake",
      ]);
      const pending = await services.wake.pollWakeEvents(principal, { markDelivered: false });
      const rolledBack = pending.find((wake) => wake.summary === "rolled back outline wake");
      expect(rolledBack?.targetExternalThreadId).toBeNull();
    } finally {
      await harness.cleanup();
    }
  });
});
