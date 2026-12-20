import { randomUUID } from "node:crypto";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MUTATION_STATUSES,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import type { createInkadeApp } from "../app.ts";

export type ProbeStore = ReturnType<typeof createInkadeApp>["services"]["syncBlobStore"];

export async function pushDocument(
  client: InkadeClient,
  body: string | { readonly contentMarkdown: string },
  id: string,
  documentId = createClientDeterministicId(ID_PREFIXES.document),
  spaceId = DEFAULT_SPACE_IDS.research,
) {
  const clientId = `cli_release_${id}`;
  const request: SyncPushRequest = {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    clientId,
    mutations: [{
      mutationId: `mut_release_${id}`,
      clientId,
      clientSeq: 1,
      partitionKey: `doc:${documentId}`,
      createdAt: new Date().toISOString(),
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: documentId,
        payload: {
          spaceId,
          kind: "article",
          title: `Release fixture ${id}`,
          ...(typeof body === "string" ? { contentBlobSha256: body } : body),
          tags: [],
          pinned: false,
        },
      },
    }],
  };
  const response = await client.sync.push(request);
  const result = response.results[0];
  if (response.results.length !== 1 || result?.mutationId !== `mut_release_${id}`) {
    throw new Error("Unexpected sync result");
  }
  return { documentId, result, request };
}

export async function stagingWriter(owner: InkadeClient, baseUrl: string) {
  const { rawToken } = await owner.tokens.create({
    name: "Release staging probe",
    scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], denyHardDelete: true },
  });
  if (!rawToken) throw new Error("Missing fixture principal");
  const other = createInkadeClient({ baseUrl, token: rawToken });
  const controlContent = randomUUID();
  const controlDigest = sha256Hex(controlContent);
  const controlBytes = new TextEncoder().encode(controlContent);
  const upload = await other.sync.uploadBlobChunk(controlDigest, 0, 1, controlBytes);
  const controlWrite = await pushDocument(other, controlDigest, "control");
  if (!upload.complete || controlWrite.result.status !== SYNC_MUTATION_STATUSES.byKey.Applied ||
      (await other.documents.get(controlWrite.documentId)).contentMarkdown !== controlContent) {
    throw new Error("Token write control failed");
  }
  return other;
}

export async function observe(probe: () => Promise<unknown>) {
  try {
    return await probe();
  } catch (error) {
    // Never write raw HTTP bodies, tokens or user content to the release report.
    const kind = error instanceof Error ? error.name : "probe-error";
    const code = isInkadeApiError(error) ? error.code : kind;
    console.error("[release] Probe did not finish:", code);
    return { control: false, error: code };
  }
}
