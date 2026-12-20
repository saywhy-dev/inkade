import type { AttachmentId } from "@inkade/core";
import type { AttachmentResolver } from "@inkade/sync-engine";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import {
  attachmentErrorMessage,
  extractAttachmentIdFromDownloadUrl,
  subscribeAttachmentMetaReady,
  type InkadeAttachmentResolver,
  type ResolvedAttachmentState,
} from "./types-and-events.ts";

interface DomImageHandle {
  readonly attachmentId: AttachmentId;
  url?: string | undefined;
  abort?: (() => void) | undefined;
  takePreviousRelease?: (() => (() => void) | undefined) | undefined;
  release?: (() => void) | undefined;
  status: Exclude<ResolvedAttachmentState["status"], "idle">;
}

function getReadySubscriber(resolver: AttachmentResolver) {
  const maybeSub = (resolver as Partial<InkadeAttachmentResolver>).subscribeReady;
  return typeof maybeSub === "function" ? maybeSub : subscribeAttachmentMetaReady;
}

/**
 * React hook resolving an attachment ID through `AttachmentResolver`, hot-reloading on
 * `attachment_meta` ready notifications, and releasing ref-counts cleanly on unmount.
 */
export function useResolvedAttachmentUrl(
  resolver: AttachmentResolver | null | undefined,
  attachmentId: AttachmentId | null | undefined,
): ResolvedAttachmentState {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [state, setState] = useState<ResolvedAttachmentState>(() =>
    resolver && attachmentId ? { status: "loading", url: null } : { status: "idle", url: null },
  );

  useEffect(() => {
    if (!resolver || !attachmentId) return;
    const sub = getReadySubscriber(resolver);
    return sub((readyId) => {
      if (readyId === attachmentId) setReloadNonce((n) => n + 1);
    });
  }, [attachmentId, resolver]);

  useEffect(() => {
    if (!resolver || !attachmentId) {
      setState({ status: "idle", url: null });
      return;
    }
    let cancelled = false;
    let activeRelease: (() => void) | null = null;
    const controller = new AbortController();
    setState({ status: "loading", url: null });
    void resolver
      .resolve(attachmentId, { signal: controller.signal })
      .then((result) => {
        if (cancelled) {
          if (result.status === "ready") result.release();
          return;
        }
        if (result.status === "ready") {
          activeRelease = result.release;
          setState({ status: "ready", url: result.url });
        } else if (result.status === "uploading") {
          setState({ status: "uploading", url: null });
        } else {
          setState({ status: "unavailable", url: null, reason: result.reason });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({ status: "unavailable", url: null, reason: attachmentErrorMessage(err) });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
      if (activeRelease) {
        const rel = activeRelease;
        activeRelease = null;
        rel();
      }
    };
  }, [attachmentId, reloadNonce, resolver]);

  return state;
}

function createDomImageTracker(container: HTMLElement, resolver: AttachmentResolver) {
  let disposed = false;
  const handles = new Map<HTMLImageElement, DomImageHandle>();

  const releaseElement = (img: HTMLImageElement): void => {
    const entry = handles.get(img);
    if (!entry) return;
    handles.delete(img);
    entry.release?.();
  };

  const resolveImg = (img: HTMLImageElement, forceRetry = false): void => {
    const canonicalUrl = img.dataset.inkadeAttachmentSrc ?? img.getAttribute("src");
    const attachmentId = extractAttachmentIdFromDownloadUrl(canonicalUrl);
    if (!attachmentId) return;
    if (canonicalUrl && img.dataset.inkadeAttachmentSrc !== canonicalUrl) {
      img.dataset.inkadeAttachmentSrc = canonicalUrl;
    }
    img.dataset.inkadeAttachmentId = attachmentId;

    const existing = handles.get(img);
    if (!forceRetry && existing?.attachmentId === attachmentId) {
      if (existing.status === "loading") return;
      if (existing.status === "ready") {
        if (existing.url && img.getAttribute("src") !== existing.url) {
          img.src = existing.url;
        }
        return;
      }
    }
    // Keep the previous blob URL alive until the replacement is ready so an in-flight
    // retry/meta-ready refresh never revokes the URL currently displayed by the <img>.
    let previousRelease: (() => void) | undefined;
    if (existing && existing.attachmentId === attachmentId) {
      if (forceRetry && existing.status === "loading" && existing.takePreviousRelease) {
        previousRelease = existing.takePreviousRelease();
        existing.abort?.();
      } else {
        previousRelease = existing.release;
      }
    } else if (existing) {
      releaseElement(img);
    }

    const takePreviousRelease = (): (() => void) | undefined => {
      const release = previousRelease;
      previousRelease = undefined;
      return release;
    };
    const releasePrevious = (): void => {
      takePreviousRelease()?.();
    };
    const controller = new AbortController();
    const pendingEntry: DomImageHandle = {
      attachmentId,
      status: "loading",
      abort: () => controller.abort(),
      takePreviousRelease,
      release: () => {
        controller.abort();
        releasePrevious();
      },
    };
    handles.set(img, pendingEntry);
    img.dataset.inkadeAttachmentStatus = "loading";

    void resolver
      .resolve(attachmentId, { signal: controller.signal })
      .then((res) => {
        if (disposed || handles.get(img) !== pendingEntry) {
          if (res.status === "ready") res.release();
          return;
        }
        if (res.status === "ready") {
          pendingEntry.status = "ready";
          pendingEntry.url = res.url;
          pendingEntry.release = () => {
            controller.abort();
            res.release();
            releasePrevious();
          };
          img.dataset.inkadeAttachmentStatus = "ready";
          if (img.getAttribute("src") !== res.url) img.src = res.url;
          releasePrevious();
        } else if (res.status === "uploading") {
          pendingEntry.status = "uploading";
          img.dataset.inkadeAttachmentStatus = "uploading";
        } else {
          pendingEntry.status = "unavailable";
          img.dataset.inkadeAttachmentStatus = "unavailable";
        }
      })
      .catch(() => {
        if (!disposed && handles.get(img) === pendingEntry) {
          pendingEntry.status = "unavailable";
          img.dataset.inkadeAttachmentStatus = "unavailable";
        }
      });
  };

  return {
    syncContainerImages(): void {
      const currentImgs = new Set(container.querySelectorAll("img"));
      for (const img of [...handles.keys()]) {
        if (!currentImgs.has(img)) releaseElement(img);
      }
      for (const img of currentImgs) resolveImg(img);
    },
    retryReadyAttachment(readyId: AttachmentId): void {
      if (disposed) return;
      for (const img of container.querySelectorAll("img")) {
        const mappedId =
          img.dataset.inkadeAttachmentId ??
          extractAttachmentIdFromDownloadUrl(
            img.dataset.inkadeAttachmentSrc ?? img.getAttribute("src"),
          );
        if (mappedId === readyId) resolveImg(img, true);
      }
    },
    dispose(): void {
      disposed = true;
      for (const img of [...handles.keys()]) releaseElement(img);
    },
  };
}

interface AttachedDomTracker {
  readonly container: HTMLElement;
  readonly resolver: AttachmentResolver;
  readonly tracker: ReturnType<typeof createDomImageTracker>;
  readonly teardown: () => void;
}

/**
 * Observes `<img>` elements within `containerRef` referencing `/api/v1/attachments/<id>/download`
 * and resolves them through `AttachmentResolver` (0ms local outbox blobs, `"uploading"` half-state
 * hot-reload on `notifyAttachmentMetaReady`, and automatic ref-count release on detach/unmount).
 */
export function useResolveDomAttachmentImages(
  containerRef: React.RefObject<HTMLElement | null>,
  resolver: AttachmentResolver | null | undefined,
  contentSignal?: unknown,
): void {
  const attachedRef = useRef<AttachedDomTracker | null>(null);
  const lastContentSignalRef = useRef<unknown>(undefined);

  // Runs after every commit so delayed ref mounts (null -> element) and container swaps
  // (reading <-> editing) rebind the tracker even when `contentSignal` is unchanged.
  useEffect(() => {
    const nextContainer = containerRef.current;
    const attached = attachedRef.current;

    if (attached && attached.container === nextContainer && attached.resolver === resolver) {
      if (lastContentSignalRef.current !== contentSignal) {
        lastContentSignalRef.current = contentSignal;
        attached.tracker.syncContainerImages();
      }
      return;
    }

    if (attached) {
      attachedRef.current = null;
      attached.teardown();
    }

    if (!nextContainer || !resolver) {
      lastContentSignalRef.current = contentSignal;
      return;
    }

    const tracker = createDomImageTracker(nextContainer, resolver);
    const unsubReady = getReadySubscriber(resolver)((readyId) => {
      tracker.retryReadyAttachment(readyId);
    });
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => tracker.syncContainerImages())
        : null;
    mo?.observe(nextContainer, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src"],
    });
    const teardown = (): void => {
      mo?.disconnect();
      unsubReady();
      tracker.dispose();
    };
    attachedRef.current = { container: nextContainer, resolver, tracker, teardown };
    lastContentSignalRef.current = contentSignal;
    tracker.syncContainerImages();
  });

  useEffect(
    () => () => {
      const attached = attachedRef.current;
      if (!attached) return;
      attachedRef.current = null;
      attached.teardown();
    },
    [],
  );
}
