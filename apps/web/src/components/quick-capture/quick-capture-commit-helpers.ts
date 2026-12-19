import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import type { QuickCaptureFormValues } from "./quick-capture-types.ts";
import { formatUninsertedAttachmentLinks, type ReadyComposerAttachment } from "./quick-capture-types.ts";

const CREATED_FEEDBACK_MS = 650;

/** Short-lived "just created" pulse shared by create-more and the composer surface. */
export function useCreatedFeedback() {
  const [createdFeedback, setCreatedFeedback] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);
  const triggerFeedback = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    setCreatedFeedback(true);
    timerRef.current = window.setTimeout(() => { timerRef.current = null; setCreatedFeedback(false); }, CREATED_FEEDBACK_MS);
  }, []);
  return { createdFeedback, triggerFeedback };
}

export function mergeNoteWithAttachments(
  liveMarkdown: string,
  readyAttachments: readonly ReadyComposerAttachment[],
): string {
  const trimmed = liveMarkdown.trim();
  const links = formatUninsertedAttachmentLinks(readyAttachments);
  if (!links) return trimmed;
  return trimmed ? `${trimmed}\n\n${links}` : links;
}

export function refocusComposerAfterReset(
  intent: QuickCaptureFormValues["intent"],
  destination: QuickCaptureFormValues["destination"],
  titleInputRef: React.RefObject<HTMLInputElement | null>,
  composerRef: React.RefObject<{ focus: () => void } | null>,
): void {
  const isTitleMode = intent === "task" || destination === "space";
  if (isTitleMode) titleInputRef.current?.focus();
  else composerRef.current?.focus();
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (isTitleMode) {
        if (titleInputRef.current?.isConnected) titleInputRef.current.focus();
      } else {
        composerRef.current?.focus();
      }
    });
  }
}
