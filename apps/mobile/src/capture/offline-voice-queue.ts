import {
  asSpaceId,
  isCaptureSource,
  isPlainRecord,
  isValidCaptureClient,
  type AudioTranscribeMode,
  type AudioTranscribeResult,
  type CaptureSource,
  type SpaceId,
} from "@inkade/core";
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
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  resolveVoiceTranscribePayloadOptions,
  resolveVoiceTranscribeTarget,
  transcribeVoiceCapture,
} from "./capture-media-executors.ts";
import type { NativeMediaAsset } from "./native-media-adapter.ts";

const PENDING_VOICE_QUEUE_KV_KEY = "inkade:mobile:pending-voice-queue";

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

const inMemoryAssetMap = new Map<string, NativeMediaAsset>();
const inFlightQueueIds = new Set<string>();
let activeCaptureComposerCount = 0;

function resolveConnectedSessionIdentity(): {
  readonly baseUrl: string;
  readonly workspaceId: string;
} | null {
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") return null;
  const workspaceId = state.activeWorkspaceId ?? state.connection.whoami.workspaceId;
  return {
    baseUrl: state.connection.baseUrl,
    workspaceId,
  };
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
  const mode: AudioTranscribeMode | undefined =
    raw.mode === "merge_notes" || raw.mode === "raw_only" ? raw.mode : undefined;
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

function parseQueuedVoiceRecord(raw: string | null): QueuedVoiceCaptureRecord | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return null;
    if (
      typeof parsed.id !== "string" ||
      typeof parsed.baseUrl !== "string" ||
      typeof parsed.workspaceId !== "string" ||
      typeof parsed.createdAt !== "number" ||
      !isPlainRecord(parsed.asset) ||
      !isPlainRecord(parsed.snapshot)
    ) {
      return null;
    }
    if (
      typeof parsed.asset.filename !== "string" ||
      typeof parsed.asset.mimeType !== "string" ||
      typeof parsed.asset.uri !== "string" ||
      typeof parsed.asset.byteSize !== "number"
    ) {
      return null;
    }
    const snapshot = parseQueuedSnapshot(parsed.snapshot);
    if (!snapshot) return null;
    return {
      id: parsed.id,
      baseUrl: parsed.baseUrl,
      workspaceId: parsed.workspaceId,
      asset: {
        filename: parsed.asset.filename,
        mimeType: parsed.asset.mimeType,
        uri: parsed.asset.uri,
        ...(typeof parsed.asset.persistedUri === "string"
          ? { persistedUri: parsed.asset.persistedUri }
          : {}),
        byteSize: parsed.asset.byteSize,
      },
      snapshot,
      createdAt: parsed.createdAt,
    };
  } catch (err) {
    console.warn("[mobile-capture] failed parsing queued voice record", err);
    return null;
  }
}

function hydrateQueuedVoiceAsset(record: QueuedVoiceCaptureRecord): NativeMediaAsset {
  const inMemory = inMemoryAssetMap.get(record.id);
  if (inMemory) return inMemory;
  const targetUri = record.asset.persistedUri ?? record.asset.uri;
  return {
    filename: record.asset.filename,
    mimeType: record.asset.mimeType,
    uri: record.asset.uri,
    byteSize: record.asset.byteSize,
    ...(record.asset.persistedUri ? { persistedUri: record.asset.persistedUri } : {}),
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

/** Reads the queued offline voice capture scoped to the currently connected workspace session. */
export function getQueuedVoiceCaptureForCurrentSession(): {
  readonly record: QueuedVoiceCaptureRecord;
  readonly asset: NativeMediaAsset;
} | null {
  const raw = readKvString(PENDING_VOICE_QUEUE_KV_KEY);
  if (!raw) {
    inMemoryAssetMap.clear();
    return null;
  }
  const session = resolveConnectedSessionIdentity();
  if (!session) return null;
  const record = parseQueuedVoiceRecord(raw);
  if (!record) return null;
  if (record.baseUrl !== session.baseUrl || record.workspaceId !== session.workspaceId) {
    return null;
  }
  return { record, asset: hydrateQueuedVoiceAsset(record) };
}

/** Persists an offline-recorded voice asset together with its capture skeleton snapshot. */
export function enqueueQueuedVoiceCapture(
  asset: NativeMediaAsset,
  snapshot: QueuedVoiceCaptureSnapshot,
  existingId?: string,
): QueuedVoiceCaptureRecord | null {
  const session = resolveConnectedSessionIdentity();
  if (!session) return null;
  const id = existingId ?? `vq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const mergeOpts = resolveVoiceTranscribePayloadOptions({
    mode: snapshot.mode,
    userNotesMarkdown: snapshot.userNotesMarkdown,
  });
  const record: QueuedVoiceCaptureRecord = {
    id,
    baseUrl: session.baseUrl,
    workspaceId: session.workspaceId,
    asset: {
      filename: asset.filename,
      mimeType: asset.mimeType,
      uri: asset.uri,
      ...(asset.persistedUri ? { persistedUri: asset.persistedUri } : {}),
      byteSize: asset.byteSize,
    },
    snapshot: {
      ...snapshot,
      userNotesMarkdown: mergeOpts.userNotesMarkdown,
      mode: mergeOpts.mode,
    },
    createdAt: Date.now(),
  };
  inMemoryAssetMap.set(id, asset);
  writeKvString(PENDING_VOICE_QUEUE_KV_KEY, JSON.stringify(record));
  return record;
}

/** Updates the stored draft skeleton/metadata on an existing offline-queued voice capture. */
export function updateQueuedVoiceCaptureSnapshot(
  id: string,
  snapshot: QueuedVoiceCaptureSnapshot,
): QueuedVoiceCaptureRecord | null {
  const existing = getQueuedVoiceCaptureForCurrentSession();
  if (!existing || existing.record.id !== id) return null;
  return enqueueQueuedVoiceCapture(existing.asset, snapshot, id);
}

/** Removes the queued voice capture from KV and optionally deletes its local audio file. */
export async function discardQueuedVoiceCapture(
  id: string,
  options?: { readonly deleteFile?: boolean | undefined },
): Promise<void> {
  const current = parseQueuedVoiceRecord(readKvString(PENDING_VOICE_QUEUE_KV_KEY));
  const asset = inMemoryAssetMap.get(id) ?? (current?.id === id ? hydrateQueuedVoiceAsset(current) : null);
  inMemoryAssetMap.delete(id);
  inFlightQueueIds.delete(id);
  if (current?.id === id) {
    removeKvKey(PENDING_VOICE_QUEUE_KV_KEY);
  }
  if (options?.deleteFile && asset?.cleanup) {
    await Promise.resolve(asset.cleanup()).catch((err) => {
      console.warn("[mobile-capture] failed deleting discarded voice recording", err);
    });
  }
}

export async function invalidateCachesAfterVoiceIngest(params: {
  readonly queryClient: QueryClient;
  readonly resolvedTarget: "daily" | "clip";
  readonly result: AudioTranscribeResult;
}): Promise<void> {
  const { queryClient, resolvedTarget, result } = params;
  const docId = result.document?.id;
  const invalidations =
    resolvedTarget === "daily" || result.node
      ? [
          ...inkadeInvalidations.documentChanged(queryClient, {
            ...(docId ? { documentId: docId } : {}),
            kind: "outline",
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

async function flushPendingVoiceQueueInBackground(params: {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly onRetry: () => void;
}): Promise<void> {
  const entry = getQueuedVoiceCaptureForCurrentSession();
  if (!entry) return;
  if (!claimOfflineVoiceCaptureFlight(entry.record.id)) return;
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
      onRetry: params.onRetry,
    });
    if (outcome.ok && outcome.result) {
      await discardQueuedVoiceCapture(record.id, { deleteFile: false });
      const resolvedTarget = resolveVoiceTranscribeTarget(
        snapshot.target,
        snapshot.captureMorphMode,
        outcome.mode === "merge_notes",
      );
      await invalidateCachesAfterVoiceIngest({
        queryClient: params.queryClient,
        resolvedTarget,
        result: outcome.result,
      });
      useAppStore.getState().bumpWebRefresh();
      let successMsg = params.t("mobile.capture.savedInboxToast");
      if (outcome.mode === "merge_notes") {
        successMsg = params.t("mobile.capture.voiceMergedToast");
      } else if (resolvedTarget === "daily") {
        successMsg = params.t("mobile.capture.savedDailyToast");
      }
      showToast({ message: successMsg, tone: "success" });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
    } else if (!outcome.persistedAsset) {
      await discardQueuedVoiceCapture(record.id, { deleteFile: false });
    }
  } finally {
    releaseOfflineVoiceCaptureFlight(entry.record.id);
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
    const entry = getQueuedVoiceCaptureForCurrentSession();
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
