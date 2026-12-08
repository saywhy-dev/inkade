import type { AttachmentId } from "@inkade/core";
import type { SyncEngine } from "@inkade/sync-engine";
import {
  getEffectiveServerBaseUrl,
  getSidecarSecret,
  getStoredBearerToken,
} from "./api.ts";
import {
  invokeUrlMethod,
  resolveWithRetries,
  revokeEntry,
} from "./attachment-resolver/blob-cache.ts";
import {
  useResolvedAttachmentUrl,
  useResolveDomAttachmentImages,
} from "./attachment-resolver/dom-hooks.ts";
import {
  extractAttachmentIdFromDownloadUrl,
  notifyAttachmentMetaReady,
  subscribeAttachmentMetaReady,
  type AttachmentReadyListener,
  type CachedBlobEntry,
  type CreateInkadeAttachmentResolverOptions,
  type InFlightTask,
  type InkadeAttachmentResolver,
  type ResolvedAttachmentState,
  type ResolverState,
  type StageOfflineImageAttachmentInput,
  type StageOfflineImageAttachmentResult,
} from "./attachment-resolver/types-and-events.ts";

export {
  extractAttachmentIdFromDownloadUrl,
  notifyAttachmentMetaReady,
  subscribeAttachmentMetaReady,
  useResolvedAttachmentUrl,
  useResolveDomAttachmentImages,
  type AttachmentReadyListener,
  type CreateInkadeAttachmentResolverOptions,
  type InkadeAttachmentResolver,
  type ResolvedAttachmentState,
  type StageOfflineImageAttachmentInput,
  type StageOfflineImageAttachmentResult,
};

/** Creates a unified ref-counted `AttachmentResolver` for Web and Desktop (Tauri v2). */
export function createInkadeAttachmentResolver(
  options: CreateInkadeAttachmentResolverOptions = {},
): InkadeAttachmentResolver {
  const subscribeReadyFn = options.subscribeAttachmentReady ?? subscribeAttachmentMetaReady;
  const activeCache = new Map<AttachmentId, CachedBlobEntry>();
  const state: ResolverState = {
    activeCache,
    liveEntries: new Set<CachedBlobEntry>(),
    inFlight: new Map<AttachmentId, InFlightTask>(),
    idEpochs: new Map<AttachmentId, number>(),
    createObjectUrl: options.createObjectUrl ?? ((blob) => invokeUrlMethod("createObjectURL", blob)),
    revokeObjectUrl: options.revokeObjectUrl ?? ((url) => invokeUrlMethod("revokeObjectURL", url)),
    fetchDeps: {
      outboxStore: options.outboxStore ?? null,
      activeCache,
      getBaseUrl: options.getBaseUrl ?? getEffectiveServerBaseUrl,
      getBearerToken: options.getBearerToken ?? getStoredBearerToken,
      getSidecarSecret: options.getSidecarSecret ?? getSidecarSecret,
      fetchFn: options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init)),
    },
    globalEpoch: 0,
    disposed: false,
  };

  const invalidate = (attachmentId?: AttachmentId): void => {
    if (attachmentId === undefined) {
      state.globalEpoch += 1;
      for (const task of state.inFlight.values()) task.controller.abort();
      state.inFlight.clear();
      for (const entry of state.activeCache.values()) {
        if (entry.refCount <= 0) revokeEntry(state, entry);
      }
      state.activeCache.clear();
      return;
    }
    state.idEpochs.set(attachmentId, (state.idEpochs.get(attachmentId) ?? 0) + 1);
    const task = state.inFlight.get(attachmentId);
    if (task) {
      state.inFlight.delete(attachmentId);
      task.controller.abort();
    }
    const entry = state.activeCache.get(attachmentId);
    if (entry) {
      state.activeCache.delete(attachmentId);
      if (entry.refCount <= 0) revokeEntry(state, entry);
    }
  };

  const unsubReady = subscribeReadyFn((id) => {
    if (!state.disposed) invalidate(id);
  });

  return {
    resolve: (id, resolveOptions) => resolveWithRetries(state, id, resolveOptions?.signal),
    invalidate,
    dispose(): void {
      if (state.disposed) return;
      state.disposed = true;
      unsubReady();
      state.globalEpoch += 1;
      for (const task of state.inFlight.values()) task.controller.abort();
      state.inFlight.clear();
      state.activeCache.clear();
      for (const entry of [...state.liveEntries]) revokeEntry(state, entry);
      state.liveEntries.clear();
    },
    subscribeReady: (listener) => subscribeReadyFn(listener),
  };
}

/** Stages an offline-pasted image/file in `SyncEngine` and returns its canonical attachment URL. */
export async function stageOfflineImageAttachment(
  engine: SyncEngine,
  input: StageOfflineImageAttachmentInput,
): Promise<StageOfflineImageAttachmentResult> {
  const filename = input.file.name.trim() || "image.png";
  const mimeType = input.file.type.trim() || "application/octet-stream";
  const bytes = new Uint8Array(await input.file.arrayBuffer());
  const staged = await engine.stageOfflineAttachment({
    documentId: input.documentId,
    filename,
    mimeType,
    bytes,
  });
  return {
    attachmentId: staged.attachmentId,
    url: staged.downloadUrl,
    filename,
    sha256: staged.sha256,
  };
}
