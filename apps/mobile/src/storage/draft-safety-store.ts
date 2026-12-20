import { sha256Hex } from "@inkade/core";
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
  type DraftProvenanceOrigin,
  type DraftStorageAdapter,
  type IsolateOwnerDraftsInput,
  type IsolatedOwnerDraft,
  type PersistedDraftRecord,
  type RevocationDraftCandidate,
  type SessionIdentity,
} from "@inkade/sdk";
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
      kv.write(`${MOBILE_KV_PREFIXES.crashDraft}${cleanDocId}`, JSON.stringify(envelope));
    },

    loadDraft(entityType, entityId, ownerKey) {
      const cleanDocId = entityId.trim();
      const cleanOwnerKey = typeof ownerKey === "string" ? ownerKey.trim() : "";
      if (!cleanDocId || !cleanOwnerKey) return null;
      const envelope = parseEnvelope(kv.read(`${MOBILE_KV_PREFIXES.crashDraft}${cleanDocId}`), cleanDocId);
      if (!envelope) return null;
      const envelopeOwnerKey = typeof envelope.ownerKey === "string" ? envelope.ownerKey.trim() : "";
      if (!envelopeOwnerKey || envelopeOwnerKey !== cleanOwnerKey) {
        return null;
      }
      return toPersistedRecord(entityType, cleanDocId, envelope);
    },

    deleteDraft(_entityType, entityId) {
      const cleanDocId = entityId.trim();
      if (!cleanDocId) return;
      kv.remove(`${MOBILE_KV_PREFIXES.crashDraft}${cleanDocId}`);
    },

    listDrafts(ownerKey) {
      const cleanFilterOwner = typeof ownerKey === "string" ? ownerKey.trim() : "";
      if (ownerKey !== undefined && !cleanFilterOwner) return [];
      const results: PersistedDraftRecord<MobileSafetyDraftPayload>[] = [];
      for (const key of kv.listKeys()) {
        if (!key.startsWith(MOBILE_KV_PREFIXES.crashDraft)) continue;
        const docId = key.slice(MOBILE_KV_PREFIXES.crashDraft.length).trim();
        if (!docId) continue;
        const envelope = parseEnvelope(kv.read(key), docId, key);
        if (!envelope) continue;
        const envelopeOwnerKey = typeof envelope.ownerKey === "string" ? envelope.ownerKey.trim() : "";
        if (!envelopeOwnerKey) continue;
        if (ownerKey !== undefined && envelopeOwnerKey !== cleanFilterOwner) continue;
        results.push(toPersistedRecord("document", docId, envelope));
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
    byId.set(payload.docId, {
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
    if (!key.startsWith(MOBILE_KV_PREFIXES.crashDraft)) continue;
    const docId = key.slice(MOBILE_KV_PREFIXES.crashDraft.length).trim();
    if (!docId || byId.has(docId)) continue;
    const inspection = inspectPersistedMobileCrashDraftEnvelope(kv.read(key), docId, key);
    if (inspection.status === "missing") continue;
    if (inspection.status === "corrupt") {
      // Preserve raw corrupt crash draft contents before revocation purges crashDraft KV keys.
      byId.set(docId, {
        id: docId,
        ownerKey: identity.ownerKey,
        origin: "local_standalone",
        derivedFromServerReplica: false,
        serverEntityId: null,
        baseVersion: 0,
        title: `${docId} (corrupt:${inspection.reason})`,
        contentMarkdown: inspection.raw,
        updatedAt: new Date().toISOString(),
      });
      continue;
    }
    registerPayload(inspection.envelope, inspection.envelope.ownerKey ?? identity.ownerKey);
  }

  return Promise.resolve([...byId.values()]);
}
