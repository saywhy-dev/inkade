import { CORE_ENTITY_TYPES, sha256Hex, SYNC_OP_NAMES } from "@inkade/core";
import {
  ignoreExpectedError,
  isPlainRecordPure,
  parseMobileCrashDraftEnvelope,
  type LocalCodecParseFailureReason,
} from "@inkade/core/worker-safe";
import {
  DraftSafetyController,
  makeDraftStorageKey,
  type DraftFlushErrorEvent,
  type DraftFlushReason,
  type DraftFlushSummary,
  type DraftStorageAdapter,
  type PersistedDraftRecord,
} from "@inkade/sdk";
import type {
  DraftProvenanceOrigin,
  IsolateOwnerDraftsInput,
  IsolatedOwnerDraft,
  RevocationDraftCandidate,
  SessionIdentity,
} from "@inkade/client-runtime/controllers";
import type { LocalOutboxStore, LocalReplicaStore, OutboxMutationRecord } from "@inkade/sync-engine";
import { MOBILE_KV_PREFIXES } from "./keys.ts";
import { listKvKeys, readKvString, removeKvKey, writeKvStringStrict } from "./kv.ts";

export interface MobileSafetyDraftPayload {
  readonly docId: string;
  readonly baseVersion: number;
  readonly markdown: string;
  readonly title?: string | undefined;
  readonly updatedAt: number;
  readonly origin?: DraftProvenanceOrigin | undefined;
  readonly derivedFromServerReplica?: boolean | undefined;
  readonly serverEntityId?: string | null | undefined;
  readonly spaceId?: string | undefined;
  readonly ownerKey?: string | undefined;
}

interface PersistedMobileCrashDraftEnvelope extends MobileSafetyDraftPayload {
  readonly revision?: number | undefined;
  readonly namespace?: string | undefined;
  readonly savedAt?: string | undefined;
}

export interface MobileDraftKvDriver {
  readonly read: (key: string) => string | null;
  readonly write: (key: string, value: string) => void;
  readonly remove: (key: string) => void;
  readonly listKeys: () => readonly string[];
}

const DEFAULT_KV_DRIVER: MobileDraftKvDriver = {
  read: readKvString,
  write: writeKvStringStrict,
  remove: removeKvKey,
  listKeys: listKvKeys,
};

const DEFAULT_DEBOUNCE_MS = 1200;

export interface CorruptMobileDraftDiagnostic {
  readonly key: string;
  readonly docId: string;
  readonly reason: LocalCodecParseFailureReason;
  readonly detail: string;
  readonly raw: string;
}

export type PersistedMobileCrashDraftInspection =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly envelope: PersistedMobileCrashDraftEnvelope }
  | ({ readonly status: "corrupt" } & CorruptMobileDraftDiagnostic);

/**
 * Shared zero-Zod parser for mobile crash draft envelopes. Never removes corrupt KV keys;
 * callers receive structured corrupt diagnostics alongside raw content for recovery/export.
 */
export function inspectPersistedMobileCrashDraftEnvelope(
  raw: string | null,
  expectedDocId: string,
  key = `${MOBILE_KV_PREFIXES.crashDraft}${expectedDocId}`,
): PersistedMobileCrashDraftInspection {
  const parsed = parseMobileCrashDraftEnvelope(raw, expectedDocId);
  if (parsed === null || raw === null) {
    return { status: "missing" };
  }
  if (!parsed.ok) {
    const diagnostic: CorruptMobileDraftDiagnostic = {
      key,
      docId: expectedDocId,
      reason: parsed.reason,
      detail: parsed.detail,
      raw,
    };
    console.warn("[mobile-draft-safety] corrupt crash draft retained", {
      key,
      docId: expectedDocId,
      reason: diagnostic.reason,
      detail: diagnostic.detail,
    });
    return { status: "corrupt", ...diagnostic };
  }
  return {
    status: "ok",
    envelope: {
      docId: parsed.value.docId,
      baseVersion: parsed.value.baseVersion,
      markdown: parsed.value.markdown,
      updatedAt: parsed.value.updatedAt,
      title: parsed.value.title,
      origin: parsed.value.origin,
      derivedFromServerReplica: parsed.value.derivedFromServerReplica,
      serverEntityId: parsed.value.serverEntityId,
      spaceId: parsed.value.spaceId,
      ownerKey: parsed.value.ownerKey,
      revision: parsed.value.revision,
      namespace: parsed.value.namespace,
      savedAt: parsed.value.savedAt,
    },
  };
}

function parseEnvelope(
  raw: string | null,
  expectedDocId: string,
  key?: string,
): PersistedMobileCrashDraftEnvelope | null {
  const inspection = inspectPersistedMobileCrashDraftEnvelope(raw, expectedDocId, key);
  return inspection.status === "ok" ? inspection.envelope : null;
}

function toPersistedRecord(
  entityType: string,
  entityId: string,
  envelope: PersistedMobileCrashDraftEnvelope,
): PersistedDraftRecord<MobileSafetyDraftPayload> {
  return {
    key: makeDraftStorageKey(entityType, entityId, envelope.ownerKey),
    entityType,
    entityId,
    ownerKey: envelope.ownerKey,
    namespace: envelope.namespace,
    revision: envelope.revision ?? 1,
    payload: {
      docId: envelope.docId,
      baseVersion: envelope.baseVersion,
      markdown: envelope.markdown,
      updatedAt: envelope.updatedAt,
      title: envelope.title,
      origin: envelope.origin,
      derivedFromServerReplica: envelope.derivedFromServerReplica,
      serverEntityId: envelope.serverEntityId,
      spaceId: envelope.spaceId,
      ownerKey: envelope.ownerKey,
    },
    savedAt: envelope.savedAt ?? new Date(envelope.updatedAt).toISOString(),
  };
}

const OWNER_KEY_SEGMENT_PREFIX = "o:";
const OWNER_HASH_HEX_LEN = 16;
const OWNER_HASH_HEX_RE = /^[0-9a-f]{16}$/;

export function hashMobileDraftOwnerKey(ownerKey: string): string {
  return sha256Hex(ownerKey.trim()).slice(0, OWNER_HASH_HEX_LEN);
}

/**
 * Builds an owner-isolated physical KV key while preserving `MOBILE_KV_PREFIXES.crashDraft`
 * so session purge, escape export, and migration snapshots continue to scan all drafts.
 */
export function buildMobileCrashDraftKvKey(docId: string, ownerKey: string): string {
  const cleanDocId = docId.trim();
  const cleanOwnerKey = ownerKey.trim();
  if (!cleanDocId || !cleanOwnerKey) {
    throw new Error("Refusing to build crash draft KV key without non-empty docId and ownerKey");
  }
  return `${MOBILE_KV_PREFIXES.crashDraft}${OWNER_KEY_SEGMENT_PREFIX}${hashMobileDraftOwnerKey(cleanOwnerKey)}:${cleanDocId}`;
}

/**
 * Parses both owner-scoped (`o:<16-hex>:<docId>`) and legacy ownerless (`<docId>`) crash-draft KV keys.
 */
export function parseMobileCrashDraftKvKey(
  key: string,
): { readonly docId: string; readonly ownerHash: string | null } | null {
  if (!key.startsWith(MOBILE_KV_PREFIXES.crashDraft)) return null;
  const suffix = key.slice(MOBILE_KV_PREFIXES.crashDraft.length).trim();
  if (!suffix) return null;
  if (suffix.startsWith(OWNER_KEY_SEGMENT_PREFIX)) {
    const rest = suffix.slice(OWNER_KEY_SEGMENT_PREFIX.length);
    const sep = rest.indexOf(":");
    if (sep === OWNER_HASH_HEX_LEN) {
      const ownerHash = rest.slice(0, sep);
      const docId = rest.slice(sep + 1).trim();
      if (OWNER_HASH_HEX_RE.test(ownerHash) && docId.length > 0) {
        return { ownerHash, docId };
      }
    }
  }
  return { ownerHash: null, docId: suffix };
}

export function createMobileCrashDraftStorageAdapter(
  kv: MobileDraftKvDriver = DEFAULT_KV_DRIVER,
): DraftStorageAdapter<MobileSafetyDraftPayload> {
  return {
    async saveDraft(record) {
      await Promise.resolve();
      const cleanDocId = record.entityId.trim();
      const cleanOwnerKey = typeof record.ownerKey === "string" ? record.ownerKey.trim() : "";
      const payloadOwnerKey =
        typeof record.payload.ownerKey === "string" ? record.payload.ownerKey.trim() : "";
      if (!cleanDocId || !cleanOwnerKey) {
        throw new Error("Refusing to persist crash draft without non-empty ownerKey");
      }
      if (payloadOwnerKey && payloadOwnerKey !== cleanOwnerKey) {
        throw new Error("Refusing to persist crash draft with mismatched payload ownerKey");
      }
      const envelope: PersistedMobileCrashDraftEnvelope = {
        docId: cleanDocId,
        baseVersion: Math.max(0, Math.floor(record.payload.baseVersion)),
        markdown: record.payload.markdown,
        updatedAt: Math.max(1, Math.floor(record.payload.updatedAt)),
        ...(record.payload.title !== undefined ? { title: record.payload.title } : {}),
        ...(record.payload.origin !== undefined ? { origin: record.payload.origin } : {}),
        ...(record.payload.derivedFromServerReplica !== undefined
          ? { derivedFromServerReplica: record.payload.derivedFromServerReplica }
          : {}),
        ...(record.payload.serverEntityId !== undefined
          ? { serverEntityId: record.payload.serverEntityId }
          : {}),
        ...(record.payload.spaceId !== undefined ? { spaceId: record.payload.spaceId } : {}),
        ownerKey: cleanOwnerKey,
        revision: record.revision,
        ...(record.namespace !== undefined ? { namespace: record.namespace } : {}),
        savedAt: record.savedAt,
      };
      kv.write(buildMobileCrashDraftKvKey(cleanDocId, cleanOwnerKey), JSON.stringify(envelope));
    },

    loadDraft(entityType, entityId, ownerKey) {
      const cleanDocId = entityId.trim();
      const cleanOwnerKey = typeof ownerKey === "string" ? ownerKey.trim() : "";
      if (!cleanDocId || !cleanOwnerKey) return null;
      const key = buildMobileCrashDraftKvKey(cleanDocId, cleanOwnerKey);
      const envelope = parseEnvelope(kv.read(key), cleanDocId, key);
      if (!envelope) return null;
      const envelopeOwnerKey = typeof envelope.ownerKey === "string" ? envelope.ownerKey.trim() : "";
      if (!envelopeOwnerKey || envelopeOwnerKey !== cleanOwnerKey) {
        return null;
      }
      return toPersistedRecord(entityType, cleanDocId, envelope);
    },

    deleteDraft(_entityType, entityId, ownerKey) {
      const cleanDocId = entityId.trim();
      const cleanOwnerKey = typeof ownerKey === "string" ? ownerKey.trim() : "";
      if (!cleanDocId || !cleanOwnerKey) return;
      kv.remove(buildMobileCrashDraftKvKey(cleanDocId, cleanOwnerKey));
    },

    listDrafts(ownerKey) {
      const cleanFilterOwner = typeof ownerKey === "string" ? ownerKey.trim() : "";
      if (ownerKey !== undefined && !cleanFilterOwner) return [];
      const results: PersistedDraftRecord<MobileSafetyDraftPayload>[] = [];
      for (const key of kv.listKeys()) {
        const parsedKey = parseMobileCrashDraftKvKey(key);
        if (!parsedKey) continue;
        const envelope = parseEnvelope(kv.read(key), parsedKey.docId, key);
        if (!envelope) continue;
        const envelopeOwnerKey = typeof envelope.ownerKey === "string" ? envelope.ownerKey.trim() : "";
        if (!envelopeOwnerKey) continue;
        if (
          parsedKey.ownerHash !== null &&
          parsedKey.ownerHash !== hashMobileDraftOwnerKey(envelopeOwnerKey)
        ) {
          continue;
        }
        if (ownerKey !== undefined && envelopeOwnerKey !== cleanFilterOwner) continue;
        results.push(toPersistedRecord("document", parsedKey.docId, envelope));
      }
      return results;
    },
  };
}

const flushErrorListeners = new Set<(event: DraftFlushErrorEvent) => void>();

export function registerMobileDraftFlushErrorListener(
  listener: (event: DraftFlushErrorEvent) => void,
): () => void {
  flushErrorListeners.add(listener);
  return () => {
    flushErrorListeners.delete(listener);
  };
}

export function createMobileDraftSafetyController(options?: {
  readonly storage?: DraftStorageAdapter<MobileSafetyDraftPayload> | undefined;
  readonly debounceMs?: number | undefined;
  readonly onFlushError?: ((event: DraftFlushErrorEvent) => void) | undefined;
}): DraftSafetyController<MobileSafetyDraftPayload> {
  return new DraftSafetyController<MobileSafetyDraftPayload>({
    storage: options?.storage ?? createMobileCrashDraftStorageAdapter(),
    debounceMs: options?.debounceMs ?? DEFAULT_DEBOUNCE_MS,
    onFlushError: (event) => {
      options?.onFlushError?.(event);
      for (const listener of [...flushErrorListeners]) {
        listener(event);
      }
    },
  });
}

let activeDraftSafetyController: DraftSafetyController<MobileSafetyDraftPayload> =
  createMobileDraftSafetyController();

export function getMobileDraftSafetyController(): DraftSafetyController<MobileSafetyDraftPayload> {
  return activeDraftSafetyController;
}

/**
 * Disposes the active `DraftSafetyController` (cancelling pending debounce timers and blocking any
 * held-closure flushes) and swaps in a clean controller before KV purge wipes persisted drafts.
 */
export function quiesceMobileDraftSafetyController(): void {
  activeDraftSafetyController.dispose();
  activeDraftSafetyController = createMobileDraftSafetyController();
}

export function setMobileDraftSafetyControllerForTesting(
  controller: DraftSafetyController<MobileSafetyDraftPayload> | null,
): void {
  activeDraftSafetyController.dispose();
  activeDraftSafetyController = controller ?? createMobileDraftSafetyController();
}

export function flushAllMobileSafetyDrafts(
  reason: DraftFlushReason = "manual",
): Promise<DraftFlushSummary> {
  return activeDraftSafetyController.flushNow(reason);
}

function buildIsolatedDraftStorageKey(ownerKey: string): string {
  return `${MOBILE_KV_PREFIXES.isolatedPersonalDraft}${encodeURIComponent(ownerKey)}`;
}

function parseIsolatedDraftsJson(raw: string | null, ownerKey: string): IsolatedOwnerDraft[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    ignoreExpectedError(error, "parse_invalid");
    console.warn("[mobile-draft-safety] invalid isolated draft JSON retained", error);
    return [];
  }
  if (!Array.isArray(parsed)) {
    console.warn("[mobile-draft-safety] corrupt isolated draft shape retained", {
      ownerKey,
      reason: "invalid_shape",
    });
    return [];
  }
  const results: IsolatedOwnerDraft[] = [];
  let corruptCount = 0;
  for (const item of parsed) {
    if (!isPlainRecordPure(item)) {
      corruptCount += 1;
      continue;
    }
    if (
      typeof item.id === "string" &&
      typeof item.ownerKey === "string" &&
      item.ownerKey === ownerKey &&
      typeof item.title === "string" &&
      typeof item.contentMarkdown === "string" &&
      typeof item.updatedAt === "string" &&
      typeof item.isolatedAt === "string"
    ) {
      results.push({
        id: item.id,
        ownerKey: item.ownerKey,
        title: item.title,
        contentMarkdown: item.contentMarkdown,
        updatedAt: item.updatedAt,
        isolatedAt: item.isolatedAt,
        ...(typeof item.spaceId === "string" ? { spaceId: item.spaceId } : {}),
      });
    } else {
      corruptCount += 1;
    }
  }
  if (corruptCount > 0) {
    console.warn("[mobile-draft-safety] corrupt isolated draft entries retained", {
      ownerKey,
      corruptCount,
    });
  }
  return results;
}

export function saveIsolatedOwnerDrafts(
  input: IsolateOwnerDraftsInput,
  kv: MobileDraftKvDriver = DEFAULT_KV_DRIVER,
): void {
  const validIncoming = input.drafts.filter((draft) => draft.ownerKey === input.ownerKey);
  if (validIncoming.length === 0) return;
  const key = buildIsolatedDraftStorageKey(input.ownerKey);
  const existingRaw = kv.read(key);
  if (!existingRaw) {
    kv.write(key, JSON.stringify(validIncoming));
    return;
  }
  let parsed: unknown;
  let isArray = false;
  try {
    parsed = JSON.parse(existingRaw) as unknown;
    isArray = Array.isArray(parsed);
  } catch (error) {
    ignoreExpectedError(error, "parse_invalid");
  }
  if (isArray && Array.isArray(parsed)) {
    const incomingById = new Map<string, IsolatedOwnerDraft>(
      validIncoming.map((draft) => [draft.id, draft]),
    );
    const merged: unknown[] = [];
    const replacedIds = new Set<string>();
    for (const item of parsed) {
      if (
        isPlainRecordPure(item) &&
        typeof item.id === "string" &&
        item.ownerKey === input.ownerKey &&
        typeof item.title === "string" &&
        typeof item.contentMarkdown === "string" &&
        typeof item.updatedAt === "string" &&
        typeof item.isolatedAt === "string" &&
        incomingById.has(item.id)
      ) {
        const replacement = incomingById.get(item.id);
        if (replacement) {
          merged.push(replacement);
          replacedIds.add(item.id);
        } else {
          merged.push(item);
        }
      } else {
        // Keep corrupt or unrelated entries verbatim so no bytes are lost on write.
        merged.push(item);
      }
    }
    for (const draft of validIncoming) {
      if (!replacedIds.has(draft.id)) merged.push(draft);
    }
    kv.write(key, JSON.stringify(merged));
    return;
  }
  const hash = sha256Hex(existingRaw).slice(0, 12);
  const backupKey = `${key}:corrupt-raw:${hash}`;
  if (kv.read(backupKey) !== existingRaw) {
    kv.write(backupKey, existingRaw);
  }
  const nowIso = new Date().toISOString();
  const recoveryEntry: IsolatedOwnerDraft = {
    id: `corrupt-raw:${hash}`,
    ownerKey: input.ownerKey,
    title: "corrupt-isolated-drafts",
    contentMarkdown: existingRaw,
    updatedAt: nowIso,
    isolatedAt: nowIso,
  };
  kv.write(key, JSON.stringify([recoveryEntry, ...validIncoming]));
}

export function readIsolatedOwnerDrafts(
  ownerKey: string,
  kv: MobileDraftKvDriver = DEFAULT_KV_DRIVER,
): readonly IsolatedOwnerDraft[] {
  return parseIsolatedDraftsJson(kv.read(buildIsolatedDraftStorageKey(ownerKey)), ownerKey);
}

export function collectMobileRevocationDraftCandidates(
  identity: SessionIdentity,
  kv: MobileDraftKvDriver = DEFAULT_KV_DRIVER,
): Promise<readonly RevocationDraftCandidate[]> {
  const byId = new Map<string, RevocationDraftCandidate>();
  const snapshot = activeDraftSafetyController.getSnapshot();

  const registerPayload = (
    payload: MobileSafetyDraftPayload,
    fallbackOwnerKey: string,
  ): void => {
    const ownerKey = payload.ownerKey ?? fallbackOwnerKey;
    const isStandaloneLocal =
      payload.origin === "local_standalone" &&
      payload.derivedFromServerReplica !== true &&
      !payload.serverEntityId;
    byId.set(`${ownerKey}::${payload.docId}`, {
      id: payload.docId,
      ownerKey,
      origin: isStandaloneLocal ? "local_standalone" : payload.origin ?? "server_replica_edit",
      derivedFromServerReplica: !isStandaloneLocal || Boolean(payload.derivedFromServerReplica),
      serverEntityId: payload.serverEntityId ?? (isStandaloneLocal ? null : payload.docId),
      baseVersion: isStandaloneLocal ? 0 : payload.baseVersion,
      title: payload.title?.trim() || payload.docId,
      contentMarkdown: payload.markdown,
      updatedAt: new Date(payload.updatedAt).toISOString(),
      ...(payload.spaceId !== undefined ? { spaceId: payload.spaceId } : {}),
    });
  };

  for (const entity of Object.values(snapshot.entities)) {
    const payload = entity.pendingDraft ?? entity.lastAcknowledgedDraft?.payload;
    if (!payload) continue;
    registerPayload(payload, entity.ownerKey ?? identity.ownerKey);
  }

  for (const key of kv.listKeys()) {
    const parsedKey = parseMobileCrashDraftKvKey(key);
    if (!parsedKey) continue;
    const inspection = inspectPersistedMobileCrashDraftEnvelope(kv.read(key), parsedKey.docId, key);
    if (inspection.status === "missing") continue;
    if (inspection.status === "corrupt") {
      // Preserve raw corrupt crash draft contents before revocation purges crashDraft KV keys.
      if (!byId.has(key)) {
        byId.set(key, {
          id: parsedKey.docId,
          ownerKey: identity.ownerKey,
          origin: "local_standalone",
          derivedFromServerReplica: false,
          serverEntityId: null,
          baseVersion: 0,
          title: `${parsedKey.docId} (corrupt:${inspection.reason})`,
          contentMarkdown: inspection.raw,
          updatedAt: new Date().toISOString(),
        });
      }
      continue;
    }
    const resolvedOwner = inspection.envelope.ownerKey ?? identity.ownerKey;
    if (byId.has(`${resolvedOwner}::${parsedKey.docId}`)) continue;
    registerPayload(inspection.envelope, resolvedOwner);
  }

  return Promise.resolve([...byId.values()]);
}

function isOutboxMutationTargetingDocument(record: OutboxMutationRecord, docId: string): boolean {
  if (record.partitionKey === `doc:${docId}`) return true;
  const op = record.op;
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ProsePatch:
      return op.documentId === docId;
    case SYNC_OP_NAMES.byKey.OutlineBatch:
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return op.entityId === docId;
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
    case SYNC_OP_NAMES.byKey.ObjectPatch:
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      return op.entityType === CORE_ENTITY_TYPES.byKey.Document && op.entityId === docId;
    case SYNC_OP_NAMES.byKey.RelationMutate:
      return false;
  }
}

export interface ReconcileSettledCrashDraftsParams {
  readonly ownerKey: string | undefined;
  readonly replicaStore: Pick<LocalReplicaStore, "getEntity">;
  readonly outboxStore?: Pick<LocalOutboxStore, "listMutations"> | undefined;
  readonly kv?:
    | {
        readonly read: (key: string) => string | null;
        readonly remove: (key: string) => void;
      }
    | undefined;
  readonly listKeys?: (() => readonly string[]) | undefined;
  readonly markControllerClean?: boolean | undefined;
  readonly controller?: ReturnType<typeof createMobileDraftSafetyController> | undefined;
  readonly isCancelled?: (() => boolean) | undefined;
}

function isPersistedCrashDraftStillMatching(
  raw: string | null,
  docId: string,
  key: string,
  ownerKey: string,
  expectedMarkdown: string,
): boolean {
  const inspection = inspectPersistedMobileCrashDraftEnvelope(raw, docId, key);
  if (inspection.status !== "ok") return false;
  const envelopeOwner =
    typeof inspection.envelope.ownerKey === "string" ? inspection.envelope.ownerKey.trim() : "";
  return envelopeOwner === ownerKey && inspection.envelope.markdown === expectedMarkdown;
}

function resolveClearableControllerRevision(
  controller: ReturnType<typeof createMobileDraftSafetyController>,
  docId: string,
  ownerKey: string,
  confirmedMarkdown: string,
): number | null {
  const state = controller.getEntityState(CORE_ENTITY_TYPES.byKey.Document, docId, ownerKey);
  if (state.dirty && state.pendingDraft?.markdown !== confirmedMarkdown) {
    return null;
  }
  return state.dirtyRevision;
}

/**
 * Reconciles owner-scoped persisted crash drafts against server-confirmed replica entries
 * (`syncSeq > 0`). Deletes a draft only when `ownerKey` matches, envelope JSON is valid, zero
 * active outbox mutations target that document, no newer edit is staged in memory or KV, and the
 * draft markdown matches the confirmed replica content verbatim (never touching newer edits,
 * other owners, legacy keys, or corrupt JSON).
 */
export async function reconcileSettledCrashDraftsForOwner(
  params: ReconcileSettledCrashDraftsParams,
): Promise<number> {
  const cleanOwnerKey = typeof params.ownerKey === "string" ? params.ownerKey.trim() : "";
  if (!cleanOwnerKey) return 0;

  const ownerHash = hashMobileDraftOwnerKey(cleanOwnerKey);
  const kv = params.kv ?? DEFAULT_KV_DRIVER;
  const list = params.listKeys ?? DEFAULT_KV_DRIVER.listKeys;
  const markControllerClean = params.markControllerClean ?? params.kv === undefined;
  const usesGlobalController = params.controller === undefined;
  const controller = params.controller ?? activeDraftSafetyController;
  const isAborted = (): boolean =>
    Boolean(params.isCancelled?.()) || (usesGlobalController && controller !== activeDraftSafetyController);

  if (isAborted()) return 0;

  const candidateKeys: Array<{ readonly key: string; readonly docId: string }> = [];
  for (const key of list()) {
    const parsedKey = parseMobileCrashDraftKvKey(key);
    if (!parsedKey || parsedKey.ownerHash !== ownerHash) continue;
    candidateKeys.push({ key, docId: parsedKey.docId });
  }
  if (candidateKeys.length === 0) return 0;

  const initialMutations = params.outboxStore ? await params.outboxStore.listMutations() : [];
  if (isAborted()) return 0;
  let cleared = 0;

  for (const { key, docId } of candidateKeys) {
    if (isAborted()) return cleared;
    if (initialMutations.some((m) => isOutboxMutationTargetingDocument(m, docId))) continue;
    const inspection = inspectPersistedMobileCrashDraftEnvelope(kv.read(key), docId, key);
    if (inspection.status !== "ok") continue;
    const envelopeOwner =
      typeof inspection.envelope.ownerKey === "string" ? inspection.envelope.ownerKey.trim() : "";
    if (!envelopeOwner || envelopeOwner !== cleanOwnerKey) continue;

    const confirmed = await params.replicaStore.getEntity<{ readonly contentMarkdown?: unknown }>(
      CORE_ENTITY_TYPES.byKey.Document,
      docId,
    );
    if (isAborted()) return cleared;
    if (!confirmed || confirmed.syncSeq <= 0) continue;
    const confirmedMarkdown =
      typeof confirmed.data.contentMarkdown === "string" ? confirmed.data.contentMarkdown : null;
    if (confirmedMarkdown === null || confirmedMarkdown !== inspection.envelope.markdown) continue;

    if (params.outboxStore) {
      const latestMutations = await params.outboxStore.listMutations();
      if (isAborted()) return cleared;
      if (latestMutations.some((m) => isOutboxMutationTargetingDocument(m, docId))) continue;
    }

    if (!isPersistedCrashDraftStillMatching(kv.read(key), docId, key, cleanOwnerKey, confirmedMarkdown)) {
      continue;
    }

    let expectedRevision: number | undefined;
    if (markControllerClean) {
      const clearable = resolveClearableControllerRevision(
        controller,
        docId,
        cleanOwnerKey,
        confirmedMarkdown,
      );
      if (clearable === null) continue;
      expectedRevision = clearable;
    }

    kv.remove(key);
    if (markControllerClean) {
      try {
        await controller.markClean(CORE_ENTITY_TYPES.byKey.Document, docId, cleanOwnerKey, {
          deletePersisted: true,
          expectedRevision,
        });
      } catch (error) {
        ignoreExpectedError(error, "storage_unavailable");
      }
    }
    cleared += 1;
  }

  return cleared;
}
