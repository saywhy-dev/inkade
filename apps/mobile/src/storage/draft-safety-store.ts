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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseEnvelope(raw: string | null, expectedDocId: string): PersistedMobileCrashDraftEnvelope | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn(`[mobile-draft-safety] invalid crash draft JSON for ${expectedDocId}`, error);
    return null;
  }
  if (!isRecord(parsed)) return null;
  const docId = typeof parsed.docId === "string" ? parsed.docId : "";
  const baseVersion = typeof parsed.baseVersion === "number" ? parsed.baseVersion : Number.NaN;
  const markdown = typeof parsed.markdown === "string" ? parsed.markdown : null;
  const updatedAt = typeof parsed.updatedAt === "number" ? parsed.updatedAt : Number.NaN;
  if (
    docId !== expectedDocId ||
    !Number.isFinite(baseVersion) ||
    baseVersion < 0 ||
    markdown === null ||
    !Number.isFinite(updatedAt) ||
    updatedAt <= 0
  ) {
    return null;
  }
  const origin =
    parsed.origin === "local_standalone" ||
    parsed.origin === "server_replica_edit" ||
    parsed.origin === "server_readonly_replica" ||
    parsed.origin === "cached_attachment" ||
    parsed.origin === "credential"
      ? parsed.origin
      : undefined;
  return {
    docId,
    baseVersion: Math.floor(baseVersion),
    markdown,
    updatedAt: Math.floor(updatedAt),
    title: typeof parsed.title === "string" ? parsed.title : undefined,
    origin,
    derivedFromServerReplica:
      typeof parsed.derivedFromServerReplica === "boolean" ? parsed.derivedFromServerReplica : undefined,
    serverEntityId:
      typeof parsed.serverEntityId === "string" || parsed.serverEntityId === null
        ? parsed.serverEntityId
        : undefined,
    spaceId: typeof parsed.spaceId === "string" ? parsed.spaceId : undefined,
    ownerKey: typeof parsed.ownerKey === "string" ? parsed.ownerKey : undefined,
    revision: typeof parsed.revision === "number" && Number.isFinite(parsed.revision) ? parsed.revision : undefined,
    namespace: typeof parsed.namespace === "string" ? parsed.namespace : undefined,
    savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : undefined,
  };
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
        const envelope = parseEnvelope(kv.read(key), docId);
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
    console.warn("[mobile-draft-safety] invalid isolated draft JSON", error);
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const results: IsolatedOwnerDraft[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) continue;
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
    }
  }
  return results;
}

export function saveIsolatedOwnerDrafts(
  input: IsolateOwnerDraftsInput,
  kv: MobileDraftKvDriver = DEFAULT_KV_DRIVER,
): void {
  const existing = parseIsolatedDraftsJson(
    kv.read(buildIsolatedDraftStorageKey(input.ownerKey)),
    input.ownerKey,
  );
  const byId = new Map<string, IsolatedOwnerDraft>();
  for (const draft of existing) {
    byId.set(draft.id, draft);
  }
  for (const draft of input.drafts) {
    if (draft.ownerKey !== input.ownerKey) continue;
    byId.set(draft.id, draft);
  }
  kv.write(buildIsolatedDraftStorageKey(input.ownerKey), JSON.stringify([...byId.values()]));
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
    const envelope = parseEnvelope(kv.read(key), docId);
    if (!envelope) continue;
    registerPayload(envelope, envelope.ownerKey ?? identity.ownerKey);
  }

  return Promise.resolve([...byId.values()]);
}
