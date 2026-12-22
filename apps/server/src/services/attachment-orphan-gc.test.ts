import { describe, expect, test } from "bun:test";
import { asAttachmentId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../test/harness.ts";
import {
  executeTransactionalOrphanCleanup,
  isAttachmentReferencedByRecentReadableDocument,
  type AttachmentOrphanGcContext,
} from "./attachment-orphan-gc.ts";
import {
  assertNonEmptyWritePrincipal,
  isUnrestrictedAdmin,
  resolvePrincipalActorKey,
} from "./scope-guard.ts";

registerAutoCleanup();

describe("services/attachment-orphan-gc unit boundaries", () => {
  test("isAttachmentReferencedByRecentReadableDocument enforces token boundaries and skips system_hidden/trashed docs", async () => {
    const harness = await createTestApp({ prefix: "inkade-orphan-gc-ref-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const targetId = asAttachmentId("att_target123");

    // Adjacent alphanumeric/underscore/hyphen characters must NOT match.
    await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Near Misses",
      contentMarkdown: [
        "att_target1230",
        "att_target1239",
        "att_target123A",
        "att_target123Z",
        "att_target123a",
        "att_target123z",
        "att_target123_extra",
        "att_target123-extra",
        "xatt_target123",
      ].join(" "),
    });

    // Hidden system doc containing the exact attachment ID must be skipped.
    const hiddenDoc = await harness.instance.kernel.proseTree.createDocument(owner.workspaceId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Hidden System Doc",
      contentMarkdown: "att_target123",
    });
    harness.instance.sqlite
      .query("UPDATE documents SET visibility = 'system_hidden' WHERE id = ?")
      .run(hiddenDoc.id);
    expect(
      (await harness.instance.kernel.proseTree.getDocumentById(owner.workspaceId, hiddenDoc.id))
        ?.visibility,
    ).toBe("system_hidden");

    // Trashed doc containing the exact attachment ID must be skipped.
    const trashedDoc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Trashed Doc",
      contentMarkdown: "att_target123",
    });
    await harness.instance.services.document.trashDocument(owner, trashedDoc.id);

    expect(
      await isAttachmentReferencedByRecentReadableDocument(harness.instance.kernel, owner, targetId),
    ).toBe(false);

    // Exact token at start/end of markdown (no surrounding char) matches.
    await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Exact Token Doc",
      contentMarkdown: "att_target123",
    });
    expect(
      await isAttachmentReferencedByRecentReadableDocument(harness.instance.kernel, owner, targetId),
    ).toBe(true);

    // Download URL match also counts even without standalone token boundaries.
    const urlTargetId = asAttachmentId("att_urlonly99");
    await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Download URL Doc",
      contentMarkdown: `![img](/api/v1/attachments/${urlTargetId}/download)`,
    });
    expect(
      await isAttachmentReferencedByRecentReadableDocument(harness.instance.kernel, owner, urlTargetId),
    ).toBe(true);
  });

  test("executeTransactionalOrphanCleanup skips disk unlink when zero keys are reclaimed", async () => {
    const harness = await createTestApp({ prefix: "inkade-orphan-gc-empty-", inMemory: true });
    const owner = makeOwnerPrincipal();
    let deleteCalls = 0;
    const ctx: AttachmentOrphanGcContext = {
      kernel: {
        tx: harness.instance.kernel.tx,
        blob: harness.instance.kernel.blob,
        searchRag: harness.instance.kernel.searchRag,
      },
      nowIso: () => "2026-12-22T00:00:00.000Z",
      draftLeaseExpiryIso: () => "2026-12-22T01:00:00.000Z",
      isUnrestrictedAdmin,
      resolvePrincipalActorKey,
      assertNonEmptyWritePrincipal,
      findAuthorizedOrphanCandidates: () => Promise.resolve([]),
      deleteBlobsByStorageKeys: () => {
        deleteCalls += 1;
        return Promise.resolve();
      },
    };
    const outcome = await executeTransactionalOrphanCleanup(ctx, owner, []);
    expect(outcome).toEqual({
      deletedCount: 0,
      freedBytes: 0,
      deletedIds: [],
      skippedCount: 0,
      skippedIds: [],
    });
    expect(deleteCalls).toBe(0);
  });
});
