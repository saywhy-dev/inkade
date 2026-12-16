import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

describe("explicit document tags enforce every tagAllowlist entry", () => {
  test("create rejects a mixed explicit tag list when any tag is outside tagAllowlist", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-explicit-tags-create-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const scoped = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["work"],
      denyHardDelete: true,
    });

    await expectInkadeError(
      instance.services.document.createDocument(scoped, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Mixed explicit tags",
        contentMarkdown: "clean body",
        tags: ["work", "secret"],
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    const docs = await instance.services.document.listDocuments(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    expect(docs.some((doc) => doc.title === "Mixed explicit tags")).toBe(false);

    const allowed = await instance.services.document.createDocument(scoped, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Allowed explicit tags",
      contentMarkdown: "clean body",
      tags: ["work"],
    });
    expect(allowed.tags).toEqual(["work"]);
  });

  test("update rejects adding any explicit tag outside tagAllowlist and leaves persisted tags intact", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-explicit-tags-update-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const scoped = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["work"],
      denyHardDelete: true,
    });
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tagged doc",
      contentMarkdown: "body",
      tags: ["work"],
    });

    await expectInkadeError(
      instance.services.document.updateDocument(scoped, doc.id, {
        tags: ["work", "secret"],
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    const stored = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(stored?.tags).toEqual(["work"]);
  });
});
