import {
  asSpaceId,
  AUDIO_TRANSCRIBE_MODES,
  AUDIT_PRINCIPAL_KINDS,
  createClientDeterministicId,
  ID_PREFIXES,
  isCaptureSource,
  isPlainRecord,
  isValidCaptureClient,
  type AUDIO_TRANSCRIBE_TARGETS,
  type AudioTranscribeMode,
  type AudioTranscribeResult,
  type CaptureSource,
  type SpaceId,
  type WhoAmIResponse,
  DOCUMENT_KINDS,
} from "@inkade/core";
import { MOBILE_CAPTURE_TARGETS } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, type InkadeClient } from "@inkade/sdk";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useInkadeClient } from "../api/client.ts";
import {
  isCaptureMorphMode,
  isCaptureTarget,
  type CaptureMorphMode,
  type CaptureTarget,
} from "../lib/capture-intent.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { resolveMobileCaptureClient } from "./capture-source-meta.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString, writeKvStringStrict } from "../storage/kv.ts";
import { registerMobileSessionPurgeListener } from "../storage/session-purge.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  registerVoiceAssetCleanupChecker,
  resolveVoiceTranscribePayloadOptions,
  resolveVoiceTranscribeTarget,
  transcribeVoiceCapture,
} from "./capture-media-executors.ts";
import type { NativeMediaAsset } from "./native-media-adapter.ts";

export interface QueuedVoiceCaptureSnapshot {
  readonly target: CaptureTarget;
  readonly captureMorphMode: CaptureMorphMode;
  readonly spaceId: SpaceId | undefined;
  readonly title: string | undefined;
  readonly tags: readonly string[];
  readonly userNotesMarkdown: string | undefined;
  readonly mode: AudioTranscribeMode | undefined;
  readonly captureSource?: CaptureSource | undefined;
  readonly captureClient?: string | undefined;
}

export interface QueuedVoiceCaptureRecord {
  readonly id: string;
  readonly baseUrl: string;
  readonly workspaceId: string;
  readonly principalKey: string;
  readonly asset: {
    readonly filename: string;
    readonly mimeType: string;
    readonly uri: string;
    readonly persistedUri?: string | undefined;
    readonly byteSize: number;
  };
  readonly snapshot: QueuedVoiceCaptureSnapshot;
  readonly createdAt: number;
}

interface ConnectedVoiceSessionIdentity {
  readonly baseUrl: string;
  readonly workspaceId: string;
  readonly principalKey: string;
}

const inMemoryAssetMap = new Map<string, NativeMediaAsset>();
const inFlightQueueIds = new Set<string>();
const inFlightAbortControllers = new Set<AbortController>();
let activeCaptureComposerCount = 0;
let queueIdSeq = 0;
let purgeEpoch = 0;

/** Monotonic epoch incremented on every mobile session purge so async uploads fail stale checks. */
export function getVoicePurgeEpoch(): number {
  return purgeEpoch;
}

/** Registers an AbortController aborted immediately when the mobile session is purged. */
export function createVoiceUploadAbortController(): {
  readonly controller: AbortController;
  readonly release: () => void;
} {
  const controller = new AbortController();
  inFlightAbortControllers.add(controller);
  return {
    controller,
    release: () => {
      inFlightAbortControllers.delete(controller);
    },
  };
}

export interface CorruptVoiceQueueDiagnostic {
  readonly key: string;
  readonly backupKey: string;
  readonly quarantinedAt: number;
  readonly error: string;
  readonly backupPersisted: boolean;
  readonly backupError?: string | undefined;
}

/**
 * Thrown when `MOBILE_KV_KEYS.pendingVoiceQueue` contains unparseable JSON.
 * Prevents overwriting unuploaded offline voice metadata with an empty queue.
 */
export class OfflineVoiceQueueCorruptError extends Error {
  readonly code = "OFFLINE_VOICE_QUEUE_CORRUPT" as const;
  readonly backupKey: string;
  readonly diagnostic: CorruptVoiceQueueDiagnostic;

  constructor(diagnostic: CorruptVoiceQueueDiagnostic, cause: unknown) {
    super(
      `Pending offline voice queue is corrupt; quarantined raw payload to ${diagnostic.backupKey} (${diagnostic.error})`,
      { cause },
    );
    this.name = "OfflineVoiceQueueCorruptError";
    this.backupKey = diagnostic.backupKey;
    this.diagnostic = diagnostic;
  }
}

let lastCorruptVoiceQueueDiagnostic: CorruptVoiceQueueDiagnostic | null = null;

/** Returns the most recent corrupt offline voice queue quarantine diagnostic, if any. */
export function getLastCorruptVoiceQueueDiagnostic(): CorruptVoiceQueueDiagnostic | null {
  return lastCorruptVoiceQueueDiagnostic;
}

function quarantineCorruptVoiceQueue(raw: string, err: unknown): never {
  const errorMessage = err instanceof Error ? err.message : String(err);
  let backupPersisted = false;
  let backupError: string | undefined;
  try {
    writeKvStringStrict(MOBILE_KV_KEYS.pendingVoiceQueueBackup, raw);
    backupPersisted = true;
  } catch (writeErr) {
    backupError = writeErr instanceof Error ? writeErr.message : String(writeErr);
  }
  const diagnostic: CorruptVoiceQueueDiagnostic = {
    key: MOBILE_KV_KEYS.pendingVoiceQueue,
    backupKey: MOBILE_KV_KEYS.pendingVoiceQueueBackup,
    quarantinedAt: Date.now(),
    error: errorMessage,
    backupPersisted,
    ...(backupError !== undefined ? { backupError } : {}),
  };
  lastCorruptVoiceQueueDiagnostic = diagnostic;
  console.warn("[mobile-capture] quarantined corrupt pending voice queue payload", diagnostic);
  throw new OfflineVoiceQueueCorruptError(diagnostic, err);
}

registerMobileSessionPurgeListener(() => {
  purgeEpoch += 1;
  lastCorruptVoiceQueueDiagnostic = null;
  for (const controller of inFlightAbortControllers) {
    controller.abort(new Error("Mobile session purged"));
  }
  inFlightAbortControllers.clear();
  const extraUris: string[] = [];
  for (const asset of inMemoryAssetMap.values()) {
    if (typeof asset.persistedUri === "string" && asset.persistedUri.trim().length > 0) {
      extraUris.push(asset.persistedUri);
    }
    if (typeof asset.uri === "string" && asset.uri.trim().length > 0) {
      extraUris.push(asset.uri);
    }
  }
  inMemoryAssetMap.clear();
  inFlightQueueIds.clear();
  return extraUris;
});

function normalizePersistedUri(persistedUri: string | undefined): string | undefined {
  if (typeof persistedUri !== "string") return undefined;
  const trimmed = persistedUri.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveEffectiveVoiceAssetUri(asset: {
  readonly uri: string;
  readonly persistedUri?: string | undefined;
}): string {
  return normalizePersistedUri(asset.persistedUri) ?? asset.uri.trim();
}

function countQueuedVoiceUriReferences(
  uri: string,
  options?: {
    readonly excludeId?: string | undefined;
    readonly records?: readonly QueuedVoiceCaptureRecord[] | undefined;
  },
): number {
  const cleanUri = uri.trim();
  if (!cleanUri) return 0;
  const records = options?.records ?? readAllQueuedVoiceRecords();
  let count = 0;
  for (const item of records) {
    if (options?.excludeId && item.id === options.excludeId) continue;
    if (resolveEffectiveVoiceAssetUri(item.asset) === cleanUri) {
      count += 1;
    }
  }
  return count;
}

/** Deletes a queued voice asset only when no other queue slot still references the same local file. */
export async function cleanupQueuedVoiceAssetIfUnreferenced(
  asset: NativeMediaAsset,
  options?: { readonly excludeId?: string | undefined },
): Promise<boolean> {
  if (!asset.cleanup) return false;
  const targetUri = resolveEffectiveVoiceAssetUri(asset);
  if (targetUri && countQueuedVoiceUriReferences(targetUri, options) > 0) {
    return false;
  }
  await Promise.resolve(asset.cleanup()).catch((err) => {
    console.warn("[mobile-capture] failed cleaning up unreferenced voice file", err);
  });
  return true;
}

registerVoiceAssetCleanupChecker((asset) => {
  const targetUri = resolveEffectiveVoiceAssetUri(asset);
  if (!targetUri) return true;
  try {
    return countQueuedVoiceUriReferences(targetUri) === 0;
  } catch (err) {
    if (err instanceof OfflineVoiceQueueCorruptError) {
      // Fail closed: never delete an audio file while the queue index cannot be parsed.
      return false;
    }
    throw err;
  }
});

function normalizeOptionalTrimmed(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim();
}

function resolvePrincipalKey(whoami: WhoAmIResponse): string | null {
  const userId = normalizeOptionalTrimmed(whoami.userId);
  const tokenId = normalizeOptionalTrimmed(whoami.tokenId);
  if (whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User) {
    if (userId) return `user:${userId}`;
    if (tokenId) return `token:${tokenId}`;
    return null;
  }
  if (tokenId) return `token:${tokenId}`;
  if (userId) return `user:${userId}`;
  return null;
}

function resolveConnectedSessionIdentity(): ConnectedVoiceSessionIdentity | null {
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") return null;
  const principalKey = resolvePrincipalKey(state.connection.whoami);
  if (!principalKey) return null;
  const workspaceId = state.activeWorkspaceId ?? state.connection.whoami.workspaceId;
  return {
    baseUrl: state.connection.baseUrl,
    workspaceId,
    principalKey,
  };
}

function matchesSession(
  record: QueuedVoiceCaptureRecord,
  session: ConnectedVoiceSessionIdentity,
): boolean {
  return (
    record.baseUrl === session.baseUrl &&
    record.workspaceId === session.workspaceId &&
    record.principalKey === session.principalKey
  );
}

function createPersistedFileCleanup(uri: string): () => Promise<void> {
  return async () => {
    try {
      const fs = await import("expo-file-system");
      const file = new fs.File(uri);
      if (file.exists) {
        file.delete();
      }
    } catch (err) {
      console.warn("[mobile-capture] failed cleaning up queued voice file", err);
    }
  };
}

function parseQueuedSnapshot(raw: Record<string, unknown>): QueuedVoiceCaptureSnapshot | null {
  if (!isCaptureTarget(raw.target) || !isCaptureMorphMode(raw.captureMorphMode)) {
    return null;
  }
  const spaceId = typeof raw.spaceId === "string" && raw.spaceId.trim() ? asSpaceId(raw.spaceId) : undefined;
  const title = typeof raw.title === "string" && raw.title.trim() ? raw.title : undefined;
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
  const userNotesMarkdown =
    typeof raw.userNotesMarkdown === "string" ? raw.userNotesMarkdown : undefined;
  const mode: AudioTranscribeMode | undefined = AUDIO_TRANSCRIBE_MODES.is(raw.mode)
    ? raw.mode
    : undefined;
  const captureSource = isCaptureSource(raw.captureSource) ? raw.captureSource : undefined;
  const captureClient =
    typeof raw.captureClient === "string" && isValidCaptureClient(raw.captureClient.trim())
      ? raw.captureClient.trim()
      : undefined;
  return {
    target: raw.target,
    captureMorphMode: raw.captureMorphMode,
    spaceId,
    title,
    tags,
    userNotesMarkdown,
    mode,
    ...(captureSource ? { captureSource } : {}),
    ...(captureClient ? { captureClient } : {}),
  };
}

function parseQueuedVoiceRecordItem(parsed: unknown): QueuedVoiceCaptureRecord | null {
  if (!isPlainRecord(parsed)) return null;
  if (
    typeof parsed.id !== "string" ||
    !parsed.id.trim() ||
    typeof parsed.baseUrl !== "string" ||
    !parsed.baseUrl.trim() ||
    typeof parsed.workspaceId !== "string" ||
    !parsed.workspaceId.trim() ||
    typeof parsed.principalKey !== "string" ||
    !parsed.principalKey.trim() ||
    typeof parsed.createdAt !== "number" ||
    !Number.isFinite(parsed.createdAt) ||
    !isPlainRecord(parsed.asset) ||
    !isPlainRecord(parsed.snapshot)
  ) {
    return null;
  }
  if (
    typeof parsed.asset.filename !== "string" ||
    typeof parsed.asset.mimeType !== "string" ||
    typeof parsed.asset.uri !== "string" ||
    typeof parsed.asset.byteSize !== "number" ||
    !Number.isFinite(parsed.asset.byteSize)
  ) {
    return null;
  }
  const snapshot = parseQueuedSnapshot(parsed.snapshot);
  if (!snapshot) return null;
  const assetPayload: QueuedVoiceCaptureRecord["asset"] = {
    filename: parsed.asset.filename,
    mimeType: parsed.asset.mimeType,
    uri: parsed.asset.uri,
    byteSize: parsed.asset.byteSize,
  };
  const persistedUri =
    typeof parsed.asset.persistedUri === "string" ? parsed.asset.persistedUri : undefined;
  return {
    id: parsed.id,
    baseUrl: parsed.baseUrl,
    workspaceId: parsed.workspaceId,
    principalKey: parsed.principalKey,
    asset: persistedUri !== undefined ? { ...assetPayload, persistedUri } : assetPayload,
    snapshot,
    createdAt: parsed.createdAt,
  };
}

function readAllQueuedVoiceRecords(): QueuedVoiceCaptureRecord[] {
  const raw = readKvString(MOBILE_KV_KEYS.pendingVoiceQueue);
  if (!raw) {
    inMemoryAssetMap.clear();
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      console.warn("[mobile-capture] ignoring non-array pending voice queue payload");
      return [];
    }
    const records: QueuedVoiceCaptureRecord[] = [];
    for (const item of parsed) {
      const record = parseQueuedVoiceRecordItem(item);
      if (record) records.push(record);
    }
    const liveIds = new Set(records.map((r) => r.id));
    for (const key of [...inMemoryAssetMap.keys()]) {
      if (!liveIds.has(key)) inMemoryAssetMap.delete(key);
    }
    return records;
  } catch (err) {
    quarantineCorruptVoiceQueue(raw, err);
  }
}

function writeAllQueuedVoiceRecords(records: readonly QueuedVoiceCaptureRecord[]): void {
  if (records.length === 0) {
    removeKvKey(MOBILE_KV_KEYS.pendingVoiceQueue);
    return;
  }
  writeKvString(MOBILE_KV_KEYS.pendingVoiceQueue, JSON.stringify(records));
}

function createNextQueueId(existing: readonly QueuedVoiceCaptureRecord[]): string {
  const used = new Set(existing.map((r) => r.id));
  let candidate = "";
  do {
    queueIdSeq += 1;
    const token = createClientDeterministicId(ID_PREFIXES.attachment)
      .slice(ID_PREFIXES.attachment.length + 1)
      .toLowerCase();
    candidate = `vq_${Date.now()}_${queueIdSeq}_${token}`;
  } while (used.has(candidate));
  return candidate;
}

function hydrateQueuedVoiceAsset(record: QueuedVoiceCaptureRecord): NativeMediaAsset {
  const inMemory = inMemoryAssetMap.get(record.id);
  if (inMemory) return inMemory;
  const persistedUri = normalizePersistedUri(record.asset.persistedUri);
  const targetUri = persistedUri ?? record.asset.uri.trim();
  return {
    filename: record.asset.filename,
    mimeType: record.asset.mimeType,
    uri: record.asset.uri,
    byteSize: record.asset.byteSize,
    ...(persistedUri ? { persistedUri } : {}),
    cleanup: createPersistedFileCleanup(targetUri),
  };
}

/** Registers an active `CaptureModalScreen` mount so background flush yields to the open composer. */
export function registerActiveCaptureComposer(): () => void {
  activeCaptureComposerCount += 1;
  return () => {
    activeCaptureComposerCount = Math.max(0, activeCaptureComposerCount - 1);
  };
}

function isCaptureComposerMounted(): boolean {
  return activeCaptureComposerCount > 0;
}

export function claimOfflineVoiceCaptureFlight(id: string): boolean {
  if (inFlightQueueIds.has(id)) return false;
  inFlightQueueIds.add(id);
  return true;
}

export function releaseOfflineVoiceCaptureFlight(id: string): void {
  inFlightQueueIds.delete(id);
}

/** Reads the oldest queued offline voice capture scoped to the currently connected session and principal. */
export function getQueuedVoiceCaptureForCurrentSession(): {
  readonly record: QueuedVoiceCaptureRecord;
  readonly asset: NativeMediaAsset;
} | null {
  const records = readAllQueuedVoiceRecords();
  if (records.length === 0) return null;
  const session = resolveConnectedSessionIdentity();
  if (!session) return null;
  const record = records.find((item) => matchesSession(item, session));
  if (!record) return null;
  return { record, asset: hydrateQueuedVoiceAsset(record) };
}

/** Appends (or replaces in place when `existingId` belongs to the same session) an offline voice capture. */
export function enqueueQueuedVoiceCapture(
  asset: NativeMediaAsset,
  snapshot: QueuedVoiceCaptureSnapshot,
  existingId?: string,
): QueuedVoiceCaptureRecord | null {
  const session = resolveConnectedSessionIdentity();
  if (!session) return null;
  const records = readAllQueuedVoiceRecords();
  const existingIndex = existingId ? records.findIndex((item) => item.id === existingId) : -1;
  if (existingIndex >= 0 && !matchesSession(records[existingIndex]!, session)) {
    return null;
  }
  const id = existingId ?? createNextQueueId(records);
  const mergeOpts = resolveVoiceTranscribePayloadOptions({
    mode: snapshot.mode,
    userNotesMarkdown: snapshot.userNotesMarkdown,
  });
  const record: QueuedVoiceCaptureRecord = {
    id,
    baseUrl: session.baseUrl,
    workspaceId: session.workspaceId,
    principalKey: session.principalKey,
    asset: {
      filename: asset.filename,
      mimeType: asset.mimeType,
      uri: asset.uri,
      ...(normalizePersistedUri(asset.persistedUri)
        ? { persistedUri: normalizePersistedUri(asset.persistedUri) }
        : {}),
      byteSize: asset.byteSize,
    },
    snapshot: {
      ...snapshot,
      userNotesMarkdown: mergeOpts.userNotesMarkdown,
      mode: mergeOpts.mode,
    },
    createdAt: existingIndex >= 0 ? records[existingIndex]!.createdAt : Date.now(),
  };
  const nextRecords =
    existingIndex >= 0
      ? records.map((item, idx) => (idx === existingIndex ? record : item))
      : [...records, record];
  inMemoryAssetMap.set(id, asset);
  writeAllQueuedVoiceRecords(nextRecords);
  return record;
}

/** Updates the stored draft skeleton/metadata on an existing offline-queued voice capture in place. */
export function updateQueuedVoiceCaptureSnapshot(
  id: string,
  snapshot: QueuedVoiceCaptureSnapshot,
): QueuedVoiceCaptureRecord | null {
  const session = resolveConnectedSessionIdentity();
  if (!session) return null;
  const existing = readAllQueuedVoiceRecords().find(
    (item) => item.id === id && matchesSession(item, session),
  );
  if (!existing) return null;
  return enqueueQueuedVoiceCapture(hydrateQueuedVoiceAsset(existing), snapshot, id);
}

/** Removes the queued voice capture from KV and deletes its local audio file when no other slot references it. */
export async function discardQueuedVoiceCapture(
  id: string,
  options?: { readonly deleteFile?: boolean | undefined },
): Promise<void> {
  const records = readAllQueuedVoiceRecords();
  const target = records.find((item) => item.id === id) ?? null;
  const remaining = records.filter((item) => item.id !== id);
  const asset = inMemoryAssetMap.get(id) ?? (target ? hydrateQueuedVoiceAsset(target) : null);
  inMemoryAssetMap.delete(id);
  inFlightQueueIds.delete(id);
  if (target !== null) {
    writeAllQueuedVoiceRecords(remaining);
  }
  const targetUri = asset ? resolveEffectiveVoiceAssetUri(asset) : null;
  const stillReferenced =
    targetUri !== null &&
    targetUri.length > 0 &&
    remaining.some((item) => resolveEffectiveVoiceAssetUri(item.asset) === targetUri);
  if (options?.deleteFile && asset?.cleanup && !stillReferenced) {
    await Promise.resolve(asset.cleanup()).catch((err) => {
      console.warn("[mobile-capture] failed deleting discarded voice recording", err);
    });
  }
}

export async function invalidateCachesAfterVoiceIngest(params: {
  readonly queryClient: QueryClient;
  readonly resolvedTarget:
    | typeof AUDIO_TRANSCRIBE_TARGETS.byKey.Daily
    | typeof AUDIO_TRANSCRIBE_TARGETS.byKey.Clip;
  readonly result: AudioTranscribeResult;
}): Promise<void> {
  const { queryClient, resolvedTarget, result } = params;
  const docId = result.document?.id;
  const invalidations =
    resolvedTarget === MOBILE_CAPTURE_TARGETS.byKey.Daily || result.node
      ? [
          ...inkadeInvalidations.documentChanged(queryClient, {
            ...(docId ? { documentId: docId } : {}),
            kind: DOCUMENT_KINDS.byKey.Outline,
          }),
          ...inkadeInvalidations.outlineChanged(queryClient, docId),
        ]
      : inkadeInvalidations.documentChanged(
          queryClient,
          docId
            ? {
                documentId: docId,
                ...(result.document?.kind ? { kind: result.document.kind } : {}),
              }
            : {},
        );
  await Promise.all(invalidations).catch((err) => {
    console.warn("[mobile-capture] best-effort cache invalidation failed after voice ingest", err);
  });
}

export async function flushPendingVoiceQueueInBackground(params: {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly onRetry: () => void;
}): Promise<void> {
  const startEpoch = purgeEpoch;
  const attemptedInPass = new Set<string>();
  while (
    purgeEpoch === startEpoch &&
    useAppStore.getState().isOnline &&
    useAppStore.getState().connection.status === "connected" &&
    !isCaptureComposerMounted()
  ) {
    const entry = getQueuedVoiceCaptureForCurrentSession();
    if (!entry || attemptedInPass.has(entry.record.id)) return;
    if (!claimOfflineVoiceCaptureFlight(entry.record.id)) return;
    attemptedInPass.add(entry.record.id);
    const uploadAbort = createVoiceUploadAbortController();
    try {
      const { record, asset } = entry;
      const { snapshot } = record;
      const mergeOpts = resolveVoiceTranscribePayloadOptions({
        mode: snapshot.mode,
        userNotesMarkdown: snapshot.userNotesMarkdown,
      });
      const showToast = useAppStore.getState().showToast;
      const hapticsEnabled = useAppStore.getState().hapticsEnabled;
      const outcome = await transcribeVoiceCapture({
        asset,
        client: params.client,
        isOnline: true,
        target: snapshot.target,
        captureMorphMode: snapshot.captureMorphMode,
        mode: mergeOpts.mode,
        userNotesMarkdown: mergeOpts.userNotesMarkdown,
        spaceId: snapshot.spaceId,
        title: snapshot.title,
        tags: snapshot.tags,
        captureSource: snapshot.captureSource ?? "mobile_voice",
        captureClient: snapshot.captureClient ?? resolveMobileCaptureClient(),
        showToast,
        t: params.t,
        cleanupAsset: (targetAsset) =>
          cleanupQueuedVoiceAssetIfUnreferenced(targetAsset, { excludeId: record.id }),
        onRetry: params.onRetry,
        signal: uploadAbort.controller.signal,
        isStale: () => purgeEpoch !== startEpoch,
      });
      if (purgeEpoch !== startEpoch) return;
      if (outcome.ok && outcome.result) {
        await discardQueuedVoiceCapture(record.id, { deleteFile: false });
        if (purgeEpoch !== startEpoch) return;
        const resolvedTarget = resolveVoiceTranscribeTarget(
          snapshot.target,
          snapshot.captureMorphMode,
          outcome.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes,
        );
        await invalidateCachesAfterVoiceIngest({
          queryClient: params.queryClient,
          resolvedTarget,
          result: outcome.result,
        });
        if (purgeEpoch !== startEpoch) return;
        useAppStore.getState().bumpWebRefresh();
        let successMsg = params.t("mobile.capture.savedInboxToast");
        if (outcome.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes) {
          successMsg = params.t("mobile.capture.voiceMergedToast");
        } else if (resolvedTarget === MOBILE_CAPTURE_TARGETS.byKey.Daily) {
          successMsg = params.t("mobile.capture.savedDailyToast");
        }
        showToast({ message: successMsg, tone: "success" });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
      } else if (!outcome.persistedAsset) {
        await discardQueuedVoiceCapture(record.id, { deleteFile: false });
      } else {
        return;
      }
    } finally {
      uploadAbort.release();
      releaseOfflineVoiceCaptureFlight(entry.record.id);
    }
  }
}

/**
 * Mounts once at the root app shell to flush any persisted offline voice capture (with its note
 * skeleton) when connectivity returns after the Capture modal was dismissed.
 */
export function useOfflineVoiceQueueFlush(): void {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const isOnline = useAppStore((s) => s.isOnline);
  const connectionStatus = useAppStore((s) => s.connection.status);
  const attemptedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!isOnline) {
      attemptedIdsRef.current.clear();
    }
  }, [isOnline]);

  useEffect(() => {
    if (!isOnline || !client || connectionStatus !== "connected" || isCaptureComposerMounted()) {
      return;
    }
    let entry: ReturnType<typeof getQueuedVoiceCaptureForCurrentSession>;
    try {
      entry = getQueuedVoiceCaptureForCurrentSession();
    } catch (err) {
      if (err instanceof OfflineVoiceQueueCorruptError) {
        console.warn("[mobile-capture] skipping background voice flush due to corrupt queue", err.diagnostic);
        return;
      }
      throw err;
    }
    if (!entry || attemptedIdsRef.current.has(entry.record.id)) return;
    attemptedIdsRef.current.add(entry.record.id);
    const triggerFlush = () => {
      void flushPendingVoiceQueueInBackground({
        client,
        queryClient,
        t,
        onRetry: triggerFlush,
      });
    };
    triggerFlush();
  }, [client, connectionStatus, isOnline, queryClient, t]);
}
