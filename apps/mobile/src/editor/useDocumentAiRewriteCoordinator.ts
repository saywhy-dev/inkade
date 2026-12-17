import type { DocumentRecord } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";

const REWRITE_ACK_TIMEOUT_MS = 5000;

interface PendingRewriteResolver {
  readonly resolve: (applied: boolean) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function useDocumentAiRewriteCoordinator(
  document: DocumentRecord | undefined,
  canvasRef?: React.RefObject<EditorCanvasWebViewHandle | null>,
) {
  const pendingRewritesRef = useRef<Map<string, PendingRewriteResolver>>(new Map());
  const rewriteSeqRef = useRef(0);

  useEffect(() => {
    const pending = pendingRewritesRef.current;
    return () => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve(false);
      }
      pending.clear();
    };
  }, []);

  const handleRewriteApplied = useCallback(
    (payload: {
      readonly documentId: string;
      readonly requestId?: string | undefined;
      readonly applied: boolean;
      readonly markdown?: string | undefined;
      readonly error?: string | undefined;
    }): void => {
      const key = payload.requestId;
      if (!key) return;
      const pending = pendingRewritesRef.current;
      const entry = pending.get(key);
      if (!entry) return;
      pending.delete(key);
      clearTimeout(entry.timer);
      entry.resolve(Boolean(payload.applied));
    },
    [],
  );

  const handleApplyAiRewrite = useCallback(
    (input: {
      readonly documentId: string;
      readonly originalText: string;
      readonly rewrittenText: string;
      readonly prefixContext?: string | undefined;
      readonly suffixContext?: string | undefined;
    }): Promise<boolean> => {
      const canvas = canvasRef?.current;
      if (!document || input.documentId !== document.id || !canvas) {
        return Promise.resolve(false);
      }
      rewriteSeqRef.current += 1;
      const requestId = `rw_${Date.now()}_${rewriteSeqRef.current}`;
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          const entry = pendingRewritesRef.current.get(requestId);
          if (!entry) return;
          pendingRewritesRef.current.delete(requestId);
          entry.resolve(false);
        }, REWRITE_ACK_TIMEOUT_MS);
        pendingRewritesRef.current.set(requestId, { resolve, timer });
        canvas.applyRewrite({
          documentId: input.documentId,
          originalText: input.originalText,
          rewrittenText: input.rewrittenText,
          prefixContext: input.prefixContext,
          suffixContext: input.suffixContext,
          requestId,
        });
      });
    },
    [canvasRef, document],
  );

  return { handleApplyAiRewrite, handleRewriteApplied };
}
