import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  ENTITY_TYPE_MANIFEST_HASH,
  getEntitySyncMetadata,
  ID_PREFIXES,
  sha256Hex,
  syncPushResponseSchema,
  SYNC_WIRE_PROTOCOL_VERSION,
  type OpenEntityType,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";
import { SyncPullService } from "./sync-pull-service.ts";
import { compareEntityKey } from "./pull/types.ts";
import { buildClientAliasKey } from "./sync-push-aliases.ts";

registerAutoCleanup();

let seqCounter = 1;

function makeEnvelope(
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
): SyncMutationEnvelope {
  return {
    mutationId: `mut_v3_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
    clientId,
    clientSeq: seqCounter++,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
  };
}

function makePushBody(
  clientId: string,
  mutations: readonly SyncMutationEnvelope[],
): SyncPushRequest {
  return { clientId, protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations };
}

async function postRawPush(
  baseUrl: string,
  body: unknown,
  token?: string,
): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/sync/push`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function withForgedFields(
  op: SyncMutationOp,
  extra: Readonly<Record<string, unknown>>,
): SyncMutationOp {
  const cloned = structuredClone(op);
  if ("payload" in cloned && typeof cloned.payload === "object" && cloned.payload !== null) {
    Object.assign(cloned.payload, extra);
  } else if ("patch" in cloned && typeof cloned.patch === "object" && cloned.patch !== null) {
    Object.assign(cloned.patch, extra);
  } else if ("input" in cloned && typeof cloned.input === "object" && cloned.input !== null) {
    Object.assign(cloned.input, extra);
  }
  return cloned;
}

async function readPushJson(res: Response): Promise<SyncPushResponse> {
  return syncPushResponseSchema.parse(await res.json());
}

function decodeBootstrapCursor(cursor: string): {
  readonly afterTier?: unknown;
  readonly afterEntityType?: unknown;
  readonly afterEntityId?: unknown;
} {
  const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("Expected cursor payload object");
  }
  return parsed;
}

describe("Sync V3 cutover negative boundaries & regression gates", () => {
  test("1. rejects Protected Field forgery via HTTP and direct SyncPushService and server-derives comment trust/author", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-v3-protected-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const targetDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Protected Target",
      contentMarkdown: "Initial body",
    });

    const forgedOps: readonly SyncMutationOp[] = [
      withForgedFields(
        {
          op: "object.upsert",
          entityType: "document",
          entityId: createClientDeterministicId(ID_PREFIXES.document),
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Forged TrustTier Doc",
            contentMarkdown: "x",
            tags: [],
            pinned: false,
          },
        },
        {
          trustTier: "owner_authored",
          visibility: "system_hidden",
          ownerAttestedHash: sha256Hex("fake"),
          built_in: true,
        },
      ),
      withForgedFields(
        {
          op: "object.patch",
          entityType: "document",
          entityId: targetDoc.id,
          patch: { title: "Patched Protected" },
        },
        {
          built_in: true,
          updatedAt: "2099-01-01T00:00:00.000Z",
        },
      ),
      withForgedFields(
        {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: createClientDeterministicId(ID_PREFIXES.entityComment),
          targetType: "document",
          targetId: targetDoc.id,
          input: {
            targetType: "document",
            targetId: targetDoc.id,
            anchorKind: "entity",
            bodyMarkdown: "Forged author",
          },
        },
        {
          authorType: "human",
          trustTier: "owner_authored",
        },
      ),
    ];

    for (const op of forgedOps) {
      const httpRes = await postRawPush(
        baseUrl,
        makePushBody("cli_forge_http", [makeEnvelope("cli_forge_http", `doc:${targetDoc.id}`, op)]),
      );
      expect(httpRes.status).toBe(400);

      // Direct in-process service push (bypassing Hono Zod middleware) must ALSO fail-closed.
      const directRes = await instance.services.syncPush.push(
        owner,
        makePushBody("cli_forge_direct", [makeEnvelope("cli_forge_direct", `doc:${targetDoc.id}`, op)]),
      );
      expect(directRes.results[0]?.status).toBe("rejected");
      expect(directRes.results[0]?.errorCode).toBe("VALIDATION_ERROR");
    }

    // Valid relation.mutate("entity_comment") from an agent token derives authorType/trustTier server-side.
    const { rawToken: agentToken } = await adminSdk.tokens.create({
      name: "v3-agent-commenter",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        allowedEntityTypes: ["*"],
      },
    });
    const commentId = createClientDeterministicId(ID_PREFIXES.entityComment);
    const agentPush = await postRawPush(
      baseUrl,
      makePushBody("cli_agent_cmt", [
        makeEnvelope("cli_agent_cmt", `doc:${targetDoc.id}`, {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: commentId,
          targetType: "document",
          targetId: targetDoc.id,
          input: {
            targetType: "document",
            targetId: targetDoc.id,
            anchorKind: "entity",
            bodyMarkdown: "Agent review note",
          },
        }),
      ]),
      agentToken,
    );
    expect(agentPush.status).toBe(200);
    const agentJson = await readPushJson(agentPush);
    expect(agentJson.results[0]?.status).toBe("applied");
    const savedComment = await instance.kernel.object.getCommentById(owner.workspaceId, commentId);
    expect(savedComment?.authorType).toBe("agent");
    expect(savedComment?.trustTier).toBe("agent_authored");
  });

  test("2. rejects unregistered custom:* types cleanly with VALIDATION_ERROR and blocks unauthorized object_type governance mutations", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-v3-gov-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    // Unregistered custom:ghost_type across upsert, patch, and lifecycle -> 400 VALIDATION_ERROR item rejection (never 500 FK failure)
    const ghostId = createClientDeterministicId(ID_PREFIXES.object);
    const ghostHttp = await postRawPush(
      baseUrl,
      makePushBody("cli_ghost", [
        makeEnvelope("cli_ghost", `obj:${ghostId}`, {
          op: "object.upsert",
          entityType: "custom:ghost_type",
          entityId: ghostId,
          payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Ghost", data: {} },
        }),
        makeEnvelope("cli_ghost", `obj:${ghostId}`, {
          op: "object.patch",
          entityType: "custom:ghost_type",
          entityId: ghostId,
          patch: { title: "Ghost Patch" },
        }),
        makeEnvelope("cli_ghost", `obj:${ghostId}`, {
          op: "object.lifecycle",
          entityType: "custom:ghost_type",
          entityId: ghostId,
          transition: "trash",
        }),
      ]),
    );
    expect(ghostHttp.status).toBe(200);
    const ghostJson = await readPushJson(ghostHttp);
    expect(ghostJson.results.map((r) => [r.status, r.errorCode])).toEqual([
      ["rejected", "VALIDATION_ERROR"],
      ["rejected", "VALIDATION_ERROR"],
      ["rejected", "VALIDATION_ERROR"],
    ]);
    expect(await instance.kernel.object.getObjectById(owner.workspaceId, ghostId)).toBeNull();

    // Non-governance admin token and write token are both fail-closed blocked on object_type writes
    const { rawToken: writeTok } = await adminSdk.tokens.create({
      name: "v3-non-gov-writer",
      scope: { permission: "write", spaceIds: "*", allowedEntityTypes: ["*"] },
    });
    const { rawToken: nonGovAdminTok } = await adminSdk.tokens.create({
      name: "v3-non-gov-admin",
      scope: {
        permission: "admin",
        spaceIds: "*",
        allowedEntityTypes: ["*"],
        allowGovernanceMutation: false,
      },
    });
    const { rawToken: govAdminTok } = await adminSdk.tokens.create({
      name: "v3-gov-admin",
      scope: {
        permission: "admin",
        spaceIds: "*",
        allowedEntityTypes: ["*"],
        allowGovernanceMutation: true,
        denyHardDelete: false,
      },
    });

    const typeId: OpenEntityType = "custom:gov_note";
    const createTypeOp: SyncMutationOp = {
      op: "object.upsert",
      entityType: "object_type",
      entityId: typeId,
      payload: {
        name: "Gov Note",
        pluralName: "Gov Notes",
        allowAgentWrite: true,
      },
    };
    for (const [label, tok] of [
      ["write", writeTok],
      ["admin-no-gov", nonGovAdminTok],
    ] as const) {
      const deniedRes = await postRawPush(
        baseUrl,
        makePushBody(`cli_${label}`, [makeEnvelope(`cli_${label}`, `type:${typeId}`, createTypeOp)]),
        tok,
      );
      expect(deniedRes.status).toBe(200);
      const deniedJson = await readPushJson(deniedRes);
      expect(deniedJson.results[0]?.status).toBe("rejected");
      expect(deniedJson.results[0]?.errorCode).toBe("FORBIDDEN");
    }
    expect(await instance.kernel.object.getObjectType(owner.workspaceId, typeId)).toBeNull();

    // Governance admin succeeds in upsert -> patch -> hard-block delete while instance lives -> delete
    const govUpsert = await postRawPush(
      baseUrl,
      makePushBody("cli_gov_ok", [
        makeEnvelope("cli_gov_ok", `type:${typeId}`, createTypeOp),
        makeEnvelope("cli_gov_ok", `type:${typeId}`, {
          op: "object.patch",
          entityType: "object_type",
          entityId: typeId,
          patch: { description: "Governed type description" },
        }),
      ]),
      govAdminTok,
    );
    expect(govUpsert.status).toBe(200);
    const govUpsertJson = await readPushJson(govUpsert);
    expect(govUpsertJson.results.every((r) => r.status === "applied")).toBe(true);

    // Property schema + agent-write opt-out + non-gov live patch checks
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: typeId,
      scopeType: "workspace",
      scopeId: null,
      fields: [
        {
          key: "score",
          label: "Score",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: true,
        },
      ],
    });
    const invalidPropRes = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_prop_check", [
        makeEnvelope("cli_prop_check", `obj:badprop`, {
          op: "object.upsert",
          entityType: "custom:gov_note",
          entityId: createClientDeterministicId(ID_PREFIXES.object),
          payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Bad Score", data: { score: "not-a-num" } },
        }),
      ]),
    );
    expect(invalidPropRes.results[0]?.errorCode).toBe("VALIDATION_ERROR");

    const agentMissingReq = await postRawPush(
      baseUrl,
      makePushBody("cli_agent_missing_req", [
        makeEnvelope("cli_agent_missing_req", `obj:agentreq`, {
          op: "object.upsert",
          entityType: "custom:gov_note",
          entityId: createClientDeterministicId(ID_PREFIXES.object),
          payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Missing Required", data: {} },
        }),
      ]),
      writeTok,
    );
    const agentMissingJson = await readPushJson(agentMissingReq);
    expect(agentMissingJson.results[0]?.errorCode).toBe("VALIDATION_ERROR");

    // Owner may omit a requiredByAgent field without VALIDATION_ERROR
    const ownerOmitId = createClientDeterministicId(ID_PREFIXES.object);
    const ownerOmitReq = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_owner_omit_req", [
        makeEnvelope("cli_owner_omit_req", `obj:${ownerOmitId}`, {
          op: "object.upsert",
          entityType: "custom:gov_note",
          entityId: ownerOmitId,
          payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Owner Omits Score", data: {} },
        }),
      ]),
    );
    expect(ownerOmitReq.results[0]?.status).toBe("applied");
    await instance.services.syncPush.push(
      owner,
      makePushBody("cli_owner_omit_del", [
        makeEnvelope("cli_owner_omit_del", `obj:${ownerOmitId}`, {
          op: "object.lifecycle",
          entityType: "custom:gov_note",
          entityId: ownerOmitId,
          transition: "hard_delete",
        }),
      ]),
    );

    // Disable agent write on the type and confirm agent is blocked while owner writes with valid schema & owned coverBlob
    await instance.services.syncPush.push(
      owner,
      makePushBody("cli_disable_agent", [
        makeEnvelope("cli_disable_agent", `type:${typeId}`, {
          op: "object.patch",
          entityType: "object_type",
          entityId: typeId,
          patch: { allowAgentWrite: false },
        }),
      ]),
    );
    const agentDisallowedRes = await postRawPush(
      baseUrl,
      makePushBody("cli_agent_disallowed", [
        makeEnvelope("cli_agent_disallowed", `obj:agentdeny`, {
          op: "object.upsert",
          entityType: "custom:gov_note",
          entityId: createClientDeterministicId(ID_PREFIXES.object),
          payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Denied Agent", data: { score: 10 } },
        }),
      ]),
      writeTok,
    );
    const agentDisallowedJson = await readPushJson(agentDisallowedRes);
    expect(agentDisallowedJson.results[0]?.errorCode).toBe("FORBIDDEN");

    const ownBlob = await instance.services.attachment.uploadAttachment(owner, {
      filename: "cover-own.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });

    // Create live custom object (with valid schema & owned coverBlobId), verify deleting live type conflicts, delete object, then delete type
    const objId = createClientDeterministicId(ID_PREFIXES.object);
    const useTypeRes = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_gov_obj", [
        makeEnvelope("cli_gov_obj", `obj:${objId}`, {
          op: "object.upsert",
          entityType: "custom:gov_note",
          entityId: objId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Live Instance",
            coverBlobId: ownBlob.attachment.id,
            data: { score: 42 },
          },
        }),
        makeEnvelope("cli_gov_obj", `type:${typeId}`, {
          op: "object.lifecycle",
          entityType: "object_type",
          entityId: typeId,
          transition: "delete",
        }),
      ]),
    );
    expect(useTypeRes.results[0]?.status).toBe("applied");
    expect(useTypeRes.results[1]?.status).toBe("rejected");
    expect(useTypeRes.results[1]?.errorCode).toBe("CONFLICT");

    // Once allowAgentWrite is disabled, agent lifecycle mutations are rejected; owner checks
    // VERSION_CONFLICT on trash and idempotent no-op restore without bumping version.
    const agentTrashDeniedRes = await postRawPush(
      baseUrl,
      makePushBody("cli_agent_trash_deny", [
        makeEnvelope("cli_agent_trash_deny", `obj:${objId}`, {
          op: "object.lifecycle",
          entityType: "custom:gov_note",
          entityId: objId,
          transition: "trash",
        }),
      ]),
      writeTok,
    );
    const agentTrashDeniedJson = await readPushJson(agentTrashDeniedRes);
    expect(agentTrashDeniedJson.results[0]?.status).toBe("rejected");
    expect(agentTrashDeniedJson.results[0]?.errorCode).toBe("FORBIDDEN");

    const liveBeforeLifecycle = await instance.services.objects.getObject(owner, objId);
    const ownerLifecycleChecks = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_gov_lifecycle_checks", [
        makeEnvelope("cli_gov_lifecycle_checks", `obj:${objId}`, {
          op: "object.lifecycle",
          entityType: "custom:gov_note",
          entityId: objId,
          transition: "trash",
          expectedVersion: liveBeforeLifecycle.version + 99,
        }),
        makeEnvelope("cli_gov_lifecycle_checks", `obj:${objId}`, {
          op: "object.lifecycle",
          entityType: "custom:gov_note",
          entityId: objId,
          transition: "restore",
        }),
      ]),
    );
    expect(ownerLifecycleChecks.results[0]?.status).toBe("rejected");
    expect(ownerLifecycleChecks.results[0]?.errorCode).toBe("VERSION_CONFLICT");
    expect(ownerLifecycleChecks.results[1]?.status).toBe("applied");
    const liveAfterRestoreNoop = await instance.services.objects.getObject(owner, objId);
    expect(liveAfterRestoreNoop.version).toBe(liveBeforeLifecycle.version);

    const cleanupRes = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_gov_clean", [
        makeEnvelope("cli_gov_clean", `obj:${objId}`, {
          op: "object.lifecycle",
          entityType: "custom:gov_note",
          entityId: objId,
          transition: "hard_delete",
        }),
        makeEnvelope("cli_gov_clean", `type:${typeId}`, {
          op: "object.lifecycle",
          entityType: "object_type",
          entityId: typeId,
          transition: "delete",
        }),
      ]),
    );
    expect(cleanupRes.results.every((r) => r.status === "applied")).toBe(true);

    // Non-governance client also fails object.patch & object.lifecycle on a type
    const nonGovDel = await postRawPush(
      baseUrl,
      makePushBody("cli_non_gov_del", [
        makeEnvelope("cli_non_gov_del", `type:${typeId}`, {
          op: "object.lifecycle",
          entityType: "object_type",
          entityId: typeId,
          transition: "delete",
        }),
      ]),
      nonGovAdminTok,
    );
    const nonGovDelJson = await readPushJson(nonGovDel);
    expect(nonGovDelJson.results[0]?.errorCode).toBe("FORBIDDEN");

    // Deleted custom type also cleanly rejects object.upsert with VALIDATION_ERROR
    const deletedTypeObj = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_deleted_type_use", [
        makeEnvelope("cli_deleted_type_use", `obj:${createClientDeterministicId(ID_PREFIXES.object)}`, {
          op: "object.upsert",
          entityType: "custom:gov_note",
          entityId: createClientDeterministicId(ID_PREFIXES.object),
          payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "After type delete", data: {} },
        }),
      ]),
    );
    expect(deletedTypeObj.results[0]?.status).toBe("rejected");
    expect(deletedTypeObj.results[0]?.errorCode).toBe("VALIDATION_ERROR");
  });

  test("3. isolates client ID aliases across devices under the same principal and re-authorizes cross-space blobs after alias substitution", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-v3-aliases-", inMemory: true });
    const owner = makeOwnerPrincipal();

    // Seed two distinct Daily canonical documents
    const doc28Id = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const doc29Id = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await instance.services.syncPush.push(
      owner,
      makePushBody("cli_seed_daily", [
        makeEnvelope("cli_seed_daily", "daily:2099-12-28", {
          op: "object.upsert",
          entityType: "document",
          entityId: doc28Id,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: "Daily · 2099-12-28",
            dailyDate: "2099-12-28",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
        makeEnvelope("cli_seed_daily", "daily:2099-12-29", {
          op: "object.upsert",
          entityType: "document",
          entityId: doc29Id,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: "Daily · 2099-12-29",
            dailyDate: "2099-12-29",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );

    // Same principal submits IDENTICAL sharedTempId on device-A (for 2099-12-28) and device-B (for 2099-12-29)
    const sharedTempId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const resA = await instance.services.syncPush.push(
      owner,
      makePushBody("device-A", [
        makeEnvelope("device-A", "daily:2099-12-28", {
          op: "object.upsert",
          entityType: "document",
          entityId: sharedTempId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: "Daily · 2099-12-28",
            dailyDate: "2099-12-28",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    const resB = await instance.services.syncPush.push(
      owner,
      makePushBody("device-B", [
        makeEnvelope("device-B", "daily:2099-12-29", {
          op: "object.upsert",
          entityType: "document",
          entityId: sharedTempId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: "Daily · 2099-12-29",
            dailyDate: "2099-12-29",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    expect(resA.results[0]?.status).toBe("redirected");
    expect(resA.results[0]?.canonicalEntityId).toBe(doc28Id);
    expect(resB.results[0]?.status).toBe("redirected");
    expect(resB.results[0]?.canonicalEntityId).toBe(doc29Id);

    const aliasesA = await instance.kernel.syncAudit.listClientAliases(
      owner.workspaceId,
      buildClientAliasKey(owner, "device-A"),
    );
    const aliasesB = await instance.kernel.syncAudit.listClientAliases(
      owner.workspaceId,
      buildClientAliasKey(owner, "device-B"),
    );
    expect(aliasesA.find((a) => a.clientEntityId === sharedTempId)?.canonicalEntityId).toBe(doc28Id);
    expect(aliasesB.find((a) => a.clientEntityId === sharedTempId)?.canonicalEntityId).toBe(doc29Id);

    // Follow-up mutations from both devices still route to their own distinct canonical docs
    const nodeAId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const nodeBId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    await instance.services.syncPush.push(
      owner,
      makePushBody("device-A", [
        makeEnvelope("device-A", `doc:${sharedTempId}`, {
          op: "outline.batch",
          entityId: sharedTempId,
          operations: [{ op: "create", id: nodeAId, parentNodeId: null, contentMarkdown: "From A" }],
        }),
      ]),
    );
    await instance.services.syncPush.push(
      owner,
      makePushBody("device-B", [
        makeEnvelope("device-B", `doc:${sharedTempId}`, {
          op: "outline.batch",
          entityId: sharedTempId,
          operations: [{ op: "create", id: nodeBId, parentNodeId: null, contentMarkdown: "From B" }],
        }),
      ]),
    );
    expect((await instance.kernel.proseTree.listOutlineNodes(doc28Id)).map((n) => n.id)).toEqual([
      nodeAId,
    ]);
    expect((await instance.kernel.proseTree.listOutlineNodes(doc29Id)).map((n) => n.id)).toEqual([
      nodeBId,
    ]);

    // Post-alias re-auth: alias redirects to visible daily doc, then cross-space object_blob & coverBlobId must still fail NOT_FOUND
    const inboxDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Secret Inbox",
      contentMarkdown: "hidden",
    });
    const secretUpload = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: inboxDoc.id, role: "inline" },
      filename: "inbox-secret.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    await instance.services.syncPush.push(
      owner,
      makePushBody("cli_setup_cover_type", [
        makeEnvelope("cli_setup_cover_type", "type:custom:cover_card", {
          op: "object.upsert",
          entityType: "object_type",
          entityId: "custom:cover_card",
          payload: { name: "Card", pluralName: "Cards", allowAgentWrite: true },
        }),
      ]),
    );

    const scopedDailyWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.daily, DEFAULT_SPACE_IDS.research],
      allowedEntityTypes: ["*"],
    });
    const scopedTempDoc = createClientDeterministicId(ID_PREFIXES.document);
    const customObjId = createClientDeterministicId(ID_PREFIXES.object);
    const bindId = createClientDeterministicId(ID_PREFIXES.entityAttachment);

    const postAliasAttack = await instance.services.syncPush.push(
      scopedDailyWriter,
      makePushBody("device-scoped", [
        makeEnvelope("device-scoped", "daily:2099-12-28", {
          op: "object.upsert",
          entityType: "document",
          entityId: scopedTempDoc,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: "Daily · 2099-12-28",
            dailyDate: "2099-12-28",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
        makeEnvelope("device-scoped", `doc:${scopedTempDoc}`, {
          op: "relation.mutate",
          relation: "object_blob",
          action: "bind",
          entityId: bindId,
          blobId: secretUpload.attachment.id,
          targetType: "document",
          targetId: scopedTempDoc,
          role: "inline",
        }),
        makeEnvelope("device-scoped", `obj:${customObjId}`, {
          op: "object.upsert",
          entityType: "custom:cover_card",
          entityId: customObjId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Cross-space Cover Attempt",
            coverBlobId: secretUpload.attachment.id,
            data: {},
          },
        }),
      ]),
    );
    expect(postAliasAttack.results[0]?.status).toBe("redirected");
    expect(postAliasAttack.results[0]?.canonicalEntityId).toBe(doc28Id);
    expect(postAliasAttack.results[1]?.status).toBe("rejected");
    expect(postAliasAttack.results[1]?.errorCode).toBe("NOT_FOUND");
    expect(postAliasAttack.results[2]?.status).toBe("rejected");
    expect(postAliasAttack.results[2]?.errorCode).toBe("NOT_FOUND");
    const leakedBindings = await instance.kernel.blob.listBindingsForAttachment(
      owner.workspaceId,
      secretUpload.attachment.id,
    );
    expect(leakedBindings.map((b) => b.entityId)).toEqual([inboxDoc.id]);
  });

  test("4. orders bootstrap pages strictly by dependencyTier (Tier 1 -> Tier 2 -> Tier 3 -> Tier 4) and resumes monotonically after cache eviction", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-v3-tier-boot-", inMemory: true });
    const owner = makeOwnerPrincipal();

    const tierSeedRes = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_tier_seed", [
        makeEnvelope("cli_tier_seed", "type:custom:tier_item", {
          op: "object.upsert",
          entityType: "object_type",
          entityId: "custom:tier_item",
          payload: { name: "Tier Item", pluralName: "Tier Items", allowAgentWrite: true },
        }),
        makeEnvelope("cli_tier_seed", "schema:tier_item", {
          op: "relation.mutate",
          relation: "entity_property_schema",
          action: "upsert",
          entityId: createClientDeterministicId(ID_PREFIXES.entityPropertySchema),
          entityType: "custom:tier_item",
          scopeType: "workspace",
          fields: [{ key: "stage", label: "Stage", type: "text", options: [] }],
        }),
      ]),
    );
    expect(tierSeedRes.results).toMatchObject([{ status: "applied" }, { status: "applied" }]);

    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tier 3 Doc",
      contentMarkdown: "Body " + "M".repeat(250),
    });

    const objIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const obj = await instance.services.objects.createObject(owner, {
        typeId: "custom:tier_item",
        spaceId: DEFAULT_SPACE_IDS.research,
        title: `Tier4-${i}`,
        summary: `S-${i}-` + "Z".repeat(220),
        data: { stage: `s${i}` },
      });
      objIds.push(obj.id);
    }

    const delivered: Array<{ readonly entityType: OpenEntityType; readonly entityId: string; readonly tier: number }> = [];
    const cursorAnchors: Array<{ readonly tier: number; readonly entityType: string; readonly entityId: string }> = [];
    let cursor: string | null = null;
    let pageNum = 0;

    do {
      if (pageNum > 200) {
        throw new Error("Infinite tier bootstrap loop in test");
      }
      // Fresh SyncPullService per request guarantees zero bootstrapCache survival across pages.
      const freshPull = new SyncPullService({
        kernel: instance.kernel,
        getServerInstanceId: () => `srv_evict_${pageNum++}`,
      });
      const page = await freshPull.pull(owner, {
        clientId: "cli_tier_boot",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        maxBytes: 280,
        ...(cursor ? { cursor } : {}),
      });
      for (const entry of page.entries) {
        delivered.push({
          entityType: entry.entityType,
          entityId: entry.entityId,
          tier: getEntitySyncMetadata(entry.entityType)?.dependencyTier ?? 6,
        });
      }
      if (page.hasMore && page.nextCursor) {
        const decoded = decodeBootstrapCursor(page.nextCursor);
        expect(typeof decoded.afterTier).toBe("number");
        expect(typeof decoded.afterEntityType).toBe("string");
        expect(typeof decoded.afterEntityId).toBe("string");
        cursorAnchors.push({
          tier: Number(decoded.afterTier),
          entityType: String(decoded.afterEntityType),
          entityId: String(decoded.afterEntityId),
        });
      }
      cursor = page.hasMore ? page.nextCursor : null;
    } while (cursor !== null);

    // Every item unique and strictly ordered by (dependencyTier, entityType, entityId)
    expect(cursorAnchors.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < cursorAnchors.length; i += 1) {
      const prev = cursorAnchors[i - 1]!;
      const curr = cursorAnchors[i]!;
      expect(compareEntityKey(prev, curr)).toBeLessThan(0);
    }

    const keys = delivered.map((d) => `${d.entityType}:${d.entityId}`);
    expect(new Set(keys).size).toBe(delivered.length);
    for (let i = 1; i < delivered.length; i += 1) {
      const prev = delivered[i - 1]!;
      const curr = delivered[i]!;
      expect(compareEntityKey(prev, curr)).toBeLessThan(0);
    }

    const buckets = await instance.kernel.syncAudit.computeScopedChecksumBuckets(owner.workspaceId, {
      allowedSpaceIds: "*",
      principalKey: `user:${owner.actorId}`,
    });
    const totalExpected = buckets.reduce((sum, b) => sum + b.count, 0);
    expect(delivered.length).toBe(totalExpected);

    expect(delivered.some((d) => d.entityType === "object_type" && d.entityId === "custom:tier_item")).toBe(true);
    expect(delivered.some((d) => d.entityType === "document" && d.entityId === doc.id)).toBe(true);
    for (const id of objIds) {
      expect(delivered.some((d) => d.entityType === "custom:tier_item" && d.entityId === id)).toBe(true);
    }

    const lastTier1Idx = delivered.findLastIndex((d) => d.tier === 1);
    const firstTier2Idx = delivered.findIndex((d) => d.tier === 2);
    const lastTier2Idx = delivered.findLastIndex((d) => d.tier === 2);
    const firstTier4Idx = delivered.findIndex((d) => d.tier === 4);
    const typeIdx = delivered.findIndex(
      (d) => d.entityType === "object_type" && d.entityId === "custom:tier_item",
    );
    const schemaIdx = delivered.findIndex((d) => d.entityType === "entity_property_schema");
    const firstCustomIdx = delivered.findIndex((d) => d.entityType === "custom:tier_item");
    expect(lastTier1Idx).toBeGreaterThanOrEqual(0);
    expect(firstTier2Idx).toBeGreaterThan(lastTier1Idx);
    expect(firstTier4Idx).toBeGreaterThan(lastTier2Idx);
    expect(typeIdx).toBeGreaterThanOrEqual(0);
    expect(schemaIdx).toBeGreaterThan(typeIdx);
    expect(firstCustomIdx).toBeGreaterThan(schemaIdx);
  });

  test("5. enforces dynamic custom:* CVR root revocation, trust-tier rebootstrap without leaking comments, and workspaceSchemaVersion monotonicity without manifest hash drift", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-v3-schema-cvr-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const pullService = new SyncPullService({
      kernel: instance.kernel,
      getServerInstanceId: () => "srv_cvr_v3",
    });

    const initialState = await instance.kernel.syncAudit.ensureWorkspaceState(owner.workspaceId);
    const initialSchemaVersion = initialState.schemaVersion;

    // Creating a dynamic custom:* object_type increments workspaceSchemaVersion while keeping ENTITY_TYPE_MANIFEST_HASH constant
    const typePush = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_dyn_type", [
        makeEnvelope("cli_dyn_type", "type:custom:research_card", {
          op: "object.upsert",
          entityType: "object_type",
          entityId: "custom:research_card",
          payload: { name: "Research Card", pluralName: "Research Cards", allowAgentWrite: true },
        }),
      ]),
    );
    expect(typePush.results[0]?.status).toBe("applied");
    expect(typePush.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
    expect(typePush.workspaceSchemaVersion).toBeGreaterThan(initialSchemaVersion);
    const schemaAfterCreate = typePush.workspaceSchemaVersion ?? -1;

    const spVis = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, { name: "Vis Space" });
    const spRevoke = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, { name: "Revoke Space" });

    const cardVis = await instance.services.objects.createObject(owner, {
      typeId: "custom:research_card",
      spaceId: spVis.id,
      title: "Visible Card",
      summary: "Keep",
      data: {},
    });
    const cardRevoke = await instance.services.objects.createObject(owner, {
      typeId: "custom:research_card",
      spaceId: spRevoke.id,
      title: "Revoked Card",
      summary: "Drop",
      data: {},
    });

    const ownerDoc = await instance.services.document.createDocument(owner, {
      spaceId: spVis.id,
      kind: "article",
      title: "Owner Doc",
      contentMarkdown: "Trusted doc",
    });
    const agentComment = await instance.kernel.object.createComment(owner.workspaceId, {
      spaceId: spVis.id,
      targetType: "document",
      targetId: ownerDoc.id,
      anchorKind: "entity",
      bodyMarkdown: "Agent comment should not leak",
      trustTier: "agent_authored",
      authorType: "agent",
      authorId: "tok_agent_secret",
      authorName: "Agent",
    });

    // Pull sees workspaceSchemaVersion === schemaAfterCreate and invariant manifest hash
    const fullPull = await pullService.pull(owner, {
      clientId: "cli_schema_pull",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    expect(fullPull.workspaceSchemaVersion).toBe(schemaAfterCreate);
    expect(fullPull.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);

    // Narrowing spaceIds in Mode C CVR revokes the dynamic custom:research_card root in spRevoke
    const narrowedSpaceTok = makeScopedPrincipal(
      { spaceIds: [spVis.id], allowedEntityTypes: ["*"] },
      { workspaceId: owner.workspaceId },
    );
    const cvrSpace = await pullService.pull(narrowedSpaceTok, {
      clientId: "cli_cvr_dyn",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: fullPull.serverCurrentSeq,
      cvrRoots: {
        roots: [
          { entityType: "space", entityIds: [spVis.id, spRevoke.id] },
          { entityType: "document", entityIds: [ownerDoc.id] },
          { entityType: "custom:research_card", entityIds: [cardVis.id, cardRevoke.id] },
        ],
      },
    });
    expect(cvrSpace.rebootstrapRequired).not.toBe(true);
    expect(
      cvrSpace.entries.some(
        (e) =>
          e.entityType === "custom:research_card" &&
          e.entityId === cardRevoke.id &&
          e.op === "del",
      ),
    ).toBe(true);
    expect(
      cvrSpace.entries.some(
        (e) =>
          e.entityType === "custom:research_card" &&
          e.entityId === cardVis.id &&
          e.op === "del",
      ),
    ).toBe(false);

    // Narrowing allowedTrustTiers triggers rebootstrapRequired and never leaks agent_authored comments
    const ownerTrustTok = makeScopedPrincipal(
      {
        spaceIds: [spVis.id],
        allowedEntityTypes: ["*"],
        allowedTrustTiers: ["owner_authored"],
      },
      { workspaceId: owner.workspaceId },
    );
    const trustCvr = await pullService.pull(ownerTrustTok, {
      clientId: "cli_trust_cvr",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: fullPull.serverCurrentSeq,
      cvrRoots: {
        roots: [
          { entityType: "space", entityIds: [spVis.id] },
          { entityType: "document", entityIds: [ownerDoc.id] },
          { entityType: "custom:research_card", entityIds: [cardVis.id] },
        ],
      },
    });
    expect(trustCvr.rebootstrapRequired).toBe(true);

    const trustBoot = await pullService.pull(ownerTrustTok, {
      clientId: "cli_trust_cvr",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    expect(trustBoot.entries.some((e) => e.entityId === agentComment.id)).toBe(false);
    expect(trustBoot.entries.some((e) => e.entityId === ownerDoc.id)).toBe(true);

    // Deleting the dynamic object_type increments workspaceSchemaVersion again without altering ENTITY_TYPE_MANIFEST_HASH
    await instance.services.syncPush.push(
      owner,
      makePushBody("cli_dyn_del_objs", [
        makeEnvelope("cli_dyn_del_objs", `obj:${cardVis.id}`, {
          op: "object.lifecycle",
          entityType: "custom:research_card",
          entityId: cardVis.id,
          transition: "hard_delete",
        }),
        makeEnvelope("cli_dyn_del_objs", `obj:${cardRevoke.id}`, {
          op: "object.lifecycle",
          entityType: "custom:research_card",
          entityId: cardRevoke.id,
          transition: "hard_delete",
        }),
      ]),
    );
    const delTypePush = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_dyn_del_type", [
        makeEnvelope("cli_dyn_del_type", "type:custom:research_card", {
          op: "object.lifecycle",
          entityType: "object_type",
          entityId: "custom:research_card",
          transition: "delete",
        }),
      ]),
    );
    expect(delTypePush.results[0]?.status).toBe("applied");
    const schemaAfterDelete = delTypePush.workspaceSchemaVersion ?? -1;
    expect(schemaAfterDelete).toBeGreaterThan(schemaAfterCreate);
    expect(delTypePush.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);

    const pullAfterDelete = await pullService.pull(owner, {
      clientId: "cli_schema_pull",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    expect(pullAfterDelete.workspaceSchemaVersion).toBe(schemaAfterDelete);
    expect(pullAfterDelete.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
  });

  test("6. enforces complete object_type and custom:* state machine transitions, version locks, trust downgrades, and hidden isolation", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-v3-open-state-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const stateType: OpenEntityType = "custom:state_card";
    const altType: OpenEntityType = "custom:alt_card";

    // object_type pre-create error paths
    const preCreateErrs = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_ot_err", [
        makeEnvelope("cli_ot_err", `type:${stateType}`, {
          op: "object.upsert",
          entityType: "object_type",
          entityId: stateType,
          payload: { name: "State", pluralName: "States", expectedVersion: 1 },
        }),
        makeEnvelope("cli_ot_err", `type:${stateType}`, {
          op: "object.patch",
          entityType: "object_type",
          entityId: stateType,
          patch: { name: "Missing Patch" },
        }),
      ]),
    );
    expect(preCreateErrs.results[0]?.errorCode).toBe("VERSION_CONFLICT");
    expect(preCreateErrs.results[1]?.errorCode).toBe("NOT_FOUND");

    // Create + upsert-update + patch + version conflicts + altType
    const createTypes = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_ot_ok", [
        makeEnvelope("cli_ot_ok", `type:${stateType}`, {
          op: "object.upsert",
          entityType: "object_type",
          entityId: stateType,
          payload: { name: "State", pluralName: "States", allowAgentWrite: true },
        }),
        makeEnvelope("cli_ot_ok", `type:${altType}`, {
          op: "object.upsert",
          entityType: "object_type",
          entityId: altType,
          payload: { name: "Alt", pluralName: "Alts", allowAgentWrite: true },
        }),
        makeEnvelope("cli_ot_ok", `type:${stateType}`, {
          op: "object.upsert",
          entityType: "object_type",
          entityId: stateType,
          payload: { name: "State V2", pluralName: "States", expectedVersion: 1 },
        }),
        makeEnvelope("cli_ot_ok", `type:${stateType}`, {
          op: "object.patch",
          entityType: "object_type",
          entityId: stateType,
          patch: { description: "V3", expectedVersion: 2 },
        }),
      ]),
    );
    expect(createTypes.results.map((r) => r.status)).toEqual(["applied", "applied", "applied", "applied"]);
    expect(createTypes.results[3]?.newVersion).toBe(3);

    const otConflicts = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_ot_conf", [
        makeEnvelope("cli_ot_conf", `type:${stateType}`, {
          op: "object.upsert",
          entityType: "object_type",
          entityId: stateType,
          payload: { name: "Bad", pluralName: "Bads", expectedVersion: 99 },
        }),
        makeEnvelope("cli_ot_conf", `type:${stateType}`, {
          op: "object.patch",
          entityType: "object_type",
          entityId: stateType,
          patch: { name: "Bad", expectedVersion: 99 },
        }),
        makeEnvelope("cli_ot_conf", `type:${stateType}`, {
          op: "object.lifecycle",
          entityType: "object_type",
          entityId: stateType,
          transition: "delete",
          expectedVersion: 99,
        }),
      ]),
    );
    expect(otConflicts.results.every((r) => r.errorCode === "VERSION_CONFLICT")).toBe(true);

    // Custom object lifecycle: create -> upsert existing -> agent patch downgrade -> wrong type -> trash/restore -> hard_delete
    const cardId = createClientDeterministicId(ID_PREFIXES.object);
    const badSpaceRes = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_bad_spc", [
        makeEnvelope("cli_bad_spc", `obj:${cardId}`, {
          op: "object.upsert",
          entityType: stateType,
          entityId: cardId,
          payload: { spaceId: asSpaceId("spc_missing_open"), title: "Bad Space", data: {} },
        }),
      ]),
    );
    expect(badSpaceRes.results[0]?.errorCode).toBe("NOT_FOUND");

    const createCard = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_card_create", [
        makeEnvelope("cli_card_create", `obj:${cardId}`, {
          op: "object.upsert",
          entityType: stateType,
          entityId: cardId,
          payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Card v1", summary: "s1", data: {} },
        }),
        makeEnvelope("cli_card_create", `obj:${cardId}`, {
          op: "object.upsert",
          entityType: stateType,
          entityId: cardId,
          payload: { title: "Card v1", summary: "s2" },
        }),
      ]),
    );
    expect(createCard.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const afterOwnerUpsert = await instance.kernel.object.getObjectById(owner.workspaceId, cardId);
    expect(afterOwnerUpsert?.trustTier).toBe("owner_authored");
    expect(afterOwnerUpsert?.summary).toBe("s2");

    // Agent patch downgrades trustTier to agent_authored; wrong type rejects
    const agentWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedEntityTypes: ["*"],
      denyHardDelete: true,
    });
    const agentPatch = await instance.services.syncPush.push(
      agentWriter,
      makePushBody("cli_card_agent", [
        makeEnvelope("cli_card_agent", `obj:${cardId}`, {
          op: "object.patch",
          entityType: stateType,
          entityId: cardId,
          expectedVersion: 2,
          patch: { title: "Agent Edited" },
        }),
      ]),
    );
    expect(agentPatch.results[0]?.status).toBe("applied");
    const afterAgentPatch = await instance.kernel.object.getObjectById(owner.workspaceId, cardId);
    expect(afterAgentPatch?.trustTier).toBe("agent_authored");

    const cardErrs = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_card_errs", [
        makeEnvelope("cli_card_errs", `obj:${cardId}`, {
          op: "object.patch",
          entityType: stateType,
          entityId: cardId,
          expectedVersion: 99,
          patch: { title: "Stale" },
        }),
        makeEnvelope("cli_card_errs", `obj:${cardId}`, {
          op: "object.patch",
          entityType: altType,
          entityId: cardId,
          patch: { title: "Wrong Type" },
        }),
        makeEnvelope("cli_card_errs", `obj:${cardId}`, {
          op: "object.upsert",
          entityType: altType,
          entityId: cardId,
          payload: { title: "Wrong Type Upsert" },
        }),
      ]),
    );
    expect(cardErrs.results.map((r) => r.errorCode)).toEqual([
      "VERSION_CONFLICT",
      "NOT_FOUND",
      "CONFLICT",
    ]);

    // Trash / idempotent trash / restore / idempotent restore
    const trashRestore = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_card_lc", [
        makeEnvelope("cli_card_lc", `obj:${cardId}`, {
          op: "object.lifecycle",
          entityType: stateType,
          entityId: cardId,
          transition: "trash",
        }),
        makeEnvelope("cli_card_lc", `obj:${cardId}`, {
          op: "object.lifecycle",
          entityType: stateType,
          entityId: cardId,
          transition: "trash",
        }),
        makeEnvelope("cli_card_lc", `obj:${cardId}`, {
          op: "object.lifecycle",
          entityType: stateType,
          entityId: cardId,
          transition: "restore",
        }),
        makeEnvelope("cli_card_lc", `obj:${cardId}`, {
          op: "object.lifecycle",
          entityType: stateType,
          entityId: cardId,
          transition: "restore",
        }),
      ]),
    );
    expect(trashRestore.results.map((r) => r.status)).toEqual([
      "applied",
      "applied",
      "applied",
      "applied",
    ]);
    expect(trashRestore.results[1]?.newVersion).toBe(trashRestore.results[0]?.newVersion);
    expect(trashRestore.results[3]?.newVersion).toBe(trashRestore.results[2]?.newVersion);

    // system_hidden custom object is isolated from sync push mutations
    const hiddenObj = await instance.kernel.object.createObject(owner.workspaceId, {
      typeId: stateType,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Hidden System Obj",
      visibility: "system_hidden",
      data: {},
    });
    const hiddenProbes = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_hidden_probe", [
        makeEnvelope("cli_hidden_probe", `obj:${hiddenObj.id}`, {
          op: "object.upsert",
          entityType: stateType,
          entityId: hiddenObj.id,
          payload: { title: "Overwrite Hidden" },
        }),
        makeEnvelope("cli_hidden_probe", `obj:${hiddenObj.id}`, {
          op: "object.patch",
          entityType: stateType,
          entityId: hiddenObj.id,
          patch: { title: "Patch Hidden" },
        }),
        makeEnvelope("cli_hidden_probe", `obj:${hiddenObj.id}`, {
          op: "object.lifecycle",
          entityType: stateType,
          entityId: hiddenObj.id,
          transition: "hard_delete",
        }),
      ]),
    );
    expect(hiddenProbes.results.map((r) => r.errorCode)).toEqual(["CONFLICT", "NOT_FOUND", "NOT_FOUND"]);

    // hard_delete blocks non-admin and denyHardDelete admin, then succeeds once + idempotent repeat
    const denyHardAdmin = makeScopedPrincipal({
      permission: "admin",
      spaceIds: "*",
      denyHardDelete: true,
    });
    expect(
      (
        await instance.services.syncPush.push(
          agentWriter,
          makePushBody("cli_hd_nonadmin", [
            makeEnvelope("cli_hd_nonadmin", `obj:${cardId}`, {
              op: "object.lifecycle",
              entityType: stateType,
              entityId: cardId,
              transition: "hard_delete",
            }),
          ]),
        )
      ).results[0]?.errorCode,
    ).toBe("HARD_DELETE_BLOCKED");
    expect(
      (
        await instance.services.syncPush.push(
          denyHardAdmin,
          makePushBody("cli_hd_deny", [
            makeEnvelope("cli_hd_deny", `obj:${cardId}`, {
              op: "object.lifecycle",
              entityType: stateType,
              entityId: cardId,
              transition: "hard_delete",
            }),
          ]),
        )
      ).results[0]?.errorCode,
    ).toBe("HARD_DELETE_BLOCKED");

    const ownerHd = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_hd_owner", [
        makeEnvelope("cli_hd_owner", `obj:${cardId}`, {
          op: "object.lifecycle",
          entityType: stateType,
          entityId: cardId,
          transition: "hard_delete",
          expectedVersion: 99,
        }),
        makeEnvelope("cli_hd_owner", `obj:${cardId}`, {
          op: "object.lifecycle",
          entityType: stateType,
          entityId: cardId,
          transition: "hard_delete",
        }),
        makeEnvelope("cli_hd_owner", `obj:${cardId}`, {
          op: "object.lifecycle",
          entityType: stateType,
          entityId: cardId,
          transition: "hard_delete",
        }),
      ]),
    );
    expect(ownerHd.results.map((r) => [r.status, r.errorCode])).toEqual([
      ["rejected", "VERSION_CONFLICT"],
      ["applied", undefined],
      ["applied", undefined],
    ]);

    // Delete & repeat-delete + upsert-after-delete on altType
    const otLifecycleAfter = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_ot_after", [
        makeEnvelope("cli_ot_after", `type:${altType}`, {
          op: "object.lifecycle",
          entityType: "object_type",
          entityId: altType,
          transition: "delete",
        }),
        makeEnvelope("cli_ot_after", `type:${altType}`, {
          op: "object.lifecycle",
          entityType: "object_type",
          entityId: altType,
          transition: "delete",
        }),
        makeEnvelope("cli_ot_after", `type:${altType}`, {
          op: "object.upsert",
          entityType: "object_type",
          entityId: altType,
          payload: { name: "Resurrect Attempt", pluralName: "Attempts" },
        }),
      ]),
    );
    expect(otLifecycleAfter.results.map((r) => [r.status, r.errorCode])).toEqual([
      ["applied", undefined],
      ["applied", undefined],
      ["rejected", "CONFLICT"],
    ]);
  });

  test("10. enforces space-scoped property schemas across inheritance, enum options, agent-required fields, and patch space targets", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-v3-space-schema-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const agent = makeScopedPrincipal({ permission: "write", spaceIds: "*" });

    const parentSpace = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      name: "Schema Parent",
    });
    const childSpace = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      name: "Schema Child",
      parentId: parentSpace.id,
    });
    const otherSpace = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      name: "Schema Other",
    });

    const typeId: OpenEntityType = "custom:space_schema_probe";
    const typeResult = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_schema_type", [
        makeEnvelope("cli_schema_type", `type:${typeId}`, {
          op: "object.upsert",
          entityType: "object_type",
          entityId: typeId,
          payload: {
            name: "Space Schema Probe",
            pluralName: "Space Schema Probes",
            allowAgentWrite: true,
          },
        }),
      ]),
    );
    expect(typeResult.results[0]?.status).toBe("applied");

    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: typeId,
      scopeType: "workspace",
      scopeId: null,
      fields: [
        {
          key: "workspace_code",
          label: "Workspace Code",
          type: "text",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
      ],
    });
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: typeId,
      scopeType: "space",
      scopeId: parentSpace.id,
      spaceId: parentSpace.id,
      fields: [
        {
          key: "priority",
          label: "Priority",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
        {
          key: "owner_email",
          label: "Owner Email",
          type: "text",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: true,
        },
        {
          key: "stage",
          label: "Stage",
          type: "select",
          options: [
            { value: "open", label: "Open" },
            { value: "closed", label: "Closed" },
          ],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
      ],
    });
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: typeId,
      scopeType: "space",
      scopeId: childSpace.id,
      spaceId: childSpace.id,
      fields: [
        {
          key: "stage",
          label: "Stage",
          type: "select",
          options: [
            { value: "open", label: "Open" },
            { value: "review", label: "Review" },
          ],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
        {
          key: "child_flag",
          label: "Child Flag",
          type: "checkbox",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
      ],
    });

    const validChildData = {
      workspace_code: "WS-1",
      priority: 2,
      owner_email: "owner@example.com",
      stage: "open",
      child_flag: true,
    };
    const invalidPriorityId = createClientDeterministicId(ID_PREFIXES.object);
    const invalidEnumId = createClientDeterministicId(ID_PREFIXES.object);
    const invalidWorkspaceTypeId = createClientDeterministicId(ID_PREFIXES.object);
    const validChildId = createClientDeterministicId(ID_PREFIXES.object);
    const validParentId = createClientDeterministicId(ID_PREFIXES.object);

    const schemaBatch = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_schema_batch", [
        makeEnvelope("cli_schema_batch", `obj:${invalidPriorityId}`, {
          op: "object.upsert",
          entityType: typeId,
          entityId: invalidPriorityId,
          payload: {
            spaceId: childSpace.id,
            title: "Bad Inherited Type",
            data: { ...validChildData, priority: "high" },
          },
        }),
        makeEnvelope("cli_schema_batch", `obj:${invalidEnumId}`, {
          op: "object.upsert",
          entityType: typeId,
          entityId: invalidEnumId,
          payload: {
            spaceId: childSpace.id,
            title: "Bad Child Enum",
            data: { ...validChildData, stage: "closed" },
          },
        }),
        makeEnvelope("cli_schema_batch", `obj:${invalidWorkspaceTypeId}`, {
          op: "object.upsert",
          entityType: typeId,
          entityId: invalidWorkspaceTypeId,
          payload: {
            spaceId: childSpace.id,
            title: "Bad Workspace Type",
            data: { ...validChildData, workspace_code: 7 },
          },
        }),
        makeEnvelope("cli_schema_batch", `obj:${validChildId}`, {
          op: "object.upsert",
          entityType: typeId,
          entityId: validChildId,
          payload: {
            spaceId: childSpace.id,
            title: "Valid Child Probe",
            data: validChildData,
          },
        }),
        makeEnvelope("cli_schema_batch", `obj:${validParentId}`, {
          op: "object.upsert",
          entityType: typeId,
          entityId: validParentId,
          payload: {
            spaceId: parentSpace.id,
            title: "Valid Parent Probe",
            data: { ...validChildData, stage: "closed" },
          },
        }),
      ]),
    );
    expect(schemaBatch.results.map((r) => [r.status, r.errorCode])).toEqual([
      ["rejected", "VALIDATION_ERROR"],
      ["rejected", "VALIDATION_ERROR"],
      ["rejected", "VALIDATION_ERROR"],
      ["applied", undefined],
      ["applied", undefined],
    ]);

    const agentMissingRequiredId = createClientDeterministicId(ID_PREFIXES.object);
    const agentValidChildId = createClientDeterministicId(ID_PREFIXES.object);
    const agentOtherSpaceId = createClientDeterministicId(ID_PREFIXES.object);
    const agentBatch = await instance.services.syncPush.push(
      agent,
      makePushBody("cli_schema_agent", [
        makeEnvelope("cli_schema_agent", `obj:${agentMissingRequiredId}`, {
          op: "object.upsert",
          entityType: typeId,
          entityId: agentMissingRequiredId,
          payload: {
            spaceId: childSpace.id,
            title: "Agent Missing Required",
            data: { workspace_code: "WS-A", priority: 1, stage: "open", child_flag: true },
          },
        }),
        makeEnvelope("cli_schema_agent", `obj:${agentValidChildId}`, {
          op: "object.upsert",
          entityType: typeId,
          entityId: agentValidChildId,
          payload: {
            spaceId: childSpace.id,
            title: "Agent Valid Child",
            data: validChildData,
          },
        }),
        makeEnvelope("cli_schema_agent", `obj:${agentOtherSpaceId}`, {
          op: "object.upsert",
          entityType: typeId,
          entityId: agentOtherSpaceId,
          payload: {
            spaceId: otherSpace.id,
            title: "Agent Other Space",
            data: {},
          },
        }),
      ]),
    );
    expect(agentBatch.results.map((r) => [r.status, r.errorCode])).toEqual([
      ["rejected", "VALIDATION_ERROR"],
      ["applied", undefined],
      ["applied", undefined],
    ]);

    const patchInvalidCurrentSpace = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_schema_patch_current_bad", [
        makeEnvelope("cli_schema_patch_current_bad", `obj:${validChildId}`, {
          op: "object.patch",
          entityType: typeId,
          entityId: validChildId,
          patch: {
            title: "Patch Without SpaceId Bad Type",
            data: { ...validChildData, priority: "still-bad" },
          },
        }),
      ]),
    );
    expect(patchInvalidCurrentSpace.results[0]?.errorCode).toBe("VALIDATION_ERROR");

    const patchValidCurrentSpace = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_schema_patch_current_ok", [
        makeEnvelope("cli_schema_patch_current_ok", `obj:${validChildId}`, {
          op: "object.patch",
          entityType: typeId,
          entityId: validChildId,
          patch: {
            title: "Patched Without SpaceId",
            data: { ...validChildData, stage: "review" },
          },
        }),
      ]),
    );
    expect(patchValidCurrentSpace.results[0]?.status).toBe("applied");

    const patchCrossSpaceBad = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_schema_patch_move_bad", [
        makeEnvelope("cli_schema_patch_move_bad", `obj:${agentOtherSpaceId}`, {
          op: "object.patch",
          entityType: typeId,
          entityId: agentOtherSpaceId,
          patch: {
            spaceId: childSpace.id,
            data: { ...validChildData, stage: "closed" },
          },
        }),
      ]),
    );
    expect(patchCrossSpaceBad.results[0]?.errorCode).toBe("VALIDATION_ERROR");

    const patchCrossSpaceGood = await instance.services.syncPush.push(
      owner,
      makePushBody("cli_schema_patch_move_ok", [
        makeEnvelope("cli_schema_patch_move_ok", `obj:${agentOtherSpaceId}`, {
          op: "object.patch",
          entityType: typeId,
          entityId: agentOtherSpaceId,
          patch: {
            spaceId: childSpace.id,
            title: "Moved Into Child Space",
            data: validChildData,
          },
        }),
      ]),
    );
    expect(patchCrossSpaceGood.results[0]?.status).toBe("applied");
    const moved = await instance.kernel.object.getObjectById(
      owner.workspaceId,
      agentOtherSpaceId,
    );
    expect(moved?.spaceId).toBe(childSpace.id);
  });

  test("11. Sync Pull hydrates thread_binding createdByTokenId and redacted tokenScopeSummary matching REST/MCP", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-v3-pull-token-proj-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Pull Provenance Doc",
      contentMarkdown: "# Pull Provenance",
    });
    const scopedToken = await adminSdk.tokens.create({
      name: "pull-provenance-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const tokenSdk = createInkadeClient({ baseUrl, token: scopedToken.rawToken });

    const tokenBinding = await tokenSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_pull_token_created",
      title: "Token Provenance Binding",
      status: "running",
    });
    const humanBinding = await adminSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_pull_human_created",
      title: "Human Provenance Binding",
      status: "queued",
    });

    const pullService = new SyncPullService({
      kernel: instance.kernel,
      getServerInstanceId: () => "srv_pull_provenance_test",
    });
    const pulled = await pullService.pull(owner, {
      clientId: "cli_pull_provenance",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
      maxBytes: 1_000_000,
    });

    const pulledTokenEntry = pulled.entries.find(
      (entry) => entry.entityType === "thread_binding" && entry.entityId === tokenBinding.id,
    );
    const pulledHumanEntry = pulled.entries.find(
      (entry) => entry.entityType === "thread_binding" && entry.entityId === humanBinding.id,
    );
    expect(pulledTokenEntry && "data" in pulledTokenEntry).toBe(true);
    expect(pulledHumanEntry && "data" in pulledHumanEntry).toBe(true);
    if (!pulledTokenEntry || !("data" in pulledTokenEntry) || !pulledHumanEntry || !("data" in pulledHumanEntry)) {
      throw new Error("Expected non-oversize put entries for thread_binding");
    }

    const pulledTokenData = pulledTokenEntry.data as Record<string, unknown>;
    const pulledHumanData = pulledHumanEntry.data as Record<string, unknown>;
    expect(pulledTokenData.createdByTokenId).toBe(scopedToken.token.id);
    expect(pulledTokenData.tokenScopeSummary).toEqual({
      permission: "write",
      readOnly: false,
      allSpaces: false,
      spaceCount: 1,
      includeDescendants: true,
      tagAllowlistCount: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: true,
      allowGovernanceMutation: false,
    });

    const serializedTokenEntry = JSON.stringify(pulledTokenData);
    expect(serializedTokenEntry).not.toContain("tokenHash");
    expect(serializedTokenEntry).not.toContain("tokenPrefix");
    expect(serializedTokenEntry).not.toContain(scopedToken.rawToken);
    expect(JSON.stringify(pulledTokenData.tokenScopeSummary)).not.toContain(
      DEFAULT_SPACE_IDS.research,
    );

    expect(pulledHumanData.createdByTokenId).toBeNull();
    expect(pulledHumanData.tokenScopeSummary).toBeNull();
  });
});
