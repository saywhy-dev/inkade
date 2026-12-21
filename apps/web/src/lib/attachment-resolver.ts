import type { AttachmentId } from "@inkade/core";
import type { SyncEngine } from "@inkade/sync-engine";
import { getNamespaceAttachmentCacheName } from "@inkade/sync-engine/browser";
import { withBasePath } from "@inkade/editor/base-path";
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

export function resolveCanonicalAttachmentCacheUrl(
  attachmentIdOrDownloadUrl: string,
  origin?: string,
): string {
  const path = attachmentIdOrDownloadUrl.startsWith("http://") ||
    attachmentIdOrDownloadUrl.startsWith("https://")
    ? attachmentIdOrDownloadUrl
    : withBasePath(
        attachmentIdOrDownloadUrl.startsWith("/")
          ? attachmentIdOrDownloadUrl
          : `/api/v1/attachments/${attachmentIdOrDownloadUrl}/download`,
      );
  const resolvedOrigin =
    origin ??
    (typeof globalThis !== "undefined" &&
    typeof globalThis.location?.origin === "string" &&
    globalThis.location.origin !== "null"
      ? globalThis.location.origin
      : "http://localhost");
  return new URL(path, resolvedOrigin).href;
}

export async function evictSwAttachmentCacheEntry(
  namespace: string,
  attachmentId: string,
  origin?: string,
): Promise<void> {
  if (typeof caches === "undefined" || typeof caches.open !== "function") {
    return;
  }
  try {
    const cache = await caches.open(getNamespaceAttachmentCacheName(namespace));
    await cache.delete(resolveCanonicalAttachmentCacheUrl(attachmentId, origin));
  } catch (err) {
    console.warn("[attachment-resolver] failed evicting SW CacheStorage attachment entry", err);
  }
}

/** Stages an offline-pasted image/file in `SyncEngine`, mirrors it into per-namespace SW `CacheStorage`, and returns its URL. */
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
  if (
    typeof engine.namespace === "string" &&
    engine.namespace.trim().length > 0 &&
    typeof caches !== "undefined" &&
    typeof caches.open === "function"
  ) {
    try {
      const cache = await caches.open(getNamespaceAttachmentCacheName(engine.namespace));
      const body = new Uint8Array(bytes.byteLength);
      body.set(bytes);
      await cache.put(
        resolveCanonicalAttachmentCacheUrl(staged.downloadUrl),
        new Response(body, {
          status: 200,
          headers: {
            "Content-Type": mimeType,
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
            "Cache-Control": "private, no-store",
          },
        }),
      );
    } catch (err) {
      console.warn("[attachment-resolver] failed writing offline attachment to SW CacheStorage", err);
    }
  }
  return {
    attachmentId: staged.attachmentId,
    url: staged.downloadUrl,
    filename,
    sha256: staged.sha256,
  };
}
