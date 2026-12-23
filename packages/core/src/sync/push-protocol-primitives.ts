import { CORE_ENTITY_TYPES, SYNC_MUTATION_STATUSES, type SyncMutationStatus } from "../domain-constants-pure.ts";
import { ENTITY_TYPE_MANIFEST_HASH } from "../entity-registry-pure.ts";
import { InkadeError } from "../errors.ts";
import { isSystemSpaceId } from "../ids-pure.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import { SYNC_MAX_PROTOCOL_VERSION, type SyncMutationEnvelope, type SyncMutationOp, type SyncPushRequest } from "../types/sync.ts";
import { isPlainRecord } from "../utils/object.ts";
import { SYNC_MAX_BATCH_BYTES, SYNC_MAX_PUSH_BATCH_SIZE, assertValidSyncGroupId, evaluateSyncPushRequestBudget, measureSyncPushHeaderBaseBytes } from "./budgets.ts";
import { sha256Hex } from "./hash.ts";
import { derivePartitionKey } from "./partition-key.ts";
import { checkSyncProtocolVersion } from "./protocol.ts";
import { validateSyncMutationEnvelopePure } from "./schemas-ops-rules.ts";
import { partitionSyncMutationUnits } from "./settlement.ts";
import { utf8ByteLength } from "./utf8.ts";

/** Canonical synthetic local inbox space ID used by offline-first mobile vaults prior to migration. */
export const SYNC_LOCAL_INBOX_SPACE_ID = "spc_local_inbox" as const;
export const SYNC_MUTATION_ID_MAX_LENGTH = 128 as const;
export const SYNC_CLIENT_ID_MAX_LENGTH = 128 as const;
export const SYNC_IDEMPOTENCY_KEY_MAX_LENGTH = 256 as const;
export const SYNC_DEFAULT_REMAP_MAX_DEPTH = 8 as const;

const SAFE_TOKEN_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9:._-]+$/;
const ATTACHMENT_URL_RE = /(\/api\/v1\/attachments\/)(att_[A-Za-z0-9_-]+)/g;
const ATTACHMENT_TOKEN_RE = /(?<![A-Za-z0-9_-])(attachment:)(att_[A-Za-z0-9_-]+)/g;
const MAX_ID_MAP_HOPS = 64;

export interface BuildSyncPushIdempotencyKeyInput {
  readonly runId: string; readonly entityType: string; readonly localId: string;
  readonly action?: string | undefined; readonly namespace?: string | undefined;
}
export interface BuildSyncMigrationMutationIdInput {
  readonly entityType: string; readonly entityId: string;
  readonly action?: string | undefined; readonly runId?: string | undefined; readonly batchIndex?: number | undefined;
}
export interface BuildSyncMutationEnvelopeInput {
  readonly mutationId: string; readonly clientId: string; readonly clientSeq: number; readonly createdAt: string; readonly op: SyncMutationOp;
  readonly partitionKey?: string | undefined; readonly groupId?: string | undefined;
  readonly derivedFromMutationId?: string | undefined; readonly dependsOn?: readonly string[] | undefined;
}
export interface SyncPushWireEnvelope extends SyncPushRequest {
  readonly protocolVersion: number; readonly clientSeq?: number | undefined; readonly entityTypeManifestHash: string;
}
export interface BuildSyncPushRequestInput {
  readonly clientId: string; readonly mutations: readonly SyncMutationEnvelope[];
  readonly protocolVersion?: number | undefined; readonly clientSeq?: number | undefined; readonly entityTypeManifestHash?: string | undefined;
}
export interface PackSyncPushBatchesInput {
  readonly clientId: string; readonly envelopes: readonly SyncMutationEnvelope[];
  readonly protocolVersion?: number | undefined; readonly entityTypeManifestHash?: string | undefined;
  readonly maxBatchSize?: number | undefined; readonly maxBatchBytes?: number | undefined;
  readonly includeManifestHash?: boolean | undefined; readonly validateEnvelopes?: boolean | undefined;
}
export interface SyncPushPackedBatch {
  readonly batchIndex: number; readonly request: SyncPushWireEnvelope;
  readonly wireBytes: number; readonly mutationCount: number; readonly groupIds: readonly string[];
}
export type SyncPushDecodeResult =
  | { readonly ok: true; readonly request: SyncPushWireEnvelope; readonly wireBytes: number }
  | { readonly ok: false; readonly reason: "invalid_json" | "invalid_envelope" | "protocol_version_mismatch" | "manifest_hash_mismatch" | "budget_exceeded"; readonly message: string };
export type SyncPushResponseCompatibilityResult =
  | { readonly ok: true; readonly workspaceSchemaVersion: number | null }
  | { readonly ok: false; readonly reason: "protocol_version_mismatch" | "manifest_hash_mismatch" | "invalid_workspace_schema_version"; readonly message: string };
export interface ResolveSyncPushConflictRemapInput {
  readonly entityType: OpenEntityType; readonly localEntityId: string;
  readonly idMap?: ReadonlyMap<string, string> | undefined; readonly canonicalEntityId?: string | undefined;
  readonly pushStatus?: SyncMutationStatus | undefined; readonly targetSystemSpaceId?: string | undefined;
  readonly targetInboxSpaceId?: string | undefined; readonly localInboxSpaceId?: string | undefined;
}
export type SyncPushConflictRemapReason = "identity" | "id_map" | "canonical_redirect" | "system_space" | "local_inbox_space";
export interface SyncPushConflictRemapResult {
  readonly localEntityId: string; readonly resolvedEntityId: string;
  readonly remapped: boolean; readonly reason: SyncPushConflictRemapReason;
}
export interface RemapSyncEntityReferencesOptions {
  readonly targetKeys?: ReadonlySet<string> | undefined; readonly skipKeys?: ReadonlySet<string> | undefined;
  readonly fallbackInboxSpaceId?: string | undefined; readonly localInboxSpaceId?: string | undefined;
  readonly rewriteAttachmentTokens?: boolean | undefined; readonly maxDepth?: number | undefined;
}

function assertToken(value: string, label: string, maxLength?: number): string {
  const trimmed = value.trim();
  if (!trimmed) throw new InkadeError("VALIDATION_ERROR", `${label} must be a non-empty string`);
  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw new InkadeError("VALIDATION_ERROR", `${label} length (${trimmed.length}) exceeds maximum ${maxLength} characters`);
  }
  return trimmed;
}
function assertPosInt(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) throw new InkadeError("VALIDATION_ERROR", `${label} must be a positive integer`);
  return value;
}
function maxOptSeq(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}
function assertEnvelopeValid(envelope: unknown, id: string): void {
  const check = validateSyncMutationEnvelopePure(envelope);
  if (check.ok) return;
  const first = check.issues[0];
  throw new InkadeError(
    "VALIDATION_ERROR",
    `Invalid SyncMutationEnvelope (${id}): ${first ? `${first.path.join(".")}: ${first.message}` : "validation failed"}`,
    { issues: check.issues },
  );
}
function assertProtocol(version: number): number {
  const check = checkSyncProtocolVersion(version);
  if (check.ok) return check.version;
  throw new InkadeError(
    "PROTOCOL_VERSION_MISMATCH",
    `Sync protocolVersion ${version} is outside supported range [${check.min}, ${check.max}]`,
    { protocolVersion: version, supportedMinProtocolVersion: check.min, supportedMaxProtocolVersion: check.max },
  );
}

/** Generates a deterministic HTTP `Idempotency-Key` for Sync V4 push batches and migration writes. */
export function buildSyncPushIdempotencyKey(input: BuildSyncPushIdempotencyKeyInput): string {
  const runId = assertToken(input.runId, "runId");
  const entityType = assertToken(input.entityType, "entityType");
  const localId = assertToken(input.localId, "localId");
  const action = input.action !== undefined ? assertToken(input.action, "action") : undefined;
  const namespace = input.namespace !== undefined ? assertToken(input.namespace, "namespace") : undefined;
  const segs: string[] = ["mig"];
  if (namespace !== undefined) segs.push(namespace);
  segs.push(runId, entityType);
  if (action !== undefined) segs.push(action);
  segs.push(localId);
  const readable = segs.join(":");
  if (readable.length <= SYNC_IDEMPOTENCY_KEY_MAX_LENGTH && segs.slice(1).every((s) => !s.includes(":") && SAFE_SEGMENT_RE.test(s))) {
    return readable;
  }
  const digest = sha256Hex(JSON.stringify([namespace === undefined ? null : namespace, runId, entityType, action === undefined ? null : action, localId])).slice(0, 40);
  return `mig:h_${digest}`;
}

/** Generates a deterministic Sync-V4-bounded (`<= 128` chars) `mutationId` for idempotent replay. */
export function buildSyncMigrationMutationId(input: BuildSyncMigrationMutationIdInput): string {
  const entityType = assertToken(input.entityType, "entityType");
  const entityId = assertToken(input.entityId, "entityId");
  const action = input.action !== undefined ? assertToken(input.action, "action") : "upsert";
  const runId = input.runId !== undefined ? assertToken(input.runId, "runId") : undefined;
  if (input.batchIndex !== undefined && (!Number.isInteger(input.batchIndex) || input.batchIndex < 0)) {
    throw new InkadeError("VALIDATION_ERROR", "batchIndex must be a non-negative integer");
  }
  const parts: string[] = ["mig"];
  if (runId !== undefined) parts.push(runId);
  parts.push(entityType, action, entityId);
  if (input.batchIndex !== undefined) parts.push(`b${input.batchIndex}`);
  const readable = parts.join("_");
  if (readable.length <= SYNC_MUTATION_ID_MAX_LENGTH && parts.slice(1).every((p) => SAFE_TOKEN_RE.test(p))) return readable;
  const digest = sha256Hex(JSON.stringify([runId === undefined ? null : runId, entityType, action, entityId, input.batchIndex === undefined ? -1 : input.batchIndex])).slice(0, 40);
  return `mig_h_${digest}`;
}

/** Constructs and validates a single Sync V4 `SyncMutationEnvelope` using zero-Zod pure rules. */
export function buildSyncMutationEnvelope(input: BuildSyncMutationEnvelopeInput): SyncMutationEnvelope {
  const mutationId = assertToken(input.mutationId, "mutationId", SYNC_MUTATION_ID_MAX_LENGTH);
  const groupId = assertValidSyncGroupId(input.groupId);
  const envelope: SyncMutationEnvelope = {
    mutationId,
    clientId: assertToken(input.clientId, "clientId", SYNC_CLIENT_ID_MAX_LENGTH),
    clientSeq: assertPosInt(input.clientSeq, "clientSeq"),
    partitionKey: input.partitionKey !== undefined ? assertToken(input.partitionKey, "partitionKey", 128) : derivePartitionKey(input.op),
    ...(groupId !== undefined ? { groupId } : {}),
    ...(input.derivedFromMutationId !== undefined ? { derivedFromMutationId: assertToken(input.derivedFromMutationId, "derivedFromMutationId", SYNC_MUTATION_ID_MAX_LENGTH) } : {}),
    ...(input.dependsOn !== undefined ? { dependsOn: [...input.dependsOn] } : {}),
    createdAt: assertToken(input.createdAt, "createdAt", 64),
    op: input.op,
  };
  assertEnvelopeValid(envelope, mutationId);
  return envelope;
}

/** Constructs a Sync V4 push wire envelope assignable to `SyncPushRequest`. */
export function buildSyncPushRequest(input: BuildSyncPushRequestInput): SyncPushWireEnvelope {
  const clientId = assertToken(input.clientId, "clientId", SYNC_CLIENT_ID_MAX_LENGTH);
  const protocolVersion = assertProtocol(input.protocolVersion ?? SYNC_MAX_PROTOCOL_VERSION);
  const entityTypeManifestHash = assertToken(input.entityTypeManifestHash ?? ENTITY_TYPE_MANIFEST_HASH, "entityTypeManifestHash", 128);
  if (input.mutations.length === 0 || input.mutations.length > SYNC_MAX_PUSH_BATCH_SIZE) {
    throw new InkadeError("VALIDATION_ERROR", `Sync push request mutation count (${input.mutations.length}) must be 1..${SYNC_MAX_PUSH_BATCH_SIZE}`);
  }
  let maxSeq: number | undefined;
  for (const m of input.mutations) {
    assertEnvelopeValid(m, m.mutationId);
    maxSeq = maxOptSeq(maxSeq, m.clientSeq);
  }
  const clientSeq = input.clientSeq !== undefined ? assertPosInt(input.clientSeq, "clientSeq") : maxSeq;
  return { clientId, protocolVersion, ...(clientSeq !== undefined ? { clientSeq } : {}), entityTypeManifestHash, mutations: [...input.mutations] };
}

/** Encodes a Sync V4 push request into compact JSON while enforcing exact hard byte/item budgets. */
export function encodeSyncPushRequest(request: SyncPushWireEnvelope): string {
  const json = JSON.stringify(request);
  const budget = evaluateSyncPushRequestBudget({ mutationCount: request.mutations.length, wireBytes: utf8ByteLength(json) });
  if (!budget.ok) {
    throw new InkadeError("VALIDATION_ERROR", `Sync push request exceeds ${budget.reason} limit (${budget.wireBytes}B / ${budget.maxBytes}B, ${budget.mutationCount} / ${budget.maxItems} items)`, budget);
  }
  return json;
}

/** Pure zero-Zod decoder and validator for serialized Sync V4 push request payloads. */
export function decodeSyncPushRequest(raw: unknown): SyncPushDecodeResult {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try { parsed = JSON.parse(raw); } catch (error) {
      return { ok: false, reason: "invalid_json", message: error instanceof Error ? error.message : "Malformed JSON payload" };
    }
  }
  if (!isPlainRecord(parsed) || typeof parsed.clientId !== "string" || !parsed.clientId.trim() || parsed.clientId.trim().length > SYNC_CLIENT_ID_MAX_LENGTH) {
    return { ok: false, reason: "invalid_envelope", message: "Push request must be an object with valid clientId" };
  }
  const pv = parsed.protocolVersion === undefined ? SYNC_MAX_PROTOCOL_VERSION : parsed.protocolVersion;
  if (typeof pv !== "number" || !checkSyncProtocolVersion(pv).ok) {
    return { ok: false, reason: "protocol_version_mismatch", message: `Unsupported sync protocolVersion: ${JSON.stringify(parsed.protocolVersion)}` };
  }
  const mh = parsed.entityTypeManifestHash === undefined ? ENTITY_TYPE_MANIFEST_HASH : parsed.entityTypeManifestHash;
  if (mh !== ENTITY_TYPE_MANIFEST_HASH) {
    return { ok: false, reason: "manifest_hash_mismatch", message: `entityTypeManifestHash mismatch: expected ${ENTITY_TYPE_MANIFEST_HASH}, got ${JSON.stringify(parsed.entityTypeManifestHash)}` };
  }
  if (parsed.clientSeq !== undefined && (typeof parsed.clientSeq !== "number" || !Number.isInteger(parsed.clientSeq) || parsed.clientSeq < 1)) {
    return { ok: false, reason: "invalid_envelope", message: "clientSeq must be a positive integer" };
  }
  if (!Array.isArray(parsed.mutations) || parsed.mutations.length === 0) {
    return { ok: false, reason: "invalid_envelope", message: "mutations must be a non-empty array" };
  }
  const validated: SyncMutationEnvelope[] = [];
  for (let i = 0; i < parsed.mutations.length; i += 1) {
    const check = validateSyncMutationEnvelopePure(parsed.mutations[i]);
    if (!check.ok) {
      const first = check.issues[0];
      return { ok: false, reason: "invalid_envelope", message: `mutations[${i}] invalid: ${first ? `${first.path.join(".")}: ${first.message}` : "validation failed"}` };
    }
    validated.push(parsed.mutations[i] as SyncMutationEnvelope);
  }
  const request: SyncPushWireEnvelope = {
    clientId: parsed.clientId.trim(),
    protocolVersion: pv,
    ...(typeof parsed.clientSeq === "number" ? { clientSeq: parsed.clientSeq } : {}),
    entityTypeManifestHash: mh,
    mutations: validated,
  };
  const wireBytes = utf8ByteLength(JSON.stringify(request));
  const budget = evaluateSyncPushRequestBudget({ mutationCount: validated.length, wireBytes });
  if (!budget.ok) {
    return { ok: false, reason: "budget_exceeded", message: `Sync push request exceeds ${budget.reason} (${budget.wireBytes}B / ${budget.maxBytes}B, ${budget.mutationCount} / ${budget.maxItems} items)` };
  }
  return { ok: true, request, wireBytes };
}

/** Verifies Sync V4 push response compatibility (`protocolVersion`, `entityTypeManifestHash`, `workspaceSchemaVersion`). */
export function validateSyncPushResponseCompatibility(response: {
  readonly protocolVersion?: unknown;
  readonly entityTypeManifestHash?: unknown;
  readonly workspaceSchemaVersion?: unknown;
}): SyncPushResponseCompatibilityResult {
  if (response.protocolVersion !== SYNC_MAX_PROTOCOL_VERSION) {
    return { ok: false, reason: "protocol_version_mismatch", message: `Sync push protocolVersion ${JSON.stringify(response.protocolVersion)} !== required V${SYNC_MAX_PROTOCOL_VERSION}.` };
  }
  if (response.entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH) {
    return { ok: false, reason: "manifest_hash_mismatch", message: `Sync push entityTypeManifestHash mismatch: expected ${ENTITY_TYPE_MANIFEST_HASH}, got ${JSON.stringify(response.entityTypeManifestHash)}.` };
  }
  if (response.workspaceSchemaVersion !== undefined) {
    if (typeof response.workspaceSchemaVersion !== "number" || !Number.isInteger(response.workspaceSchemaVersion) || response.workspaceSchemaVersion < 0) {
      return { ok: false, reason: "invalid_workspace_schema_version", message: `Sync push returned invalid workspaceSchemaVersion: ${JSON.stringify(response.workspaceSchemaVersion)}.` };
    }
    return { ok: true, workspaceSchemaVersion: response.workspaceSchemaVersion };
  }
  return { ok: true, workspaceSchemaVersion: null };
}

function measureHeaderBytes(clientId: string, pv: number, clientSeq: number | undefined, manifest: string | undefined): number {
  if (clientSeq === undefined && manifest === undefined) return measureSyncPushHeaderBaseBytes(clientId, pv);
  return utf8ByteLength(JSON.stringify({ clientId, protocolVersion: pv, ...(clientSeq !== undefined ? { clientSeq } : {}), ...(manifest !== undefined ? { entityTypeManifestHash: manifest } : {}), mutations: [] }));
}

function assertUnitFitsBudget(envelopes: readonly SyncMutationEnvelope[], unitBytes: number, maxItems: number, maxBytes: number, groupId: string | undefined): void {
  const count = envelopes.length;
  const hard = evaluateSyncPushRequestBudget({ mutationCount: count, wireBytes: unitBytes });
  const cap = count <= 1 ? hard.maxBytes : Math.min(maxBytes, hard.maxBytes);
  if (hard.ok && count <= maxItems && (count <= 1 || unitBytes <= cap)) return;
  const label = groupId ? `Atomic push group "${groupId}"` : `Mutation "${envelopes[0]?.mutationId ?? "unknown"}"`;
  throw new InkadeError("VALIDATION_ERROR", `${label} exceeds Sync V4 push budget (${count}/${maxItems} items, ${unitBytes}/${cap} bytes)`, {
    reason: count > maxItems ? "too_many_items" : "too_many_bytes",
    ...(groupId !== undefined ? { groupId } : {}),
    mutationIds: envelopes.map((env) => env.mutationId),
    mutationCount: count, maxItems, wireBytes: unitBytes, maxBytes: cap,
  });
}

/** Packs ordered Sync V4 envelopes into budget-compliant requests keeping every `groupId` atomic group intact. */
export function packSyncPushBatches(input: PackSyncPushBatchesInput): SyncPushPackedBatch[] {
  if (input.envelopes.length === 0) return [];
  const clientId = assertToken(input.clientId, "clientId", SYNC_CLIENT_ID_MAX_LENGTH);
  const pv = assertProtocol(input.protocolVersion ?? SYNC_MAX_PROTOCOL_VERSION);
  const manifestHash = assertToken(input.entityTypeManifestHash ?? ENTITY_TYPE_MANIFEST_HASH, "entityTypeManifestHash", 128);
  const maxBatchSize = input.maxBatchSize ?? SYNC_MAX_PUSH_BATCH_SIZE;
  const maxBatchBytes = input.maxBatchBytes ?? SYNC_MAX_BATCH_BYTES;
  if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1 || maxBatchSize > SYNC_MAX_PUSH_BATCH_SIZE) {
    throw new InkadeError("VALIDATION_ERROR", `maxBatchSize must be 1..${SYNC_MAX_PUSH_BATCH_SIZE}`);
  }
  if (!Number.isInteger(maxBatchBytes) || maxBatchBytes < 1 || maxBatchBytes > SYNC_MAX_BATCH_BYTES) {
    throw new InkadeError("VALIDATION_ERROR", `maxBatchBytes must be 1..${SYNC_MAX_BATCH_BYTES}`);
  }
  if (input.validateEnvelopes ?? true) {
    for (const env of input.envelopes) assertEnvelopeValid(env, env.mutationId);
  }
  const manifestField = manifestHash;
  const packed: SyncPushPackedBatch[] = [];
  let cur: SyncMutationEnvelope[] = [];
  let curPayloadBytes = 0;
  let curMaxSeq: number | undefined;
  let curGroups = new Set<string>();

  const flush = (): void => {
    if (cur.length === 0) return;
    const wireBytes = measureHeaderBytes(clientId, pv, curMaxSeq, manifestField) + curPayloadBytes + (cur.length - 1);
    packed.push({
      batchIndex: packed.length,
      request: {
        clientId,
        protocolVersion: pv,
        ...(curMaxSeq !== undefined ? { clientSeq: curMaxSeq } : {}),
        entityTypeManifestHash: manifestHash,
        mutations: cur,
      },
      wireBytes, mutationCount: cur.length, groupIds: [...curGroups],
    });
    cur = []; curPayloadBytes = 0; curMaxSeq = undefined; curGroups = new Set<string>();
  };

  for (const unit of partitionSyncMutationUnits(input.envelopes)) {
    const envs = unit.slots.map((slot) => slot.envelope);
    let unitBytes = 0;
    let unitMaxSeq: number | undefined;
    for (const env of envs) { unitBytes += utf8ByteLength(JSON.stringify(env)); unitMaxSeq = maxOptSeq(unitMaxSeq, env.clientSeq); }
    const unitWire = measureHeaderBytes(clientId, pv, unitMaxSeq, manifestField) + unitBytes + (envs.length - 1);
    assertUnitFitsBudget(envs, unitWire, maxBatchSize, maxBatchBytes, unit.kind === "group" ? unit.groupId : undefined);
    const soloOver = envs.length === 1 && unitWire > maxBatchBytes;
    if (cur.length > 0) {
      const nextCount = cur.length + envs.length;
      const nextWire = measureHeaderBytes(clientId, pv, maxOptSeq(curMaxSeq, unitMaxSeq), manifestField) + curPayloadBytes + unitBytes + (nextCount - 1);
      if (soloOver || !evaluateSyncPushRequestBudget({ mutationCount: nextCount, wireBytes: nextWire }).ok || nextCount > maxBatchSize || nextWire > maxBatchBytes) {
        flush();
      }
    }
    cur.push(...envs); curPayloadBytes += unitBytes; curMaxSeq = maxOptSeq(curMaxSeq, unitMaxSeq);
    if (unit.kind === "group") curGroups.add(unit.groupId);
    if (soloOver) flush();
  }
  flush();
  return packed;
}

/** Rewrites `/api/v1/attachments/<att_...>` URLs and `attachment:<att_...>` tokens using `idMap`. */
export function rewriteSyncAttachmentTokens(text: string, idMap: ReadonlyMap<string, string>): string {
  if (!text || idMap.size === 0 || !text.includes("att_")) return text;
  return text
    .replace(ATTACHMENT_URL_RE, (_f, p: string, id: string) => `${p}${idMap.get(id) ?? id}`)
    .replace(ATTACHMENT_TOKEN_RE, (_f, p: string, id: string) => `${p}${idMap.get(id) ?? id}`);
}

function followIdMapChain(startId: string, entityType: OpenEntityType, idMap: ReadonlyMap<string, string>): string | null {
  const first = idMap.get(startId) ?? idMap.get(`${entityType}:${startId}`);
  if (first === undefined) return null;
  let current = first;
  const seen = new Set<string>([startId]);
  for (let hops = 0; hops < MAX_ID_MAP_HOPS; hops += 1) {
    const next = idMap.get(current) ?? idMap.get(`${entityType}:${current}`);
    if (next === undefined || next === current) return current;
    if (seen.has(next)) {
      throw new InkadeError("INVALID_PARENT_CYCLE", `Detected cycle in sync ID remap chain starting at "${startId}" -> "${next}"`, { entityType, startId, cycleTarget: next });
    }
    seen.add(current); current = next;
  }
  throw new InkadeError("INVALID_PARENT_CYCLE", `Sync ID remap chain exceeded max depth (${MAX_ID_MAP_HOPS}) starting at "${startId}"`, { entityType, startId });
}

/** Resolves target entity ID across server redirects, `idMap` chains, system spaces, and `spc_local_inbox`. */
export function resolveSyncPushConflictRemap(input: ResolveSyncPushConflictRemapInput): SyncPushConflictRemapResult {
  const { entityType, localEntityId, idMap } = input;
  const canonical = input.canonicalEntityId?.trim();
  if (canonical && (input.pushStatus === SYNC_MUTATION_STATUSES.byKey.Redirected || canonical !== localEntityId)) {
    const changed = canonical !== localEntityId;
    return { localEntityId, resolvedEntityId: canonical, remapped: changed, reason: changed ? "canonical_redirect" : "identity" };
  }
  if (idMap && idMap.size > 0) {
    const mapped = followIdMapChain(localEntityId, entityType, idMap);
    if (mapped !== null) {
      const changed = mapped !== localEntityId;
      return { localEntityId, resolvedEntityId: mapped, remapped: changed, reason: changed ? "id_map" : "identity" };
    }
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) {
    if (isSystemSpaceId(localEntityId) && input.targetSystemSpaceId) {
      const changed = input.targetSystemSpaceId !== localEntityId;
      return { localEntityId, resolvedEntityId: input.targetSystemSpaceId, remapped: changed, reason: changed ? "system_space" : "identity" };
    }
    if (localEntityId === (input.localInboxSpaceId ?? SYNC_LOCAL_INBOX_SPACE_ID) && input.targetInboxSpaceId) {
      const changed = input.targetInboxSpaceId !== localEntityId;
      return { localEntityId, resolvedEntityId: input.targetInboxSpaceId, remapped: changed, reason: changed ? "local_inbox_space" : "identity" };
    }
  }
  return { localEntityId, resolvedEntityId: localEntityId, remapped: false, reason: "identity" };
}

/** Pure non-mutating recursive rewriter for foreign keys, `spc_local_inbox`, and inline attachment tokens. */
export function remapSyncEntityReferences<T>(value: T, idMap: ReadonlyMap<string, string>, options?: RemapSyncEntityReferencesOptions): T {
  const maxDepth = options?.maxDepth ?? SYNC_DEFAULT_REMAP_MAX_DEPTH;
  const localInbox = options?.localInboxSpaceId ?? SYNC_LOCAL_INBOX_SPACE_ID;
  const fallbackInbox = options?.fallbackInboxSpaceId;
  const rewriteAtt = options?.rewriteAttachmentTokens ?? true;
  if (idMap.size === 0 && fallbackInbox === undefined) return value;

  const resolveDirectString = (raw: string): string | undefined => {
    const first = idMap.get(raw);
    if (first === undefined) return undefined;
    let current = first;
    const seen = new Set<string>([raw]);
    for (let hops = 0; hops < MAX_ID_MAP_HOPS; hops += 1) {
      const next = idMap.get(current);
      if (next === undefined || next === current || seen.has(next)) return current;
      seen.add(current);
      current = next;
    }
    return current;
  };

  const visit = (cur: unknown, depth: number, key: string | null, seen: WeakSet<object>): unknown => {
    if (depth > maxDepth) return cur;
    if (typeof cur === "string") {
      if (key !== null && (options?.skipKeys?.has(key) || (options?.targetKeys && !options.targetKeys.has(key)))) return cur;
      const exact = resolveDirectString(cur);
      if (exact !== undefined) return exact;
      if (fallbackInbox !== undefined && cur === localInbox) return fallbackInbox;
      return rewriteAtt ? rewriteSyncAttachmentTokens(cur, idMap) : cur;
    }
    if (Array.isArray(cur)) {
      if (seen.has(cur)) return cur;
      seen.add(cur);
      const next = cur.map((item) => visit(item, depth + 1, key, seen));
      seen.delete(cur);
      return next;
    }
    if (!isPlainRecord(cur) || seen.has(cur)) return cur;
    seen.add(cur);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(cur)) out[k] = options?.skipKeys?.has(k) ? v : visit(v, depth + 1, k, seen);
    seen.delete(cur);
    return out;
  };
  return visit(value, 0, null, new WeakSet<object>()) as T;
}
