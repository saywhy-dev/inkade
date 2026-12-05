import {
  asDocumentArtifactId,
  documentArtifactIdSchema,
  INKADE_ARTIFACT_CHANNEL,
  type ArtifactSandboxTicket,
  type DocumentArtifactId,
  type ReaderPaperModePref,
  type SendHighlightToAgentResult,
  type SubmitArtifactCommentInput,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { toastManager, useResolvedTheme } from "@inkade/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildSandboxThemePayload,
  resolveArtifactHeightPx,
  useArtifactPaperMode,
} from "./artifact-sandbox-utils.ts";

export interface UseArtifactSandboxFrameOptions {
  readonly artifactId: string;
  readonly initialHeightPx?: number | undefined;
  readonly explicitTheme?: "light" | "dark" | undefined;
  readonly explicitPaperMode?: ReaderPaperModePref | undefined;
  readonly handshakeTimeoutMs: number;
  readonly onUpdateHeight?: ((heightPx: number) => void) | undefined;
  readonly onIssueTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitComment?: ((
    artifactId: DocumentArtifactId,
    input: SubmitArtifactCommentInput,
  ) => Promise<SendHighlightToAgentResult>) | undefined;
}

interface SandboxStatusState {
  readonly ticket: ArtifactSandboxTicket | null;
  readonly loading: boolean;
  readonly loadError: string | null;
  readonly handshakeReady: boolean;
  readonly handshakeTimedOut: boolean;
}

interface FrameUiState {
  readonly refreshNonce: number;
  readonly showFallback: boolean;
  readonly sourcesOpen: boolean;
  readonly fullscreenOpen: boolean;
  readonly overrideHeightPx: number | null;
}

function handleArtifactCommentMessage(params: {
  readonly record: Record<string, unknown>;
  readonly ticket: ArtifactSandboxTicket;
  readonly parsedArtifactId: DocumentArtifactId;
  readonly targetWin: Window | null;
  readonly onSubmitComment?: UseArtifactSandboxFrameOptions["onSubmitComment"];
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): void {
  const { record, ticket, parsedArtifactId, targetWin, onSubmitComment, t } = params;
  const replyTargetOrigin = ticket.sameSite ? "*" : ticket.sandboxOrigin;
  const requestId = typeof record.requestId === "string" ? record.requestId : "";
  const sendReply = (ok: boolean, resultOrError: { readonly payload?: unknown; readonly error?: string }) => {
    targetWin?.postMessage(
      { channel: INKADE_ARTIFACT_CHANNEL, artifactId: parsedArtifactId, type: "artifact.comment.result", requestId, ok, ...resultOrError },
      replyTargetOrigin,
    );
  };
  if (ticket.sameSite) {
    const message = t("inkadeArtifact.commentDisabledSameSite");
    toastManager.add({ title: message, type: "error" });
    return void sendReply(false, { error: message });
  }
  if (!onSubmitComment) return void sendReply(false, { error: t("inkadeArtifact.commentFailedToast") });

  const payload = record.payload && typeof record.payload === "object" ? (record.payload as Record<string, unknown>) : {};
  const handoffNote = typeof payload.handoffNote === "string" ? payload.handoffNote.trim() : "";
  const authorName = typeof payload.authorName === "string" && payload.authorName.trim() ? payload.authorName.trim() : undefined;
  void onSubmitComment(parsedArtifactId, { handoffNote, ...(authorName ? { authorName } : {}) })
    .then((result) => {
      toastManager.add({ title: t("inkadeArtifact.commentSubmittedToast"), type: "success" });
      sendReply(true, { payload: result });
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : t("inkadeArtifact.commentFailedToast");
      toastManager.add({ title: msg, type: "error" });
      sendReply(false, { error: msg });
    });
}

export function useArtifactSandboxFrame({
  artifactId,
  initialHeightPx,
  explicitTheme,
  explicitPaperMode,
  handshakeTimeoutMs,
  onUpdateHeight,
  onIssueTicket,
  onSubmitComment,
}: UseArtifactSandboxFrameOptions) {
  const { t } = useInkadeTranslation();
  const resolvedTheme = useResolvedTheme(explicitTheme);
  const paperMode = useArtifactPaperMode(explicitPaperMode);

  const parsedArtifactId = useMemo(() => {
    const trimmed = artifactId.trim();
    if (!trimmed) return null;
    const res = documentArtifactIdSchema.safeParse(trimmed);
    return res.success ? asDocumentArtifactId(res.data) : null;
  }, [artifactId]);

  const [sandbox, setSandbox] = useState<SandboxStatusState>(() => ({
    ticket: null,
    loading: Boolean(parsedArtifactId && onIssueTicket),
    loadError: null,
    handshakeReady: false,
    handshakeTimedOut: false,
  }));

  const [ui, setUi] = useState<FrameUiState>({
    refreshNonce: 0,
    showFallback: false,
    sourcesOpen: false,
    fullscreenOpen: false,
    overrideHeightPx: null,
  });

  const inlineIframeRef = useRef<HTMLIFrameElement | null>(null);
  const fullscreenIframeRef = useRef<HTMLIFrameElement | null>(null);
  const readyWindowsRef = useRef<WeakSet<Window>>(new WeakSet());
  const heightPx = ui.overrideHeightPx ?? resolveArtifactHeightPx(initialHeightPx ?? sandbox.ticket?.heightPx);

  useEffect(() => {
    readyWindowsRef.current = new WeakSet();
  }, [sandbox.ticket, ui.showFallback, ui.refreshNonce]);

  useEffect(() => {
    if (!parsedArtifactId || !onIssueTicket) {
      setSandbox({ ticket: null, loading: false, loadError: null, handshakeReady: false, handshakeTimedOut: false });
      return;
    }
    let cancelled = false;
    setSandbox((prev) => ({ ...prev, loading: true, loadError: null, handshakeReady: false, handshakeTimedOut: false }));
    void onIssueTicket(parsedArtifactId)
      .then((nextTicket) => {
        if (!cancelled) setSandbox({ ticket: nextTicket, loading: false, loadError: null, handshakeReady: false, handshakeTimedOut: false });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSandbox({ ticket: null, loading: false, loadError: err instanceof Error ? err.message : t("inkadeArtifact.loadFailed"), handshakeReady: false, handshakeTimedOut: false });
        }
      });
    return () => { cancelled = true; };
  }, [parsedArtifactId, onIssueTicket, ui.refreshNonce, t]);

  useEffect(() => {
    if (!sandbox.ticket || sandbox.loading || ui.showFallback || sandbox.loadError) return;
    const timer = setTimeout(() => setSandbox((prev) => ({ ...prev, handshakeTimedOut: true })), Math.max(10, handshakeTimeoutMs));
    return () => clearTimeout(timer);
  }, [sandbox.ticket, sandbox.loading, sandbox.loadError, ui.showFallback, handshakeTimeoutMs]);

  const syncThemeToFrame = useCallback(
    (win: Window | null | undefined, activeTicket: ArtifactSandboxTicket | null) => {
      if (!win || !activeTicket || activeTicket.capabilities.theme !== true) return;
      // Protocol invariant: never postMessage theme.sync before the frame completes `artifact.ready`
      // on its resolved sandbox origin, avoiding premature about:blank target-origin mismatches.
      if (!readyWindowsRef.current.has(win)) return;
      win.postMessage(
        { channel: INKADE_ARTIFACT_CHANNEL, artifactId: activeTicket.artifactId, type: "theme.sync", payload: buildSandboxThemePayload(resolvedTheme, paperMode) },
        activeTicket.sameSite ? "*" : activeTicket.sandboxOrigin,
      );
    },
    [paperMode, resolvedTheme],
  );

  useEffect(() => {
    syncThemeToFrame(inlineIframeRef.current?.contentWindow, sandbox.ticket);
    if (ui.fullscreenOpen) syncThemeToFrame(fullscreenIframeRef.current?.contentWindow, sandbox.ticket);
  }, [ui.fullscreenOpen, syncThemeToFrame, sandbox.ticket]);

  useEffect(() => {
    const ticket = sandbox.ticket;
    if (!ticket || !parsedArtifactId) return;
    const handleMessage = (event: MessageEvent<unknown>): void => {
      const inlineWin = inlineIframeRef.current?.contentWindow;
      const fullWin = fullscreenIframeRef.current?.contentWindow;
      if (!((inlineWin && event.source === inlineWin) || (fullWin && event.source === fullWin))) return;
      if (event.origin !== (ticket.sameSite ? "null" : ticket.sandboxOrigin)) return;
      if (!event.data || typeof event.data !== "object") return;
      const record = event.data as Record<string, unknown>;
      if (record.channel !== INKADE_ARTIFACT_CHANNEL || record.artifactId !== parsedArtifactId) return;
      const targetWin = event.source as Window | null;
      if (record.type === "artifact.ready") {
        if (targetWin) {
          readyWindowsRef.current.add(targetWin);
        }
        setSandbox((prev) => ({ ...prev, handshakeReady: true, handshakeTimedOut: false }));
        syncThemeToFrame(targetWin, ticket);
      } else if (record.type === "artifact.escape") {
        setUi((prev) => ({ ...prev, fullscreenOpen: false, sourcesOpen: false }));
      } else if (record.type === "artifact.height") {
        const payload = record.payload && typeof record.payload === "object" ? (record.payload as Record<string, unknown>) : null;
        if (payload && typeof payload.heightPx === "number") {
          setUi((prev) => ({ ...prev, overrideHeightPx: resolveArtifactHeightPx(payload.heightPx as number) }));
        }
      } else if (record.type === "artifact.comment") {
        handleArtifactCommentMessage({ record, ticket, parsedArtifactId, targetWin, onSubmitComment, t });
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onSubmitComment, parsedArtifactId, syncThemeToFrame, t, sandbox.ticket]);

  useEffect(() => {
    if ((!ui.fullscreenOpen && !ui.sourcesOpen) || typeof window === "undefined") return;
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.isComposing) setUi((prev) => ({ ...prev, fullscreenOpen: false, sourcesOpen: false }));
    };
    window.addEventListener("keydown", handleEscape, true);
    return () => window.removeEventListener("keydown", handleEscape, true);
  }, [ui.fullscreenOpen, ui.sourcesOpen]);

  return {
    parsedArtifactId,
    ticket: sandbox.ticket,
    loading: sandbox.loading,
    loadError: sandbox.loadError,
    handshakeReady: sandbox.handshakeReady,
    handshakeTimedOut: sandbox.handshakeTimedOut,
    showFallback: ui.showFallback,
    sourcesOpen: ui.sourcesOpen,
    fullscreenOpen: ui.fullscreenOpen,
    heightPx,
    inlineIframeRef,
    fullscreenIframeRef,
    syncThemeToFrame,
    applyHeightPreset: (presetPx: number) => {
      const clamped = resolveArtifactHeightPx(presetPx);
      setUi((prev) => ({ ...prev, overrideHeightPx: clamped }));
      onUpdateHeight?.(clamped);
    },
    setShowFallback: (next: boolean | ((prev: boolean) => boolean)) =>
      setUi((prev) => ({ ...prev, showFallback: typeof next === "function" ? next(prev.showFallback) : next })),
    setSourcesOpen: (open: boolean) => setUi((prev) => ({ ...prev, sourcesOpen: open })),
    setFullscreenOpen: (open: boolean) => setUi((prev) => ({ ...prev, fullscreenOpen: open })),
    triggerRefresh: () => setUi((prev) => ({ ...prev, showFallback: false, refreshNonce: prev.refreshNonce + 1 })),
    triggerRetryHandshake: () => {
      setSandbox((prev) => ({ ...prev, handshakeTimedOut: false }));
      setUi((prev) => ({ ...prev, refreshNonce: prev.refreshNonce + 1 }));
    },
  };
}
