import type { MobileCanvasHostEventHandlers } from "./editor-canvas-url.ts";

export interface ScopedCanvasMessageHandlersOptions {
  readonly getActiveDocId: () => string;
  readonly getOutgoingFlushDocId: () => string | null;
  readonly getHandlers: () => MobileCanvasHostEventHandlers;
}

/**
 * Wraps incoming canvas event handlers so messages bound to a stale or unrelated `documentId`
 * are dropped after a document switch or reconnect. Only save/draft/outline flushes for the
 * explicit `outgoingFlushDocId` are permitted while that switch flush is still in flight.
 */
export function buildScopedCanvasMessageHandlers(
  options: ScopedCanvasMessageHandlersOptions,
): Partial<MobileCanvasHostEventHandlers> {
  const isCurrentDoc = (docId: string): boolean => docId === options.getActiveDocId();
  const isCurrentOrFlushingDoc = (docId: string): boolean => {
    const outgoingDocId = options.getOutgoingFlushDocId();
    return isCurrentDoc(docId) || (outgoingDocId !== null && docId === outgoingDocId);
  };

  return {
    onSaveMarkdown: (payload) => {
      if (!isCurrentOrFlushingDoc(payload.documentId)) return;
      options.getHandlers().onSaveMarkdown?.(payload);
    },
    onDraftSnapshot: (payload) => {
      if (!isCurrentOrFlushingDoc(payload.documentId)) return;
      options.getHandlers().onDraftSnapshot?.(payload);
    },
    onOutlineBatch: (payload) => {
      if (!isCurrentOrFlushingDoc(payload.documentId)) return;
      options.getHandlers().onOutlineBatch?.(payload);
    },
    onDirtyState: (payload) => {
      if (!isCurrentDoc(payload.documentId)) return;
      options.getHandlers().onDirtyState?.(payload);
    },
    onRewriteApplied: (payload) => {
      if (!isCurrentDoc(payload.documentId)) return;
      options.getHandlers().onRewriteApplied?.(payload);
    },
    onTocUpdated: (payload) => {
      if (!isCurrentDoc(payload.documentId)) return;
      options.getHandlers().onTocUpdated?.(payload);
    },
    onReadSelectionChange: (selection) => {
      if (!isCurrentDoc(selection.documentId)) return;
      options.getHandlers().onReadSelectionChange?.(selection);
    },
    onScrollAnchorUpdated: (payload) => {
      if (!isCurrentDoc(payload.documentId)) return;
      options.getHandlers().onScrollAnchorUpdated?.(payload);
    },
    onOpenMarginaliaSheet: (payload) => {
      if (!isCurrentDoc(payload.documentId)) return;
      options.getHandlers().onOpenMarginaliaSheet?.(payload);
    },
    onDispatchSelection: (payload) => {
      if (!isCurrentDoc(payload.documentId)) return;
      options.getHandlers().onDispatchSelection?.(payload);
    },
    onRequestEditMode: (request) => {
      if (!isCurrentDoc(request.documentId)) return;
      options.getHandlers().onRequestEditMode?.(request);
    },
  };
}
