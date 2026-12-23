import type { EffectiveTheme } from "@inkade/core/pure";
import {
  asDocumentArtifactId,
  INKADE_ARTIFACT_CHANNEL,
  isDocumentArtifactId,
} from "@inkade/core/pure";
import type {
  ArtifactSandboxTicket,
  DocumentArtifactId,
  ReaderPaperModePref,
  SubmitArtifactCommentInput,
} from "@inkade/core";
import type { DispatchEntityCommentResult } from "../marginalia-helpers.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeNotifier, presentUserFacingError, resolveUserFacingError, useResolvedTheme } from "@inkade/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { InkadeTranslate } from "../editor-formatters.ts";
import { resolveEditorError } from "../UserFacingErrorNotice.tsx";
import {
  buildSandboxThemePayload,
  isRemoteProxyLoopbackSandbox,
  resolveArtifactHeightPx,
  useArtifactPaperMode,
} from "./artifact-sandbox-utils.ts";

export interface UseArtifactSandboxFrameOptions {
  readonly artifactId: string;
  readonly initialHeightPx?: number | undefined;
  readonly explicitTheme?: EffectiveTheme | undefined;
  readonly explicitPaperMode?: ReaderPaperModePref | undefined;
  readonly handshakeTimeoutMs: number;
  readonly onUpdateHeight?: ((heightPx: number) => void) | undefined;
  readonly onIssueTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitComment?: ((
    artifactId: DocumentArtifactId,
    input: SubmitArtifactCommentInput,
  ) => Promise<DispatchEntityCommentResult>) | undefined;
}

type SandboxStatusState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading"; readonly ticket: ArtifactSandboxTicket | null }
  | {
      readonly phase: "ready";
      readonly ticket: ArtifactSandboxTicket;
      readonly handshakeReady: boolean;
      readonly handshakeTimedOut: boolean;
    }
  | {
      readonly phase: "error";
      readonly loadError: string;
      readonly loadErrorDetail: string | null;
    };

interface FrameUiState {
  readonly refreshNonce: number;
  readonly showFallback: boolean;
  readonly showSourcePreview: boolean;
  readonly allowRemoteRetry: boolean;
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
  readonly t: InkadeTranslate;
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
    presentUserFacingError(undefined, {
      notifier: inkadeNotifier,
      title: t("inkadeArtifact.commentFailedToast"),
      fallbackDescription: message,
    });
    return void sendReply(false, { error: message });
  }
  if (!onSubmitComment) return void sendReply(false, { error: t("inkadeArtifact.commentFailedToast") });

  const payload = record.payload && typeof record.payload === "object" ? (record.payload as Record<string, unknown>) : {};
  const handoffNote = typeof payload.handoffNote === "string" ? payload.handoffNote.trim() : "";
  const authorName = typeof payload.authorName === "string" && payload.authorName.trim() ? payload.authorName.trim() : undefined;
  void onSubmitComment(parsedArtifactId, { handoffNote, ...(authorName ? { authorName } : {}) })
    .then((result) => {
      inkadeNotifier.success(t("inkadeArtifact.commentSubmittedToast"));
      sendReply(true, { payload: result });
    })
    .catch((err: unknown) => {
      const msg = resolveUserFacingError(err, {
        fallbackDescription: t("inkadeArtifact.commentFailedToast"),
      }).description;
      inkadeNotifier.error(t("inkadeArtifact.commentFailedToast"), err);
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
    return isDocumentArtifactId(trimmed) ? asDocumentArtifactId(trimmed) : null;
  }, [artifactId]);

  const [sandbox, setSandbox] = useState<SandboxStatusState>(() =>
    parsedArtifactId && onIssueTicket
      ? { phase: "loading", ticket: null }
      : { phase: "idle" },
  );

  const [ui, setUi] = useState<FrameUiState>({
    refreshNonce: 0,
    showFallback: false,
    showSourcePreview: false,
    allowRemoteRetry: false,
    sourcesOpen: false,
    fullscreenOpen: false,
    overrideHeightPx: null,
  });

  const ticket =
    sandbox.phase === "ready" || sandbox.phase === "loading" ? sandbox.ticket : null;
  const loading = sandbox.phase === "loading";
  const loadError = sandbox.phase === "error" ? sandbox.loadError : null;
  const loadErrorDetail = sandbox.phase === "error" ? sandbox.loadErrorDetail : null;
  const handshakeReady = sandbox.phase === "ready" ? sandbox.handshakeReady : false;
  const handshakeTimedOut = sandbox.phase === "ready" ? sandbox.handshakeTimedOut : false;
  const remoteSandboxUnreachable = Boolean(
    ticket && !ui.allowRemoteRetry && isRemoteProxyLoopbackSandbox(ticket.sandboxOrigin),
  );

  const inlineIframeRef = useRef<HTMLIFrameElement | null>(null);
  const fullscreenIframeRef = useRef<HTMLIFrameElement | null>(null);
  const readyWindowsRef = useRef<WeakSet<Window>>(new WeakSet());
  const heightPx = ui.overrideHeightPx ?? resolveArtifactHeightPx(initialHeightPx ?? ticket?.heightPx);

  useEffect(() => {
    readyWindowsRef.current = new WeakSet();
  }, [ticket, ui.showFallback, ui.refreshNonce]);

  useEffect(() => {
    if (!parsedArtifactId || !onIssueTicket) {
      setSandbox({ phase: "idle" });
      return;
    }
    let cancelled = false;
    setSandbox((prev) => ({
      phase: "loading",
      ticket: prev.phase === "ready" || prev.phase === "loading" ? prev.ticket : null,
    }));
    void onIssueTicket(parsedArtifactId)
      .then((nextTicket) => {
        if (!cancelled) {
          setSandbox({
            phase: "ready",
            ticket: nextTicket,
            handshakeReady: false,
            handshakeTimedOut: false,
          });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const resolved = resolveEditorError(err, t("inkadeArtifact.loadFailed"));
          setSandbox({
            phase: "error",
            loadError: resolved.message,
            loadErrorDetail: resolved.detail,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [parsedArtifactId, onIssueTicket, ui.refreshNonce, t]);

  const readyTicket = sandbox.phase === "ready" ? sandbox.ticket : null;

  useEffect(() => {
    if (sandbox.phase !== "ready" || ui.showFallback || remoteSandboxUnreachable) return;
    const timer = setTimeout(() => {
      setSandbox((prev) =>
        prev.phase === "ready" ? { ...prev, handshakeTimedOut: true } : prev,
      );
    }, Math.max(10, handshakeTimeoutMs));
    return () => clearTimeout(timer);
  }, [sandbox.phase, readyTicket, ui.showFallback, remoteSandboxUnreachable, handshakeTimeoutMs]);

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
    syncThemeToFrame(inlineIframeRef.current?.contentWindow, ticket);
    if (ui.fullscreenOpen) syncThemeToFrame(fullscreenIframeRef.current?.contentWindow, ticket);
  }, [ui.fullscreenOpen, syncThemeToFrame, ticket]);

  useEffect(() => {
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
        setSandbox((prev) =>
          prev.phase === "ready"
            ? { ...prev, handshakeReady: true, handshakeTimedOut: false }
            : prev,
        );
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
  }, [onSubmitComment, parsedArtifactId, syncThemeToFrame, t, ticket]);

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
    ticket,
    loading,
    loadError,
    loadErrorDetail,
    handshakeReady,
    handshakeTimedOut,
    remoteSandboxUnreachable,
    showFallback: ui.showFallback,
    showSourcePreview: ui.showSourcePreview,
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
    setShowSourcePreview: (next: boolean | ((prev: boolean) => boolean)) =>
      setUi((prev) => ({
        ...prev,
        showSourcePreview: typeof next === "function" ? next(prev.showSourcePreview) : next,
      })),
    setSourcesOpen: (open: boolean) => setUi((prev) => ({ ...prev, sourcesOpen: open })),
    setFullscreenOpen: (open: boolean) => setUi((prev) => ({ ...prev, fullscreenOpen: open })),
    triggerRefresh: () =>
      setUi((prev) => ({
        ...prev,
        showFallback: false,
        showSourcePreview: false,
        allowRemoteRetry: false,
        refreshNonce: prev.refreshNonce + 1,
      })),
    triggerRetryHandshake: () => {
      setSandbox((prev) => (prev.phase === "ready" ? { ...prev, handshakeTimedOut: false } : prev));
      setUi((prev) => ({
        ...prev,
        showFallback: false,
        showSourcePreview: false,
        allowRemoteRetry: true,
        refreshNonce: prev.refreshNonce + 1,
      }));
    },
  };
}
