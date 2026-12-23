import type { DocumentRecord } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";

const REWRITE_ACK_TIMEOUT_MS = 5000;

export interface ApplyAiRewriteResult {
  readonly applied: boolean;
  readonly error?: string | undefined;
}

interface PendingRewriteResolver {
  readonly resolve: (result: ApplyAiRewriteResult) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function useDocumentAiRewriteCoordinator(
  document: DocumentRecord | undefined,
  canvasRef?: React.RefObject<EditorCanvasWebViewHandle | null>,
) {
  const pendingRewritesRef = useRef<Map<string, PendingRewriteResolver>>(new Map());
  const rewriteSeqRef = useRef(0);
  const [lastRewriteError, setLastRewriteError] = useState<string | null>(null);

  useEffect(() => {
    const pending = pendingRewritesRef.current;
    return () => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve({ applied: false, error: "ABORTED" });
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
      const applied = Boolean(payload.applied);
      const error = applied ? undefined : (payload.error ?? "MATCH_NOT_FOUND");
      setLastRewriteError(error ?? null);
      entry.resolve(applied ? { applied: true } : { applied: false, error });
    },
    [],
  );

  const handleApplyAiRewrite = useCallback(
    (input: {
      readonly documentId: string;
      readonly originalText: string;
      readonly rewrittenText: string;
      readonly expectedVersion?: number | undefined;
      readonly prefixContext?: string | undefined;
      readonly suffixContext?: string | undefined;
    }): Promise<ApplyAiRewriteResult> => {
      const canvas = canvasRef?.current;
      if (!document || input.documentId !== document.id || !canvas) {
        setLastRewriteError("DOCUMENT_MISMATCH");
        return Promise.resolve({ applied: false, error: "DOCUMENT_MISMATCH" });
      }
      if (input.expectedVersion !== undefined && document.version !== input.expectedVersion) {
        setLastRewriteError("VERSION_MISMATCH");
        return Promise.resolve({ applied: false, error: "VERSION_MISMATCH" });
      }
      setLastRewriteError(null);
      rewriteSeqRef.current += 1;
      const targetVersion = input.expectedVersion ?? document.version;
      const requestId = `rw_v${targetVersion}_${Date.now()}_${rewriteSeqRef.current}`;
      return new Promise<ApplyAiRewriteResult>((resolve) => {
        const timer = setTimeout(() => {
          const entry = pendingRewritesRef.current.get(requestId);
          if (!entry) return;
          pendingRewritesRef.current.delete(requestId);
          setLastRewriteError("DELIVERY_FAILED");
          entry.resolve({ applied: false, error: "DELIVERY_FAILED" });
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

  const handleUndoAiRewrite = useCallback((): void => {
    canvasRef?.current?.execCommand("undo");
  }, [canvasRef]);

  return {
    handleApplyAiRewrite,
    handleRewriteApplied,
    handleUndoAiRewrite,
    lastRewriteError,
  };
}
