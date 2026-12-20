import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  countDocuments,
  documentInput,
  fixtureRegistry,
  restCtx,
  sleep,
  type CreateDocumentCommandInput,
} from "../test/command-pipeline-fixture.ts";
import { defineCommand } from "./command-contract.ts";

const fixtures = fixtureRegistry();

afterEach(() => {
  fixtures.closeAll();
});

describe("CommandPipeline (a) lock-free prepare latency", () => {
  test("slow prepare does not block a concurrent fast document write", async () => {
    const f = await fixtures.next();
    const timeline: string[] = [];
    let slowSettled = false;
    let slowError: unknown = null;
    let hasSlowError = false;
    let slowDocumentId: string | undefined;

    const slowCommand = defineCommand<
      CreateDocumentCommandInput,
      { readonly input: CreateDocumentCommandInput },
      string
    >({
      kind: "test.slow_create",
      mutatesSync: true,
      prepare: async ({ input }) => {
        timeline.push("slow:prepare:start");
        await sleep(150);
        timeline.push("slow:prepare:end");
        return { input };
      },
      commit: async ({ kernel, principal, prepared }) => {
        timeline.push("slow:commit");
        const doc = await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: prepared.input.spaceId,
            kind: "article",
            title: "slow",
            contentMarkdown: "slow body",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        return doc.id;
      },
    });

    const slowRun = f.pipeline
      .run(slowCommand, f.principal, documentInput(DEFAULT_SPACE_IDS.research), restCtx())
      .then(
        (docId) => {
          slowDocumentId = docId;
        },
        (error: unknown) => {
          slowError = error;
          hasSlowError = true;
        },
      )
      .finally(() => {
        slowSettled = true;
      });

    try {
      await sleep(10);
      const fastStart = performance.now();
      const fastDoc = await f.pipeline.run(
        f.commands.createDocument,
        f.principal,
        documentInput(DEFAULT_SPACE_IDS.research, { title: "fast", contentMarkdown: "fast body" }),
        restCtx(),
      );
      const fastElapsedMs = performance.now() - fastStart;
      const slowSettledAtFastDone = slowSettled;
      const timelineAtFastDone = [...timeline];

      // The fast write takes the SQLite write mutex while the slow command is still preparing.
      expect(fastElapsedMs).toBeLessThan(40);
      expect(slowSettledAtFastDone).toBe(false);
      expect(timelineAtFastDone).toEqual(["slow:prepare:start"]);

      await slowRun;
      if (hasSlowError) throw slowError;

      expect(fastDoc.id).not.toBe(slowDocumentId);
      expect(countDocuments(f.kernel, f.workspaceId)).toBe(2);
      expect(timeline).toEqual(["slow:prepare:start", "slow:prepare:end", "slow:commit"]);
    } finally {
      // Ensure the in-flight slow command finishes before `afterEach` closes SQLite.
      await slowRun;
    }
  });
});
