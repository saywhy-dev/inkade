import { asWorkspaceId, AUDIT_PRINCIPAL_KINDS, CORE_ENTITY_TYPES, SYNC_OP_NAMES } from "@inkade/core";
import {
  SharedFenceWriteBlockedError,
  type PlatformSessionAdapter,
  type RemoteRevocationResult,
  type SessionIdentity,
  type SupplementalEscapeDraft,
} from "@inkade/client-runtime/controllers";
import {
  computeSyncNamespace,
  type OutboxEscapeBundle,
  type OutboxMutationRecord,
} from "@inkade/sync-engine";
import {
  collectMobileRevocationDraftCandidates,
  flushAllMobileSafetyDrafts,
  getMobileDraftSafetyController,
  hashMobileDraftOwnerKey,
  inspectPersistedMobileCrashDraftEnvelope,
  parseMobileCrashDraftKvKey,
  quiesceMobileDraftSafetyController,
  readIsolatedOwnerDrafts,
  saveIsolatedOwnerDrafts,
  type MobileSafetyDraftPayload,
} from "../storage/draft-safety-store.ts";
import { listKvKeys, readKvString } from "../storage/kv.ts";
import {
  deleteMobileSyncNamespacePhysically,
  inspectSingleMobileSyncNamespace,
  listAccessibleMobileSyncDbNames,
} from "../storage/sync-sqlite-store.ts";
import { mobileZipArchiveCodec } from "../storage/zip-archive-codec.ts";
import { useAppStore } from "../store/app-store.ts";
import { createConfiguredInkadeClient } from "./mobile-client-factory.ts";
import {
  buildMobileSessionIdentity,
  cleanupCredentialsKvWebViewAndQueries,
  inspectPersistedFenceSync,
  mapRemoteAttemptToAdapterResult,
  writePersistedFenceSync,
} from "./mobile-session-storage.ts";
import {
  attemptRemoteSignOut,
  type RemoteSignOutAttempt,
} from "./mobile-sign-out-outcome.ts";
import type { OfflineSyncController } from "./offline-sync-controller.ts";

const DEFAULT_SIGN_OUT_REVOKE_TIMEOUT_MS = 3_000;

export interface MobileLifecycleRuntimeHooks {
  readonly getActiveNamespace: () => string;
  readonly flushEngineDrafts: () => Promise<void>;
  readonly interruptAndDisposeSession: () => Promise<void>;
  readonly getSyncController: () => OfflineSyncController;
}

export const mobileRuntimeHooks: MobileLifecycleRuntimeHooks = {
  getActiveNamespace: () => "default",
  flushEngineDrafts: () => Promise.resolve(),
  interruptAndDisposeSession: () => Promise.resolve(),
  getSyncController: () => {
    throw new Error("Mobile sync controller hooks have not been initialized");
  },
};

export function registerMobileLifecycleRuntimeHooks(
  hooks: Partial<MobileLifecycleRuntimeHooks>,
): void {
  Object.assign(mobileRuntimeHooks, hooks);
}

export interface MobileSignOutContext {
  lastAttempt: RemoteSignOutAttempt;
  clearCredentialsFn?: (() => Promise<void>) | undefined;
  revokeTimeoutMs?: number | undefined;
  clientFactory?: typeof createConfiguredInkadeClient | undefined;
  lastClearedDbNames: Set<string>;
}

export const mobileSignOutContext: MobileSignOutContext = {
  lastAttempt: "skipped",
  lastClearedDbNames: new Set<string>(),
};

const initialMobileFenceInspection = inspectPersistedFenceSync();

export const mobileLifecycleFenceState: {
  frozenGeneration: number | null;
  lastKnownMaxGeneration: number;
  controlledTransitionDepth: number;
} = {
  frozenGeneration: null,
  lastKnownMaxGeneration:
    initialMobileFenceInspection.status === "ok"
      ? initialMobileFenceInspection.fence.generation
      : 1,
  controlledTransitionDepth: 0,
};

const MOBILE_ESCAPE_BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const mobileEscapeTextEncoder = new TextEncoder();

function decodeMobileEscapeBase64(encoded: string): Uint8Array {
  const clean = encoded.replace(/[\r\n\s]/g, "");
  if (clean.length === 0) return new Uint8Array(0);
  let padding = 0;
  if (clean.endsWith("==")) padding = 2;
  else if (clean.endsWith("=")) padding = 1;
  const outputLen = Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  const out = new Uint8Array(outputLen);
  let offset = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = Math.max(0, MOBILE_ESCAPE_BASE64_ALPHABET.indexOf(clean[i] ?? "A"));
    const c1 = Math.max(0, MOBILE_ESCAPE_BASE64_ALPHABET.indexOf(clean[i + 1] ?? "A"));
    const c2 =
      clean[i + 2] === "="
        ? 0
        : Math.max(0, MOBILE_ESCAPE_BASE64_ALPHABET.indexOf(clean[i + 2] ?? "A"));
    const c3 =
      clean[i + 3] === "="
        ? 0
        : Math.max(0, MOBILE_ESCAPE_BASE64_ALPHABET.indexOf(clean[i + 3] ?? "A"));
    if (offset < outputLen) {
      out[offset] = (c0 << 2) | (c1 >> 4);
      offset += 1;
    }
    if (offset < outputLen) {
      out[offset] = ((c1 & 0x0f) << 4) | (c2 >> 2);
      offset += 1;
    }
    if (offset < outputLen) {
      out[offset] = ((c2 & 0x03) << 6) | c3;
      offset += 1;
    }
  }
  return out;
}

function sanitizeMobileEscapeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, "_")
    .replace(/\.\.+/g, "_");
  return cleaned.length > 0 ? cleaned : fallback;
}

function assignUniqueMobileEscapePath(
  files: Record<string, Uint8Array>,
  basePathWithoutExt: string,
  ext: string,
): string {
  const candidate = `${basePathWithoutExt}${ext}`;
  if (!(candidate in files)) return candidate;
  let suffix = 2;
  while (`${basePathWithoutExt}-${suffix}${ext}` in files) suffix += 1;
  return `${basePathWithoutExt}-${suffix}${ext}`;
}

function collectMobileSupplementalEscapeDrafts(): SupplementalEscapeDraft[] {
  const byDocId = new Map<string, SupplementalEscapeDraft>();
  const registerPayload = (payload: MobileSafetyDraftPayload, fallbackOwnerKey?: string): void => {
    const docId = payload.docId.trim();
    if (!docId) return;
    const ownerTag = (payload.ownerKey ?? fallbackOwnerKey)?.trim() || "legacy";
    const updatedAt =
      Number.isFinite(payload.updatedAt) && payload.updatedAt > 0
        ? new Date(payload.updatedAt).toISOString()
        : new Date().toISOString();
    byDocId.set(`${ownerTag}::${docId}`, {
      id: `draft:${docId}`,
      title: payload.title?.trim() || docId,
      contentMarkdown: payload.markdown,
      updatedAt,
    });
  };
  const snapshot = getMobileDraftSafetyController().getSnapshot();
  for (const entity of Object.values(snapshot.entities)) {
    const payload = entity.pendingDraft ?? entity.lastAcknowledgedDraft?.payload;
    if (payload) registerPayload(payload, entity.ownerKey);
  }
  for (const key of listKvKeys()) {
    const parsedKey = parseMobileCrashDraftKvKey(key);
    if (!parsedKey) continue;
    const raw = readKvString(key);
    const inspection = inspectPersistedMobileCrashDraftEnvelope(raw, parsedKey.docId, key);
    if (inspection.status === "missing") continue;
    if (inspection.status === "corrupt") {
      // Preserve raw corrupt crash draft contents in escape exports instead of silently dropping them.
      if (!byDocId.has(key)) {
        byDocId.set(key, {
          id: `draft:${parsedKey.docId}`,
          title: `${parsedKey.docId} (corrupt:${inspection.reason})`,
          contentMarkdown: inspection.raw,
          updatedAt: new Date().toISOString(),
        });
      }
      continue;
    }
    const ownerTag = inspection.envelope.ownerKey?.trim() || parsedKey.ownerHash || "legacy";
    if (byDocId.has(`${ownerTag}::${parsedKey.docId}`)) continue;
    registerPayload(inspection.envelope, inspection.envelope.ownerKey);
  }
  return [...byDocId.values()];
}

interface MobileEscapeDraftEntry {
  readonly entityId: string;
  readonly clientSeq: number;
  readonly markdown: string;
}

function collectMobileBundleDraftEntries(bundle: OutboxEscapeBundle): MobileEscapeDraftEntry[] {
  const entries: MobileEscapeDraftEntry[] = [];
  const formatRecord = (
    record: OutboxMutationRecord | OutboxEscapeBundle["deadLetters"][number],
    source: "outbox" | "dead_letter",
  ): MobileEscapeDraftEntry | null => {
    const op = record.op;
    const status = source === "outbox" ? (record as OutboxMutationRecord).status : "dead_letter";
    if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      const title = op.payload.title?.trim() || op.entityId;
      const body = op.payload.contentMarkdown ?? "";
      return {
        entityId: op.entityId,
        clientSeq: record.clientSeq,
        markdown: [
          `<!-- inkade-escape: source=${source} mutationId=${record.mutationId} seq=${record.clientSeq} status=${status} entityId=${op.entityId} -->`,
          `# ${title}`,
          "",
          body,
        ].join("\n"),
      };
    }
    if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
      const conflict = source === "outbox" ? (record as OutboxMutationRecord).conflictDetail : undefined;
      const sent = source === "outbox" ? (record as OutboxMutationRecord).sentContentSnapshot : undefined;
      const body = op.contentMarkdown ?? sent ?? conflict?.localContentMarkdown ?? "";
      return {
        entityId: op.documentId,
        clientSeq: record.clientSeq,
        markdown: [
          `<!-- inkade-escape: source=${source} mutationId=${record.mutationId} seq=${record.clientSeq} status=${status} entityId=${op.documentId} -->`,
          body,
        ].join("\n"),
      };
    }
    return null;
  };
  for (const record of bundle.mutations) {
    const entry = formatRecord(record, "outbox");
    if (entry) entries.push(entry);
  }
  for (const record of bundle.deadLetters) {
    const entry = formatRecord(record, "dead_letter");
    if (entry) entries.push(entry);
  }
  return entries;
}

function buildMobileEscapeArchiveFiles(
  bundles: readonly OutboxEscapeBundle[],
  supplementalDrafts: readonly SupplementalEscapeDraft[],
): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const prefixNamespaces = bundles.length > 1;
  for (const bundle of bundles) {
    const prefix = prefixNamespaces
      ? `namespace-${sanitizeMobileEscapeSegment(bundle.namespace, "ns")}/`
      : "";
    const drafts = collectMobileBundleDraftEntries(bundle);
    files[`${prefix}README.txt`] = mobileEscapeTextEncoder.encode(
      `Inkade Offline Outbox Escape Export\nNamespace: ${bundle.namespace}\nExportedAt: ${bundle.exportedAt}\nMutations: ${bundle.mutations.length}\nDeadLetters: ${bundle.deadLetters.length}\nAttachments: ${bundle.pendingBlobs.length}\nDrafts: ${drafts.length}\n`,
    );
    const manifest = {
      exportedAt: bundle.exportedAt,
      namespace: bundle.namespace,
      mutations: bundle.mutations,
      deadLetters: bundle.deadLetters,
      pendingBlobs: bundle.pendingBlobs.map((blob) => {
        const { base64: _omitBase64, ...meta } = blob;
        return meta;
      }),
    };
    files[`${prefix}outbox-manifest.json`] = mobileEscapeTextEncoder.encode(
      JSON.stringify(manifest, null, 2),
    );
    for (const draft of drafts) {
      const safeId = sanitizeMobileEscapeSegment(draft.entityId, "document");
      const zipPath = assignUniqueMobileEscapePath(
        files,
        `${prefix}drafts/${draft.clientSeq}-${safeId}`,
        ".md",
      );
      files[zipPath] = mobileEscapeTextEncoder.encode(draft.markdown);
    }
    for (const blob of bundle.pendingBlobs) {
      const safeId = sanitizeMobileEscapeSegment(blob.attachmentId, "attachment");
      const safeName = sanitizeMobileEscapeSegment(blob.filename, "attachment.bin");
      const basePath = `${prefix}attachments/${safeId}-${safeName}`;
      const finalPath =
        basePath in files ? assignUniqueMobileEscapePath(files, basePath, "") : basePath;
      files[finalPath] = decodeMobileEscapeBase64(blob.base64);
    }
  }
  if (supplementalDrafts.length > 0) {
    files["supplemental-drafts.json"] = mobileEscapeTextEncoder.encode(
      JSON.stringify({ drafts: supplementalDrafts }, null, 2),
    );
    for (const draft of supplementalDrafts) {
      const safeId = sanitizeMobileEscapeSegment(draft.id, "draft");
      const zipPath = assignUniqueMobileEscapePath(files, `drafts/local-${safeId}`, ".md");
      files[zipPath] = mobileEscapeTextEncoder.encode(
        `# ${draft.title || draft.id}\n\n${draft.contentMarkdown}`,
      );
    }
  }
  if (!("README.txt" in files)) {
    files["README.txt"] = mobileEscapeTextEncoder.encode(
      `Inkade Offline Escape Export\nNamespaces: ${bundles.length}\nSupplementalDrafts: ${supplementalDrafts.length}\n`,
    );
  } else if (supplementalDrafts.length > 0) {
    const existingReadme = new TextDecoder().decode(files["README.txt"]);
    files["README.txt"] = mobileEscapeTextEncoder.encode(
      `${existingReadme}SupplementalDrafts: ${supplementalDrafts.length}\n`,
    );
  }
  return files;
}

async function persistMobileEscapeArchive(
  bytes: Uint8Array,
  filename: string,
): Promise<string | null> {
  try {
    const fs = await import("expo-file-system");
    const file = new fs.File(fs.Paths.document, filename);
    if (typeof file.create === "function") {
      try {
        file.create({ overwrite: true, intermediates: true });
      } catch {
        // intentional-fallback: file creation may reject for existing mocks; write still overwrites when supported.
      }
    }
    if (typeof file.write === "function") {
      await file.write(bytes);
      return file.uri;
    }
  } catch (error) {
    console.warn("[mobile-session-adapter] failed persisting escape archive", error);
  }
  return null;
}

export async function exportMobileProtocolMismatchEscapeArchive(options?: {
  readonly bundles?: readonly OutboxEscapeBundle[] | undefined;
}): Promise<{
  readonly filename: string;
  readonly byteSize: number;
  readonly namespaces: number;
  readonly mutations: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly supplementalDrafts: number;
  readonly bytes: Uint8Array;
  readonly deliveredUri: string | null;
}> {
  const draftSafety = getMobileDraftSafetyController();
  try {
    await draftSafety.flushNow("manual");
  } catch (error) {
    console.warn("[mobile-session-adapter] failed flushing draft safety before escape export", error);
  }
  let bundles = options?.bundles;
  if (!bundles) {
    const adapter = createMobilePlatformSessionAdapter(() => 0);
    const namespaces = await adapter.listNamespaces();
    const collected: OutboxEscapeBundle[] = [];
    for (const namespace of namespaces) {
      collected.push(await adapter.exportEscapeBundle(namespace));
    }
    bundles = collected;
  }
  const supplementalDrafts = collectMobileSupplementalEscapeDrafts();
  if (bundles.length === 0 && supplementalDrafts.length === 0) {
    throw new Error("No namespace or local draft is available to export");
  }
  const bytes = mobileZipArchiveCodec.zip(
    buildMobileEscapeArchiveFiles(bundles, supplementalDrafts),
  );
  const exportedAt = new Date().toISOString();
  const filename = `inkade-escape-${exportedAt.replace(/[:.]/g, "-")}.zip`;
  const deliveredUri = await persistMobileEscapeArchive(bytes, filename);
  const counts = bundles.reduce(
    (acc, bundle) => ({
      mutations: acc.mutations + bundle.mutations.length,
      deadLetters: acc.deadLetters + bundle.deadLetters.length,
      attachments: acc.attachments + bundle.pendingBlobs.length,
    }),
    { mutations: 0, deadLetters: 0, attachments: 0 },
  );
  return {
    filename,
    byteSize: bytes.byteLength,
    namespaces: bundles.length,
    mutations: counts.mutations,
    deadLetters: counts.deadLetters,
    attachments: counts.attachments,
    supplementalDrafts: supplementalDrafts.length,
    bytes,
    deliveredUri,
  };
}

export function resolveCurrentIdentityFromStore(): SessionIdentity | null {
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") return null;
  return buildMobileSessionIdentity(state.connection, state.activeWorkspaceId);
}

export async function listTargetMobileDbNames(
  extraNamespaces: readonly string[] = [],
  persistedCache?: Set<string>,
): Promise<readonly string[]> {
  const activeNs = mobileRuntimeHooks.getActiveNamespace();
  const { all, persisted } = await listAccessibleMobileSyncDbNames([activeNs, ...extraNamespaces]);
  if (persistedCache) {
    persistedCache.clear();
    for (const db of persisted) persistedCache.add(db);
  }
  return all;
}

async function invokeRemoteRevocationForCurrentSession(): Promise<RemoteRevocationResult> {
  const state = useAppStore.getState();
  const conn = state.connection;
  if (conn.status !== "connected") {
    mobileSignOutContext.lastAttempt = "skipped";
    return { status: "skipped" };
  }
  const workspaceId = state.activeWorkspaceId ?? conn.whoami.workspaceId;
  const makeClient = mobileSignOutContext.clientFactory ?? createConfiguredInkadeClient;
  const timeoutMs = mobileSignOutContext.revokeTimeoutMs ?? DEFAULT_SIGN_OUT_REVOKE_TIMEOUT_MS;
  const client = makeClient(conn.baseUrl, conn.authMode, conn.token, workspaceId);
  const attempt = await attemptRemoteSignOut(
    () =>
      conn.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? client.tokens.revokeSelf() : client.auth.signOut(),
    timeoutMs,
  );
  mobileSignOutContext.lastAttempt = attempt;
  return mapRemoteAttemptToAdapterResult(attempt);
}

export function createMobilePlatformSessionAdapter(
  getCurrentGeneration: () => number,
): PlatformSessionAdapter {
  const persistedCache = new Set<string>();
  return {
    ephemeralIsolated: false,
    archiveCodec: mobileZipArchiveCodec,
    listNamespaces() {
      return listTargetMobileDbNames([], persistedCache);
    },
    listNamespacesForIdentity(identity) {
      const computed = computeSyncNamespace({
        serverOrigin: identity.endpoint,
        serverInstanceId: null,
        workspaceId: asWorkspaceId(identity.workspaceId ?? "default"),
        principalId: identity.accountId,
      });
      return listTargetMobileDbNames([computed], persistedCache);
    },
    freezeWrites(generation) {
      mobileLifecycleFenceState.frozenGeneration = generation;
    },
    releaseWrites(generation) {
      if (
        mobileLifecycleFenceState.frozenGeneration !== null &&
        mobileLifecycleFenceState.frozenGeneration <= generation
      ) {
        mobileLifecycleFenceState.frozenGeneration = null;
      }
    },
    async flushAllDrafts() {
      const summary = await flushAllMobileSafetyDrafts("sign_out");
      if (summary.failed > 0) {
        throw new Error(summary.errors.map((e) => e.error).join("; "));
      }
      await mobileRuntimeHooks.flushEngineDrafts();
    },
    async inspectNamespace(dbName) {
      const counts = await inspectSingleMobileSyncNamespace(dbName);
      return counts;
    },
    inspectSupplementalDraftsAndCreateQueues() {
      const entityIds = new Set<string>();
      const snap = getMobileDraftSafetyController().getSnapshot();
      for (const entry of Object.values(snap.entities)) {
        if (entry.dirty) {
          const ownerTag = entry.ownerKey ? hashMobileDraftOwnerKey(entry.ownerKey) : "legacy";
          entityIds.add(`${ownerTag}:${entry.entityId}`);
        }
      }
      for (const key of listKvKeys()) {
        const parsedKey = parseMobileCrashDraftKvKey(key);
        if (!parsedKey) continue;
        if (readKvString(key) === null) continue;
        entityIds.add(`${parsedKey.ownerHash ?? "legacy"}:${parsedKey.docId}`);
      }
      return Promise.resolve({ localDrafts: entityIds.size, createQueueItems: 0 });
    },
    async syncActive() {
      const controller = mobileRuntimeHooks.getSyncController();
      await controller.flushOfflineQueueNow(false);
    },
    async exportEscapeBundle(dbName) {
      const {
        createMobileSharedSyncStores,
        getSharedMobileSyncStores,
        isMobileSyncDbOpenedInProcess,
        openRawMobileSqliteExecutor,
      } = await import("../storage/sync-sqlite-store.ts");
      if (isMobileSyncDbOpenedInProcess(dbName)) {
        const stores = await getSharedMobileSyncStores(dbName, dbName);
        return stores.outboxStore.exportEscapeBundle();
      }
      const opened = await openRawMobileSqliteExecutor(dbName);
      try {
        return await createMobileSharedSyncStores(opened.executor, dbName).outboxStore.exportEscapeBundle();
      } finally {
        await opened.close();
      }
    },
    exportSupplementalEscapeDrafts() {
      return Promise.resolve(collectMobileSupplementalEscapeDrafts());
    },
    deliverBackup() {
      // Mobile backup delivery happens on explicit export trigger.
    },
    revokeRemoteSession() {
      return invokeRemoteRevocationForCurrentSession();
    },
    async clearCredentialsAndCaches() {
      quiesceMobileDraftSafetyController();
      await cleanupCredentialsKvWebViewAndQueries({
        clearCredentialsFn: mobileSignOutContext.clearCredentialsFn,
        interruptAndDisposeSession: () => mobileRuntimeHooks.interruptAndDisposeSession(),
      });
    },
    async deleteNamespaceStoragePhysically(dbName) {
      await deleteMobileSyncNamespacePhysically(dbName, {
        persisted: persistedCache.has(dbName) ? true : undefined,
      });
      mobileSignOutContext.lastClearedDbNames.add(dbName);
    },
    persistGenerationFence(fence) {
      writePersistedFenceSync(fence);
      mobileLifecycleFenceState.lastKnownMaxGeneration = Math.max(
        mobileLifecycleFenceState.lastKnownMaxGeneration,
        fence.generation,
      );
      return Promise.resolve();
    },
    readPersistedGenerationFence() {
      const inspection = inspectPersistedFenceSync();
      if (inspection.status === "corrupt") {
        return Promise.reject(
          new SharedFenceWriteBlockedError(
            `Persisted mobile generation fence is corrupt (${inspection.reason}): ${inspection.detail}`,
          ),
        );
      }
      return Promise.resolve(inspection.status === "ok" ? inspection.fence : null);
    },
    broadcastGenerationFence(generation) {
      mobileLifecycleFenceState.lastKnownMaxGeneration = Math.max(
        mobileLifecycleFenceState.lastKnownMaxGeneration,
        generation,
      );
      return Promise.resolve();
    },
    collectRevocationDraftCandidates(identity) {
      return collectMobileRevocationDraftCandidates(identity);
    },
    isolateOwnerPersonalDrafts(input) {
      saveIsolatedOwnerDrafts(input);
      return Promise.resolve();
    },
    readOwnerIsolatedDrafts(ownerKey) {
      return Promise.resolve(readIsolatedOwnerDrafts(ownerKey));
    },
    pauseTransport() {
      mobileLifecycleFenceState.frozenGeneration = getCurrentGeneration();
    },
    recordClosedSetAudit() {
      // Audit trail persisted via generation fence & telemetry hooks.
    },
  };
}
