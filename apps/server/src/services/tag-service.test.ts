import { describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { createExecutionContext } from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";

registerAutoCleanup();

describe("tag service target authorization and post-commit effects", () => {
  test("validates target kinds, emits document indexes, and keeps custom objects index-free", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-tag-service-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const tags = instance.services.tag;
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Tag host",
      contentMarkdown: "body",
    });

    await expectInkadeError(
      tags.attachTag(owner, {
        entityType: "entity_comment",
        entityId: "cmt_tag_host",
        tagKey: "ops",
      }),
      { status: 400, code: "VALIDATION_ERROR", messageIncludes: "do not support" },
    );
    await expectInkadeError(
      tags.attachTag(owner, {
        entityType: "outline_node",
        entityId: "nod_missing_tag",
        tagKey: "ops",
      }),
      { status: 404, code: "NOT_FOUND", messageIncludes: "Outline node" },
    );

    const queue = createPostCommitQueue();
    await tags.attachTag(
      owner,
      { entityType: "document", entityId: doc.id, tagKey: "ops" },
      createExecutionContext({ transport: "rest", postCommit: queue }),
    );
    expect(queue.pendingCounts()).toMatchObject({
      sseEvents: 1,
      documentIndexes: 1,
    });

    await instance.kernel.object.createObjectType(owner.workspaceId, {
      typeId: "custom:tagged_asset",
      name: "Tagged asset",
      pluralName: "Tagged assets",
      capabilities: ["tags"],
    });
    const object = await instance.kernel.object.createObject(owner.workspaceId, {
      typeId: "custom:tagged_asset",
      title: "Tagged object",
      spaceId: asSpaceId("spc_research"),
    });
    const customQueue = createPostCommitQueue();
    await tags.attachTag(
      owner,
      { entityType: "custom:tagged_asset", entityId: object.id, tagKey: "asset_tag" },
      createExecutionContext({ transport: "rest", postCommit: customQueue }),
    );
    expect(customQueue.pendingCounts()).toMatchObject({
      sseEvents: 1,
      documentIndexes: 0,
    });

    await tags.updateTag(owner, "ops", { displayName: "Operations" });
    await tags.updateTag(owner, "ops", { displayName: "Ops" });
    const listed = await tags.listTags(owner);
    expect(listed.some((entry) => entry.tagKey === "ops")).toBe(true);
  });
});
