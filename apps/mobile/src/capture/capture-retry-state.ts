import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CaptureUploadedAttachment } from "./capture-media-executors.ts";

export type CaptureFailedItemKind = "photo" | "file" | "voice" | "bind";
export type CaptureFailedItemReason = "offline" | "upload_failed" | "transcribe_failed";

export interface CaptureFailedItem {
  readonly id: string;
  readonly kind: CaptureFailedItemKind;
  readonly reason: CaptureFailedItemReason;
  readonly retry: () => void;
}

export function makeFailedMediaItem(params: {
  readonly id: string;
  readonly kind: CaptureFailedItemKind;
  readonly isOnline: boolean;
  readonly retry: () => void;
}): CaptureFailedItem {
  let reason: CaptureFailedItemReason = "upload_failed";
  if (!params.isOnline) reason = "offline";
  else if (params.kind === "voice") reason = "transcribe_failed";
  return {
    id: params.id,
    kind: params.kind,
    reason,
    retry: params.retry,
  };
}

export function useCaptureFailedItems() {
  const [failedItems, setFailedItems] = useState<readonly CaptureFailedItem[]>([]);
  const failedItemsRef = useRef(failedItems);
  useLayoutEffect(() => {
    failedItemsRef.current = failedItems;
  }, [failedItems]);

  const upsertFailedItem = useCallback((item: CaptureFailedItem) => {
    setFailedItems((prev) => [...prev.filter((existing) => existing.id !== item.id), item]);
  }, []);

  const handleDismissFailedItem = useCallback((id: string) => {
    setFailedItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleRetryFailedItem = useCallback((id: string) => {
    const target = failedItemsRef.current.find((item) => item.id === id);
    if (!target) return;
    setFailedItems((prev) => prev.filter((item) => item.id !== id));
    target.retry();
  }, []);

  return { failedItems, upsertFailedItem, handleDismissFailedItem, handleRetryFailedItem };
}

export function buildCaptureBindRetryItem(params: {
  readonly isOnline: boolean;
  readonly attachments: readonly CaptureUploadedAttachment[];
  readonly retryBind: (attachments: readonly CaptureUploadedAttachment[]) => Promise<boolean>;
  readonly onSucceeded: () => void;
  readonly onFailed?: ((attachments: readonly CaptureUploadedAttachment[]) => void) | undefined;
}): CaptureFailedItem {
  const retryAttachments = [...params.attachments];
  return makeFailedMediaItem({
    id: "bind",
    kind: "bind",
    isOnline: params.isOnline,
    retry: () => {
      void params.retryBind(retryAttachments).then(
        (ok) => {
          if (ok) params.onSucceeded();
          else params.onFailed?.(retryAttachments);
        },
        (err: unknown) => {
          console.warn("[mobile-capture] retry attachment bind failed", err);
          params.onFailed?.(retryAttachments);
        },
      );
    },
  });
}
