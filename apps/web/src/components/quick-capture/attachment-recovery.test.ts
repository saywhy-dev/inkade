import { describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId, type AttachmentId } from "@inkade/core";
import { InkadeApiError } from "@inkade/sdk";
import { classifyAttachmentBindFailure } from "./attachment-binding.ts";
import {
  reuploadAndRebindAttachments,
  type RecoverableAttachmentBinding,
} from "./attachment-recovery.ts";

const TARGET = { entityType: "document" as const, entityId: asDocumentId("doc_recovery") };

function failedBinding(overrides: Partial<RecoverableAttachmentBinding> = {}): RecoverableAttachmentBinding {
  return {
    localId: "qc_att_1",
    attachmentId: asAttachmentId("att_reclaimed"),
    filename: "draft.txt",
    mimeType: "text/plain",
    byteSize: 12,
    downloadUrl: "/api/v1/attachments/att_reclaimed/download",
    insertedInline: false,
    requiresReupload: true,
    ...overrides,
  };
}

describe("QuickCapture attachment re-upload & bind recovery (P0-06)", () => {
  test("a reclaimed draft keeps the local original, re-uploads it once, and binds the fresh id without touching the document", async () => {
    const original = new File(["draft-payload"], "draft.txt", { type: "text/plain" });
    const uploads: Array<{ readonly filename: string; readonly localId: string }> = [];
    const bound: Array<readonly AttachmentId[]> = [];
    let documentCreations = 0;

    const result = await reuploadAndRebindAttachments({
      failures: [failedBinding()],
      target: TARGET,
      getOriginalFile: (localId) => (localId === "qc_att_1" ? original : null),
      upload: (_file, localId) => {
        uploads.push({ filename: "draft.txt", localId });
        return Promise.resolve({
          localId,
          attachmentId: asAttachmentId("att_reuploaded"),
          filename: "draft.txt",
          mimeType: "text/plain",
          byteSize: 12,
          downloadUrl: "/api/v1/attachments/att_reuploaded/download",
          insertedInline: false,
        });
      },
      bind: (attachments) => {
        documentCreations += 1;
        bound.push(attachments.map((item) => item.attachmentId));
        return Promise.resolve({ boundLocalIds: attachments.map((item) => item.localId), failures: [] });
      },
    });

    expect(uploads).toEqual([{ filename: "draft.txt", localId: "qc_att_1" }]);
    expect(bound).toEqual([[asAttachmentId("att_reuploaded")]]);
    expect(documentCreations).toBe(1); // one bind pass, zero document creations
    expect(result.status).toBe("recovered");
    expect(result.reboundLocalIds).toEqual(["qc_att_1"]);
    expect(result.failures).toEqual([]);
    expect(result.reuploaded[0]?.attachmentId).toBe(asAttachmentId("att_reuploaded"));
  });

  test("a transient network failure retries the existing attachment id before re-uploading anything", async () => {
    const bound: Array<readonly AttachmentId[]> = [];
    const uploads: string[] = [];

    const result = await reuploadAndRebindAttachments({
      failures: [failedBinding({ requiresReupload: false })],
      target: TARGET,
      getOriginalFile: () => new File(["x"], "draft.txt"),
      upload: () => {
        uploads.push("called");
        return Promise.resolve(failedBinding({ attachmentId: asAttachmentId("att_new") }));
      },
      bind: (attachments) => {
        bound.push(attachments.map((item) => item.attachmentId));
        return Promise.resolve({ boundLocalIds: attachments.map((item) => item.localId), failures: [] });
      },
    });

    expect(uploads).toEqual([]);
    expect(bound).toEqual([[asAttachmentId("att_reclaimed")]]);
    expect(result.status).toBe("recovered");
  });

  test("a reclaimed attachment without a retained original is reported as unrecoverable", async () => {
    let binds = 0;
    const result = await reuploadAndRebindAttachments({
      failures: [failedBinding()],
      target: TARGET,
      getOriginalFile: () => null,
      upload: () => Promise.reject(new Error("must not upload without an original")),
      bind: () => {
        binds += 1;
        return Promise.resolve({ boundLocalIds: [], failures: [] });
      },
    });

    expect(binds).toBe(0);
    expect(result.status).toBe("unrecoverable");
    expect(result.missingOriginalLocalIds).toEqual(["qc_att_1"]);
  });

  test("a partially successful retry keeps only the still-failing bindings for the next attempt", async () => {
    const result = await reuploadAndRebindAttachments({
      failures: [
        failedBinding({ localId: "qc_att_1" }),
        failedBinding({ localId: "qc_att_2", attachmentId: asAttachmentId("att_stale_2") }),
      ],
      target: TARGET,
      getOriginalFile: () => new File(["draft-payload"], "draft.txt"),
      upload: (_file, localId) =>
        Promise.resolve(
          failedBinding({
            localId,
            attachmentId: asAttachmentId(`att_fresh_${localId}`),
          }),
        ),
      bind: (attachments, _target) =>
        Promise.resolve({
          boundLocalIds: [attachments[0]!.localId],
          failures: [
            {
              localId: attachments[1]!.localId,
              attachmentId: attachments[1]!.attachmentId,
              code: "NOT_FOUND",
              message: "Attachment was reclaimed",
              requiresReupload: true,
            },
          ],
        }),
    });

    expect(result.status).toBe("partial");
    expect(result.reboundLocalIds).toEqual(["qc_att_1"]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.localId).toBe("qc_att_2");
  });

  test("classifyAttachmentBindFailure treats reclaimed/NOT_FOUND as re-uploadable but keeps network errors retryable in place", () => {
    const reclaimed = classifyAttachmentBindFailure(
      "l1",
      asAttachmentId("att_1"),
      new InkadeApiError(409, "CONFLICT", "reclaimed", { attachmentStatus: "reclaimed" }),
    );
    expect(reclaimed.requiresReupload).toBe(true);

    const notFound = classifyAttachmentBindFailure(
      "l2",
      asAttachmentId("att_2"),
      new InkadeApiError(404, "NOT_FOUND", "gone"),
    );
    expect(notFound.requiresReupload).toBe(true);

    const offline = classifyAttachmentBindFailure("l3", asAttachmentId("att_3"), new TypeError("Failed to fetch"));
    expect(offline.requiresReupload).toBe(false);
  });

  test("isolates per-item upload errors into failures while binding surviving uploads cleanly", async () => {
    const boundIds: AttachmentId[] = [];
    const result = await reuploadAndRebindAttachments({
      failures: [
        failedBinding({ localId: "qc_att_1" }),
        failedBinding({ localId: "qc_att_2", attachmentId: asAttachmentId("att_stale_2") }),
      ],
      target: TARGET,
      getOriginalFile: () => new File(["draft-payload"], "draft.txt"),
      upload: (_file, localId) => {
        if (localId === "qc_att_2") {
          return Promise.reject(new InkadeApiError(503, "UNAVAILABLE", "Storage busy"));
        }
        return Promise.resolve(
          failedBinding({
            localId,
            attachmentId: asAttachmentId(`att_fresh_${localId}`),
          }),
        );
      },
      bind: (attachments) => {
        boundIds.push(...attachments.map((item) => item.attachmentId));
        return Promise.resolve({
          boundLocalIds: attachments.map((item) => item.localId),
          failures: [],
        });
      },
    });

    expect(boundIds).toEqual([asAttachmentId("att_fresh_qc_att_1")]);
    expect(result.status).toBe("partial");
    expect(result.reboundLocalIds).toEqual(["qc_att_1"]);
    expect(result.reuploaded.map((item) => item.attachmentId)).toEqual([
      asAttachmentId("att_fresh_qc_att_1"),
    ]);
    expect(result.failures).toEqual([
      {
        localId: "qc_att_2",
        attachmentId: asAttachmentId("att_stale_2"),
        code: "UNAVAILABLE",
        message: "Storage busy",
        requiresReupload: true,
      },
    ]);
  });
});
