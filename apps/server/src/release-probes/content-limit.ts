import {
  createClientDeterministicId,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  ID_PREFIXES,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_MUTATION_STATUSES,
  type DocumentId,
} from "@inkade/core";
import { isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import { pushDocument } from "./helpers.ts";

export async function verifyContentLimit(owner: InkadeClient) {
  const limit = DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH;
  if (limit !== 2_097_152) throw new Error("Unexpected document contract");
  const boundary = "a".repeat(limit);
  const overflow = boundary + "!";
  const stage = async (text: string) => {
    const bytes = new TextEncoder().encode(text);
    const digest = sha256Hex(bytes);
    const total = Math.ceil(bytes.length / SYNC_BLOB_CHUNK_MAX_BYTES);
    for (let index = 0; index < total; index++) {
      const start = index * SYNC_BLOB_CHUNK_MAX_BYTES;
      const part = bytes.subarray(start, start + SYNC_BLOB_CHUNK_MAX_BYTES);
      const result = await owner.sync.uploadBlobChunk(digest, index, total, part);
      if (result.complete !== (index === total - 1) || result.byteSize !== start + part.length) {
        throw new Error("Unexpected staged byte count");
      }
    }
    return digest;
  };
  const roundTrip = async (text: string, via: "inline" | "staged", id: string) => {
    const body = via === "inline" ? { contentMarkdown: text } : await stage(text);
    const written = await pushDocument(owner, body, id);
    return written.result.status === SYNC_MUTATION_STATUSES.byKey.Applied &&
      (await owner.documents.get(written.documentId)).contentMarkdown === text;
  };
  const isAbsent = async (id: DocumentId) => {
    try {
      await owner.documents.get(id);
      return false;
    } catch (err) {
      if (isInkadeApiError(err) && err.status === 404 && err.code === "NOT_FOUND") return true;
      throw err;
    }
  };
  const inlineId = createClientDeterministicId(ID_PREFIXES.document);
  const blobId = createClientDeterministicId(ID_PREFIXES.document);
  const inlineAtLimit = await roundTrip(boundary, "inline", "limit_inline");
  const stagedAtLimit = await roundTrip(boundary, "staged", "limit_staged");
  const multibyteReadBack = await roundTrip("界".repeat(limit), "staged", "limit_multibyte");
  const inlineRejected = await pushDocument(owner, { contentMarkdown: overflow }, "over_inline", inlineId).then(
    () => false,
    (err: unknown) => {
      if (isInkadeApiError(err) && err.status === 400 && err.code === "VALIDATION_ERROR") return true;
      throw err;
    },
  );
  const staged = await pushDocument(owner, await stage(overflow), "over_staged", blobId);
  return {
    control: true,
    checks: {
      inlineAtLimit, stagedAtLimit, multibyteReadBack,
      inlineRejected, inlineAbsent: await isAbsent(inlineId),
      stagedRejected: staged.result.status === SYNC_MUTATION_STATUSES.byKey.Rejected && staged.result.errorCode === "VALIDATION_ERROR",
      stagedAbsent: await isAbsent(blobId),
    },
  };
}
