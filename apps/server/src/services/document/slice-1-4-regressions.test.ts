import { describe, expect, test } from "bun:test";
import { asAttachmentId, InkadeError } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import type { AttachmentService } from "../attachment-service.ts";
import { ExportService } from "../export-service.ts";
import { syncRenamedDocumentBacklinks } from "./backlinks.ts";
import { handoffDocumentOp } from "./handoff.ts";

registerAutoCleanup();

async function expectRejectionMessage(
  promise: Promise<unknown>,
  expectedSubstring: string,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toContain(expectedSubstring);
}

describe("Slice 1.4 regressions: export catch narrowing, handoff TOCTOU rollback, atomic backlink rename", () => {
  test("exportDocumentDocx omits NOT_FOUND/FORBIDDEN media but rethrows unexpected IO/DB errors", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-export-narrow-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Docx Media Catch",
      contentMarkdown: `![missing](/api/v1/attachments/${asAttachmentId("att_missing001")}/download)\n\nBody text.`,
    });

    const createExportWithError = (errorToThrow: Error) =>
      new ExportService(
        instance.kernel,
        instance.services.document,
        instance.services.audit,
        {
          downloadAttachment: () => Promise.reject(errorToThrow),
        } as unknown as AttachmentService,
      );

    // Expected NOT_FOUND / FORBIDDEN media failures are omitted cleanly.
    const notFoundResult = await createExportWithError(
      new InkadeError("NOT_FOUND", "Attachment missing"),
    ).exportDocumentDocx(owner, doc.id);
    expect(notFoundResult.bytes.byteLength).toBeGreaterThan(0);

    const forbiddenResult = await createExportWithError(
      new InkadeError("FORBIDDEN", "Attachment out of scope"),
    ).exportDocumentDocx(owner, doc.id);
    expect(forbiddenResult.bytes.byteLength).toBeGreaterThan(0);

    // Unexpected disk IO / DB corruption errors must never be silently swallowed.
    await expectRejectionMessage(
      createExportWithError(new Error("EIO: disk read failed")).exportDocumentDocx(owner, doc.id),
      "EIO: disk read failed",
    );
  });

  test("handoffDocumentOp detects concurrent sourceDoc version bump and rolls back atomically", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-handoff-toctou-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const source = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Race Inbox Note",
      contentMarkdown: "Original inbox note",
    });
    const targetOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Race Target Outline",
      contentMarkdown: "",
    });

    // Case 1: Concurrent edit lands between lock-free prepare and runInTx entry.
    let bumpedBeforeTx = false;
    const origRunInTx = instance.kernel.tx.runInTx.bind(instance.kernel.tx);
    instance.kernel.tx.runInTx = async <T>(fn: () => Promise<T>): Promise<T> => {
      if (!bumpedBeforeTx) {
        bumpedBeforeTx = true;
        await instance.kernel.proseTree.updateDocument(
          DEFAULT_WORKSPACE_ID,
          source.id,
          { contentMarkdown: "Concurrent edit before handoff tx" },
          { actorType: owner.actorType, actorId: owner.actorId },
        );
      }
      return origRunInTx(fn);
    };
    try {
      await expectInkadeError(
        handoffDocumentOp(
          {
            kernel: instance.kernel,
            sseHub: instance.sseHub,
            auditService: instance.services.audit,
          },
          owner,
          source.id,
          {
            action: "convert_to_article",
            targetSpaceId: DEFAULT_SPACE_IDS.research,
            trashSource: false,
            markArchived: true,
          },
        ),
        { status: 409, code: "CONFLICT" },
      );
    } finally {
      instance.kernel.tx.runInTx = origRunInTx;
    }
    const researchDocsAfterPreTxRace = await instance.services.document.listDocuments(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    expect(researchDocsAfterPreTxRace.some((d) => d.title === "Race Inbox Note")).toBe(false);

    // Case 2: Source version bumps between createOutlineNode and updateDocumentOp inside runInTx;
    // the entire handoff transaction (including the newly created outline node and links) must roll back.
    const source2 = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Race Inbox Note 2",
      contentMarkdown: "Second inbox note",
    });
    const beforeNodes = await instance.kernel.proseTree.listOutlineNodes(targetOutline.id);
    await expectInkadeError(
      handoffDocumentOp(
        {
          kernel: instance.kernel,
          sseHub: instance.sseHub,
          auditService: instance.services.audit,
          createOutlineNode: async (opPrincipal, opInput, opCtx) => {
            const node = await instance.services.outline.createNode(opPrincipal, opInput, opCtx);
            await instance.kernel.proseTree.updateDocument(
              DEFAULT_WORKSPACE_ID,
              source2.id,
              { contentMarkdown: "Mid-tx concurrent mutation" },
              { actorType: owner.actorType, actorId: owner.actorId },
            );
            return node;
          },
        },
        owner,
        source2.id,
        {
          action: "append_to_outline",
          targetOutlineDocumentId: targetOutline.id,
          markArchived: true,
        },
      ),
      { status: 409, code: "CONFLICT" },
    );
    const afterNodes = await instance.kernel.proseTree.listOutlineNodes(targetOutline.id);
    expect(afterNodes).toHaveLength(beforeNodes.length);
    const outgoingLinks = await instance.kernel.object.listOutgoingLinks(
      DEFAULT_WORKSPACE_ID,
      "document",
      source2.id,
    );
    expect(outgoingLinks).toHaveLength(0);
  });

  test("syncRenamedDocumentBacklinks stays atomic inside a single tx across 200 sources and rolls back on fault", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-backlink-atomic-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const target = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Atomic Hub Title",
      contentMarkdown: "# Atomic Hub Title",
    });
    const sourceIds: Array<typeof target.id> = [];
    await instance.kernel.tx.runInTx(async () => {
      for (let i = 0; i < 200; i += 1) {
        const src = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `Ref Article ${i}`,
          contentMarkdown: `Points to [[Atomic Hub Title]] (#${i}).`,
          tags: [],
        });
        sourceIds.push(src.id);
      }
    });

    const allSpaces = await instance.kernel.getCachedWorkspaceSpaces(DEFAULT_WORKSPACE_ID);
    let updateCalls = 0;
    const origUpdateDoc = instance.kernel.proseTree.updateDocument.bind(instance.kernel.proseTree);
    const faultKernel = {
      ...instance.kernel,
      proseTree: {
        ...instance.kernel.proseTree,
        updateDocument: (
          ...args: Parameters<typeof origUpdateDoc>
        ) => {
          updateCalls += 1;
          if (updateCalls === 50) {
            return Promise.reject(new Error("Injected mid-rename fault"));
          }
          return origUpdateDoc(...args);
        },
      },
    };

    await expectRejectionMessage(
      instance.kernel.tx.runInTx(() =>
        syncRenamedDocumentBacklinks(
          { kernel: faultKernel },
          owner,
          target.id,
          target,
          "Atomic Hub Renamed",
          allSpaces,
        ),
      ),
      "Injected mid-rename fault",
    );

    // Every single one of the 200 source documents must remain unchanged after rollback.
    for (const id of sourceIds) {
      const persisted = await instance.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, id);
      expect(persisted?.contentMarkdown).toContain("[[Atomic Hub Title]]");
      expect(persisted?.contentMarkdown).not.toContain("[[Atomic Hub Renamed]]");
    }

    // Full rename inside one transaction succeeds atomically across all 200 sources.
    const touched = await instance.kernel.tx.runInTx(() =>
      syncRenamedDocumentBacklinks(
        { kernel: instance.kernel },
        owner,
        target.id,
        target,
        "Atomic Hub Renamed",
        allSpaces,
      ),
    );
    expect(touched).toHaveLength(200);
    for (const doc of touched) {
      expect(doc.contentMarkdown).toContain("[[Atomic Hub Renamed]]");
    }
  });
});
