import { randomUUID } from "node:crypto";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { isInkadeApiError, type InkadeClient } from "@inkade/sdk";

async function verifyStaleDelete(owner: InkadeClient, retrash: boolean) {
  const bytes = Buffer.from(randomUUID());
  const { attachment } = await owner.attachments.upload({
    filename: "trash.txt", mimeType: "text/plain", data: bytes,
  });
  const contentMarkdown = `[evidence](/api/v1/attachments/${attachment.id}/download)`;
  const doc = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: `Trash fixture ${retrash}`, contentMarkdown,
  });
  const target = { entityType: "document", entityId: doc.id } as const;
  const attachmentIntact = async () =>
    (await owner.attachments.list(target)).some((row) => row.id === attachment.id) &&
    bytes.equals(await owner.attachments.download(attachment.id));
  if (!(await attachmentIntact())) throw new Error("Attachment control failed");
  const first = await owner.documents.trash(doc.id);
  const restored = await owner.documents.restore(doc.id);
  if (!first.trashedAt || restored.trashedAt !== null || restored.contentMarkdown !== contentMarkdown) {
    throw new Error("Restore control failed");
  }
  const latest = retrash ? await owner.documents.trash(doc.id) : restored;
  const expectedTrashGeneration = first.trashGeneration;
  const lost = { survives: false, attachment: false };
  if (!expectedTrashGeneration || restored.trashGeneration ||
      (retrash && (!latest.trashGeneration || latest.trashGeneration === expectedTrashGeneration))) return lost;
  const rejected = await owner.documents.delete(doc.id, { hard: true, expectedTrashGeneration }).then(
    () => false,
    (error: unknown) => {
      if (!isInkadeApiError(error)) throw error;
      return error.status === 409 && error.code === "CONFLICT";
    },
  );
  if (!rejected) return lost;
  try {
    if (retrash) {
      const row = (await owner.documents.list({ trashedOnly: true })).find((item) => item.id === doc.id);
      if (!row?.trashedAt || row.trashGeneration !== latest.trashGeneration) return lost;
      await owner.documents.restore(doc.id);
    }
    const stored = await owner.documents.get(doc.id);
    return {
      survives: stored.trashedAt === null && stored.contentMarkdown === contentMarkdown,
      attachment: await attachmentIntact(),
    };
  } catch (error) {
    if (isInkadeApiError(error) && error.status === 404) return lost;
    throw error;
  }
}

export async function verifyTrash(owner: InkadeClient) {
  const restored = await verifyStaleDelete(owner, false);
  const retrash = await verifyStaleDelete(owner, true);
  const doc = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Valid purge control", contentMarkdown: randomUUID(),
  });
  const { trashGeneration } = await owner.documents.trash(doc.id);
  const listed = (await owner.documents.list({ trashedOnly: true })).find((item) => item.id === doc.id);
  let confirmedPurge = false;
  if (trashGeneration && listed?.trashGeneration === trashGeneration) {
    const deleted = await owner.documents.delete(doc.id, { hard: true, expectedTrashGeneration: trashGeneration });
    confirmedPurge = "deleted" in deleted && deleted.deleted && deleted.id === doc.id &&
      !(await owner.documents.list({ includeTrashed: true })).some((item) => item.id === doc.id) &&
      await owner.documents.restore(doc.id).then(() => false, (err: unknown) => isInkadeApiError(err) && err.status === 404);
  }
  return { control: true, checks: {
    restoredSurvives: restored.survives,
    newTrashGenerationSurvives: retrash.survives,
    attachmentsIntact: restored.attachment && retrash.attachment,
    confirmedPurge,
  } };
}
