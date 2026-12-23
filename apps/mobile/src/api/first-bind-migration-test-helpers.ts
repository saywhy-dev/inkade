import {
  asSpaceId, asWorkspaceId, isPlainRecord, safeDecodeUriComponent, AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES, ENTITY_TYPE_MANIFEST_HASH, SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MUTATION_STATUSES, SYNC_OP_NAMES, TOKEN_PERMISSIONS,
  type SyncMutationEnvelope, type SyncPushMutationResult,
} from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { join } from "node:path";
import { LocalVaultBlobStore, type LocalVaultFileSystem } from "../storage/local-vault-blobs.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { registerLocalVault } from "../storage/local-vault-registry.ts";
import {
  LocalVaultWriter,
  openLocalVaultStore,
  type LocalVaultStoreHandle,
} from "../storage/local-vault-store.ts";

export const SAMPLE_WHOAMI: WhoAmIScopeResponse = {
  workspaceId: asWorkspaceId("ws_mig_target"),
  principalKind: AUDIT_PRINCIPAL_KINDS.byKey.Token,
  tokenId: "tok_mig_1" as WhoAmIScopeResponse["tokenId"],
  tokenName: "Migration Token",
  userId: null,
  serverInstanceId: "srv_mig_1",
  scope: {
    permission: TOKEN_PERMISSIONS.byKey.Write,
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: false,
  },
  effectiveSummary: {
    permission: TOKEN_PERMISSIONS.byKey.Write,
    allowedSpaceIds: "*",
    includeDescendants: true,
    tagAllowlist: null,
    allowedEntityTypes: null,
    allowedTrustTiers: null,
    denyHardDelete: false,
  },
  visibleSpaces: [
    {
      id: asSpaceId("spc_1"),
      workspaceId: asWorkspaceId("ws_mig_target"),
      parentId: null,
      slug: "notes",
      name: "Notes",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    },
  ],
};

export function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export async function openTempVaultFixture(tmpDir: string) {
  const vaultId = createLocalVaultId();
  const { Database } = await import("bun:sqlite");
  const sqliteDb = new Database(join(tmpDir, "vault.db"));
  const migDb = new Database(join(tmpDir, "mig.db"));
  type SqlBindings = Parameters<ReturnType<typeof sqliteDb.prepare>["run"]>;
  const makeExecutor = (db: InstanceType<typeof Database>) => ({
    exec: (sql: string) => {
      db.exec(sql);
      return Promise.resolve();
    },
    run: (sql: string, params: readonly unknown[] = []) => {
      const res = db.prepare(sql).run(...(params as SqlBindings));
      return Promise.resolve({ changes: res.changes, lastInsertRowid: Number(res.lastInsertRowid) });
    },
    get: <T>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve((db.prepare(sql).get(...(params as SqlBindings)) as T | undefined) ?? null),
    all: <T>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve(db.prepare(sql).all(...(params as SqlBindings)) as T[]),
  });
  const memFiles = new Map<string, Uint8Array>();
  const blobFs: LocalVaultFileSystem = {
    ensureDir: () => Promise.resolve(),
    writeBytes: (p, b) => {
      memFiles.set(p, new Uint8Array(b));
      return Promise.resolve();
    },
    readBytes: (p) => Promise.resolve(memFiles.get(p) ?? null),
    getSize: (p) => Promise.resolve(memFiles.get(p)?.byteLength ?? null),
    exists: (p) => Promise.resolve(memFiles.has(p)),
    rename: (from, to) => {
      const data = memFiles.get(from);
      if (data) {
        memFiles.set(to, data);
        memFiles.delete(from);
      }
      return Promise.resolve();
    },
    deleteFile: (p) => {
      memFiles.delete(p);
      return Promise.resolve();
    },
    listFiles: () => Promise.resolve([]),
  };
  const kv = new Map<string, string>();
  const readKey = (k: string) => kv.get(k) ?? null;
  const writeKey = (k: string, v: string) => {
    kv.set(k, v);
  };
  registerLocalVault(vaultId, { readKey, writeKey });
  const handle = await openLocalVaultStore(vaultId, { executor: makeExecutor(sqliteDb) });
  const writer = new LocalVaultWriter({ handle });
  const blobs = new LocalVaultBlobStore({ handle, fs: blobFs });
  const close = async () => {
    await handle.close();
    sqliteDb.close();
    migDb.close();
  };
  return { vaultId, sqliteDb, migDb, makeExecutor, kv, readKey, writeKey, handle, writer, blobs, close };
}

export async function patchStoredEntityData(
  handle: LocalVaultStoreHandle,
  entityType: string,
  entityId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const existing = await handle.stores.executor.get<{ readonly data_json?: string }>(
    "SELECT data_json FROM local_replica_entities WHERE entity_type = ? AND entity_id = ?",
    [entityType, entityId],
  );
  const base: Record<string, unknown> = {};
  if (existing?.data_json) {
    const parsed: unknown = JSON.parse(existing.data_json);
    if (isPlainRecord(parsed)) {
      for (const [key, value] of Object.entries(parsed)) base[key] = value;
    }
  }
  await handle.stores.executor.run(
    "UPDATE local_replica_entities SET data_json = ? WHERE entity_type = ? AND entity_id = ?",
    [JSON.stringify({ ...base, ...patch }), entityType, entityId],
  );
}

export interface SyncMockState {
  readonly entities: Map<string, { readonly entityType: string; readonly entityId: string; readonly data: Record<string, unknown> }>;
  readonly pushedOps: SyncMutationEnvelope[];
  readonly pushHeaders: Array<string | null>;
  readonly calls: string[];
  readonly boundAtts: Map<string, Set<string>>;
  readonly attestedDocIds: string[];
  readonly spacePatches: Array<{ readonly id: string; readonly body: Record<string, unknown> }>;
  readonly projectPatches: Array<{ readonly id: string; readonly body: Record<string, unknown> }>;
  readonly purgedIds: string[];
  readonly attachments: Map<string, Record<string, unknown>>;
  pullCalls: number;
}

export interface SyncMockOptions {
  readonly whoami?: WhoAmIScopeResponse | undefined;
  readonly preflight?: Record<string, unknown> | undefined;
  readonly workflowStates?: readonly Record<string, unknown>[] | undefined;
  readonly spaces?: readonly Record<string, unknown>[] | undefined;
  readonly initialRemoteEntities?: readonly { readonly entityType: string; readonly entityId: string; readonly data?: Record<string, unknown> | undefined }[] | undefined;
  readonly onPushMutation?: ((env: SyncMutationEnvelope, state: SyncMockState) => SyncPushMutationResult | null | undefined) | undefined;
  readonly onPull?: ((body: Record<string, unknown>, state: SyncMockState) => Response | null | undefined) | undefined;
  readonly onUploadAttachment?: ((body: Record<string, unknown>, idemp: string | null) => string) | undefined;
  readonly onRequest?: ((url: URL, method: string, body: Record<string, unknown> | null, state: SyncMockState) => Response | null | undefined) | undefined;
}

export const EMPTY_TARGET_PREFLIGHT = {
  workspaceId: "ws_mig_target",
  state: "truly_empty",
  pristineSeedDocuments: [],
  userDocumentCount: 0,
  userTaskCount: 0,
  userProjectCount: 0,
};

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

function emptyRecord(): Record<string, unknown> {
  return {};
}

function parseBodyRecord(init: RequestInit | undefined): Record<string, unknown> | null {
  if (typeof init?.body !== "string") return null;
  const parsed: unknown = JSON.parse(init.body);
  return isPlainRecord(parsed) ? parsed : null;
}

function handleMockAttachmentRoute(
  method: string,
  url: URL,
  body: Record<string, unknown> | null,
  idemp: string | null,
  opts: SyncMockOptions,
  state: SyncMockState,
): Response | null {
  if (url.pathname !== "/api/v1/attachments") return null;
  if (method === "POST") {
    const uploadBody = body ? body : emptyRecord();
    const remoteId = opts.onUploadAttachment
      ? opts.onUploadAttachment(uploadBody, idemp)
      : `att_rem_${state.attachments.size + 1}`;
    state.attachments.set(remoteId, { id: remoteId, ...uploadBody });
    return jsonResp({ attachment: { id: remoteId } }, 201);
  }
  if (method !== "GET") return null;
  const entityType = url.searchParams.get("entityType");
  const entityId = url.searchParams.get("entityId");
  if (entityType && entityId) {
    const existing = state.boundAtts.get(`${entityType}:${entityId}`);
    const ids = existing ? [...existing] : [];
    return jsonResp({ attachments: ids.map((id) => ({ id })) });
  }
  return jsonResp({ attachments: [...state.attachments.values()] });
}

function applyDefaultMockMutation(env: SyncMutationEnvelope, state: SyncMockState): SyncPushMutationResult {
  const op = env.op;
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
    const payload: Record<string, unknown> = isPlainRecord(op.payload) ? { ...op.payload } : emptyRecord();
    state.entities.set(`${op.entityType}:${op.entityId}`, { entityType: op.entityType, entityId: op.entityId, data: payload });
    if (Array.isArray(payload["referencedAttachmentIds"])) {
      const bk = `${op.entityType}:${op.entityId}`;
      const set = state.boundAtts.get(bk) ?? new Set<string>();
      for (const r of payload["referencedAttachmentIds"]) {
        if (typeof r === "string") set.add(r);
      }
      state.boundAtts.set(bk, set);
    }
    return { mutationId: env.mutationId, status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId };
  }
  if (op.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
    for (const sub of op.operations) {
      if (sub.op === "create" && sub.id) {
        state.entities.set(`${CORE_ENTITY_TYPES.byKey.OutlineNode}:${sub.id}`, {
          entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
          entityId: sub.id,
          data: { documentId: op.entityId, ...sub },
        });
      }
    }
    // Match real server returning document ID for outline.batch.
    return { mutationId: env.mutationId, status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId };
  }
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate && op.relation === CORE_ENTITY_TYPES.byKey.EntityLink && op.action === "create") {
    state.entities.set(`${CORE_ENTITY_TYPES.byKey.EntityLink}:${op.entityId}`, {
      entityType: CORE_ENTITY_TYPES.byKey.EntityLink,
      entityId: op.entityId,
      data: op.input,
    });
    return { mutationId: env.mutationId, status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId };
  }
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate && op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob && op.action === "bind") {
    const bk = `${op.targetType}:${op.targetId}`;
    const set = state.boundAtts.get(bk) ?? new Set<string>();
    set.add(op.blobId);
    state.boundAtts.set(bk, set);
    return { mutationId: env.mutationId, status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId };
  }
  const targetId = "entityId" in op ? op.entityId : env.mutationId;
  return { mutationId: env.mutationId, status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: targetId };
}

function handleMockSyncPull(body: Record<string, unknown> | null, opts: SyncMockOptions, state: SyncMockState): Response {
  state.pullCalls += 1;
  const pullBody = body ? body : emptyRecord();
  const customPull = opts.onPull?.(pullBody, state);
  if (customPull) return customPull;
  const entries = [...state.entities.values()].map((e, idx) => ({
    entityType: e.entityType, entityId: e.entityId, op: "put", syncSeq: idx + 1,
    scopeRootType: e.entityType, scopeRootId: e.entityId, data: e.data,
  }));
  return jsonResp({
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 1, serverInstanceId: "srv_mig_1", syncEpoch: "ep_mock",
    serverCurrentSeq: entries.length, bootstrapStartSeq: entries.length, scopeHash: "sc_mock",
    rebootstrapRequired: false, rebootstrapReason: null, entries, hasMore: false, nextCursor: null, appliedSeq: entries.length,
  });
}

function handleMockSyncPush(body: Record<string, unknown> | null, idemp: string | null, opts: SyncMockOptions, state: SyncMockState): Response {
  state.pushHeaders.push(idemp);
  const mutations = Array.isArray(body?.["mutations"]) ? (body["mutations"] as SyncMutationEnvelope[]) : [];
  const results: SyncPushMutationResult[] = [];
  for (const env of mutations) {
    state.pushedOps.push(env);
    const customRes = opts.onPushMutation?.(env, state);
    results.push(customRes ? customRes : applyDefaultMockMutation(env, state));
  }
  return jsonResp({
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 1, syncEpoch: "ep_mock", serverCurrentSeq: state.pushedOps.length, results,
  });
}

function pathSegment(pathname: string, index: number): string {
  const seg = pathname.split("/")[index];
  return seg ? safeDecodeUriComponent(seg) : "";
}

function handleMockMetadataRoute(method: string, url: URL, body: Record<string, unknown> | null, opts: SyncMockOptions, state: SyncMockState): Response | null {
  if (method === "GET" && url.pathname === "/api/v1/whoami") return jsonResp(opts.whoami ?? SAMPLE_WHOAMI);
  if (method === "GET" && url.pathname === "/api/v1/migration/target-preflight") return jsonResp(opts.preflight ?? EMPTY_TARGET_PREFLIGHT);
  if (method === "POST" && url.pathname === "/api/v1/migration/pristine-seeds/purge") {
    const ids = Array.isArray(body?.["documentIds"]) ? (body["documentIds"] as string[]) : [];
    state.purgedIds.push(...ids);
    return jsonResp({ purgedDocumentIds: ids });
  }
  if (method === "GET" && url.pathname === "/api/v1/workflow-states") {
    return jsonResp({
      states: opts.workflowStates ?? [
        { id: "wst_todo", name: "Todo", category: "unstarted", scopeType: "workspace", scopeId: null },
        { id: "wst_done", name: "Done", category: "completed", scopeType: "workspace", scopeId: null },
        { id: "wst_cancel", name: "Canceled", category: "canceled", scopeType: "workspace", scopeId: null },
      ],
    });
  }
  if (method === "GET" && url.pathname === "/api/v1/spaces") {
    const remoteSpaces = opts.spaces ?? [...state.entities.values()]
      .filter((e) => e.entityType === CORE_ENTITY_TYPES.byKey.Space)
      .map((e) => ({ id: e.entityId, slug: e.data["slug"] ?? e.entityId }));
    return jsonResp({ spaces: remoteSpaces });
  }
  if (method === "POST" && /^\/api\/v1\/documents\/[^/]+\/attest$/.test(url.pathname)) {
    const id = pathSegment(url.pathname, 4);
    state.attestedDocIds.push(id);
    return jsonResp({ document: { id } });
  }
  if (method === "PATCH" && url.pathname.startsWith("/api/v1/spaces/")) {
    const id = pathSegment(url.pathname, 4);
    state.spacePatches.push({ id, body: body ? body : emptyRecord() });
    return jsonResp({ space: { id } });
  }
  if (method === "PATCH" && url.pathname.startsWith("/api/v1/projects/")) {
    const id = pathSegment(url.pathname, 4);
    state.projectPatches.push({ id, body: body ? body : emptyRecord() });
    return jsonResp({ project: { id } });
  }
  if (method === "GET" && /^\/api\/v1\/documents\/[^/]+\/nodes$/.test(url.pathname)) {
    const docId = pathSegment(url.pathname, 4);
    const nodes = [...state.entities.values()]
      .filter((e) => e.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode && e.data["documentId"] === docId)
      .map((e) => ({ id: e.entityId, ...e.data }));
    return jsonResp({ nodes });
  }
  return null;
}

export function createSyncV4MockFetch(opts: SyncMockOptions = {}): {
  readonly fetchImpl: typeof globalThis.fetch;
  readonly state: SyncMockState;
} {
  const state: SyncMockState = {
    entities: new Map(), pushedOps: [], pushHeaders: [], calls: [], boundAtts: new Map(),
    attestedDocIds: [], spacePatches: [], projectPatches: [], purgedIds: [], attachments: new Map(), pullCalls: 0,
  };
  if (opts.initialRemoteEntities) {
    for (const e of opts.initialRemoteEntities) {
      state.entities.set(`${e.entityType}:${e.entityId}`, {
        entityType: e.entityType, entityId: e.entityId, data: e.data ? e.data : emptyRecord(),
      });
    }
  }
  const fetchImpl: typeof globalThis.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(resolveRequestUrl(input));
      const method = init?.method ?? "GET";
      const idemp = ((init?.headers ?? emptyRecord()) as Record<string, string>)["Idempotency-Key"] ?? null;
      const body = parseBodyRecord(init);
      state.calls.push(`${method} ${url.pathname}${url.search}`);
      const custom = opts.onRequest?.(url, method, body, state);
      if (custom) return Promise.resolve(custom);
      const att = handleMockAttachmentRoute(method, url, body, idemp, opts, state);
      if (att) return Promise.resolve(att);
      const meta = handleMockMetadataRoute(method, url, body, opts, state);
      if (meta) return Promise.resolve(meta);
      if (method === "POST" && url.pathname === "/api/v1/sync/pull") return Promise.resolve(handleMockSyncPull(body, opts, state));
      if (method === "POST" && url.pathname === "/api/v1/sync/push") return Promise.resolve(handleMockSyncPush(body, idemp, opts, state));
      return Promise.resolve(jsonResp({}));
    },
    { preconnect: () => undefined },
  );
  return { fetchImpl, state };
}

export async function insertStoredEntity(
  handle: LocalVaultStoreHandle,
  entity: {
    readonly entityType: string;
    readonly entityId: string;
    readonly spaceId: string | null;
    readonly data: Record<string, unknown>;
  },
): Promise<void> {
  await handle.stores.executor.run(
    "INSERT OR REPLACE INTO local_replica_entities (entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id, sync_seq, version, updated_at, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [
      `${entity.entityType}:${entity.entityId}`,
      entity.entityType,
      entity.entityId,
      entity.spaceId,
      entity.entityType,
      entity.entityId,
      10000,
      1,
      "2026-01-01T00:00:00.000Z",
      JSON.stringify(entity.data),
    ],
  );
}
