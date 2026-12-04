"use client";

import type {
  ArtifactSandboxTicket,
  DocumentArtifactId,
  ReaderPaperModePref,
  SendHighlightToAgentResult,
  SubmitArtifactCommentInput,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, Skeleton } from "@inkade/ui";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { DatabaseIcon } from "@solar-icons/react/linear/database";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { MaximizeIcon } from "@solar-icons/react/linear/maximize";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import { ShieldWarningIcon } from "@solar-icons/react/linear/shield-warning";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import Markdown from "react-markdown";
import {
  ARTIFACT_FALLBACK_REMARK_PLUGINS,
  artifactFallbackUrlTransform,
} from "./artifact-sandbox-utils.ts";
import { ArtifactFullscreenDialog, ArtifactSourcesDialog } from "./ArtifactDialogs.tsx";
import { useArtifactSandboxFrame } from "./useArtifactSandboxFrame.ts";

export interface InkadeArtifactBlockProps {
  readonly artifactId: string;
  readonly title?: string | undefined;
  readonly heightPx?: number | undefined;
  readonly fallbackMarkdown?: string | undefined;
  readonly theme?: "light" | "dark" | undefined;
  readonly paperMode?: ReaderPaperModePref | undefined;
  readonly readOnly?: boolean | undefined;
  readonly headerExtra?: React.ReactNode;
  readonly className?: string | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly onUpdateHeight?: ((heightPx: number) => void) | undefined;
  readonly onIssueTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitComment?: ((
    artifactId: DocumentArtifactId,
    input: SubmitArtifactCommentInput,
  ) => Promise<SendHighlightToAgentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
}

function ArtifactHeaderBar({
  displayTitle,
  ticket,
  readOnly,
  heightPx,
  sourcesCount,
  loading,
  showFallback,
  hasIssueTicket,
  hasUpdateHeight,
  headerExtra,
  onApplyHeightPreset,
  onOpenSources,
  onRefresh,
  onToggleFallback,
  onOpenFullscreen,
}: {
  readonly displayTitle: string;
  readonly ticket: ArtifactSandboxTicket | null;
  readonly readOnly: boolean;
  readonly heightPx: number;
  readonly sourcesCount: number;
  readonly loading: boolean;
  readonly showFallback: boolean;
  readonly hasIssueTicket: boolean;
  readonly hasUpdateHeight: boolean;
  readonly headerExtra?: React.ReactNode;
  readonly onApplyHeightPreset: (px: number) => void;
  readonly onOpenSources: () => void;
  readonly onRefresh: () => void;
  readonly onToggleFallback: () => void;
  readonly onOpenFullscreen: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-muted/35 px-3.5 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <SparklesIcon className="size-4 shrink-0 text-primary" />
        <span className="truncate text-sm font-semibold text-foreground">{displayTitle}</span>
        <Badge variant="outline">{t("inkadeArtifact.badgeLabel")}</Badge>
        {ticket ? (
          <Badge variant={ticket.sameSite ? "warning" : "success"}>
            {ticket.sameSite ? <ShieldWarningIcon className="size-3" /> : <ShieldCheckIcon className="size-3" />}
            <span>{ticket.sameSite ? t("inkadeArtifact.securityModeSameSite") : t("inkadeArtifact.securityModeDualOrigin")}</span>
          </Badge>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {!readOnly && hasUpdateHeight ? (
          <div className="mr-1 hidden items-center rounded-[var(--radius-panel)] border border-border/70 bg-background/70 p-0.5 sm:flex">
            <Button onClick={() => onApplyHeightPreset(260)} size="xs" type="button" variant={heightPx <= 300 ? "secondary" : "ghost"}>{t("inkadeArtifact.heightPresetCompact")}</Button>
            <Button onClick={() => onApplyHeightPreset(420)} size="xs" type="button" variant={heightPx > 300 && heightPx <= 540 ? "secondary" : "ghost"}>{t("inkadeArtifact.heightPresetDefault")}</Button>
            <Button onClick={() => onApplyHeightPreset(680)} size="xs" type="button" variant={heightPx > 540 ? "secondary" : "ghost"}>{t("inkadeArtifact.heightPresetTall")}</Button>
          </div>
        ) : null}
        <Button onClick={onOpenSources} size="xs" type="button" variant="ghost">
          <DatabaseIcon className="size-3.5" /><span>{t("inkadeArtifact.sourcesAction", { count: sourcesCount })}</span>
        </Button>
        {hasIssueTicket ? (
          <Button aria-label={t("inkadeArtifact.refreshAction")} disabled={loading} onClick={onRefresh} size="icon-xs" title={t("inkadeArtifact.refreshAction")} type="button" variant="ghost">
            <RefreshIcon className={cn("size-3.5", loading && "animate-spin")} />
          </Button>
        ) : null}
        <Button onClick={onToggleFallback} size="xs" type="button" variant={showFallback ? "secondary" : "ghost"}>
          <FileTextIcon className="size-3.5" /><span>{showFallback ? t("inkadeArtifact.toggleLive") : t("inkadeArtifact.toggleFallback")}</span>
        </Button>
        {ticket ? (
          <Button aria-label={t("inkadeArtifact.fullscreenOpen")} onClick={onOpenFullscreen} size="icon-xs" title={t("inkadeArtifact.fullscreenOpen")} type="button" variant="ghost">
            <MaximizeIcon className="size-3.5" />
          </Button>
        ) : null}
        {headerExtra}
      </div>
    </div>
  );
}

function ArtifactBlockBody({
  frame,
  displayTitle,
  effectiveFallback,
  sandboxAttr,
  hasIssueTicket,
}: {
  readonly frame: ReturnType<typeof useArtifactSandboxFrame>;
  readonly displayTitle: string;
  readonly effectiveFallback: string;
  readonly sandboxAttr: string;
  readonly hasIssueTicket: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (frame.loading) {
    return (
      <div className="flex flex-col gap-2.5 p-4">
        <div className="text-xs text-muted-foreground">{t("inkadeArtifact.loadingSandbox")}</div>
        <Skeleton className="h-44 w-full rounded-lg" />
      </div>
    );
  }
  if (frame.ticket && !frame.loadError && !frame.showFallback) {
    return (
      <>
        {frame.handshakeTimedOut && !frame.handshakeReady ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-3.5 py-2 text-xs text-amber-950 dark:text-amber-100" data-testid="inkade-artifact-handshake-warning" role="status">
            <div className="flex items-start gap-2">
              <DangerTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="flex flex-col gap-0.5">
                <span className="font-medium">{t("inkadeArtifact.handshakeTimeoutTitle")}</span>
                <span className="text-[11px] opacity-85">{t("inkadeArtifact.handshakeTimeoutDesc")}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button onClick={() => frame.setShowFallback(true)} size="xs" type="button" variant="outline">{t("inkadeArtifact.handshakeTimeoutFallbackBtn")}</Button>
              {hasIssueTicket ? <Button onClick={frame.triggerRetryHandshake} size="xs" type="button" variant="outline">{t("inkadeArtifact.retryLoad")}</Button> : null}
            </div>
          </div>
        ) : null}
        <iframe
          className="block w-full border-0 bg-background"
          data-testid="inkade-artifact-iframe"
          height={frame.heightPx}
          onLoad={() => frame.syncThemeToFrame(frame.inlineIframeRef.current?.contentWindow, frame.ticket)}
          ref={frame.inlineIframeRef}
          referrerPolicy="no-referrer"
          sandbox={sandboxAttr}
          src={frame.ticket.sandboxUrl}
          style={{ height: `${frame.heightPx}px` }}
          title={displayTitle}
        />
      </>
    );
  }
  return (
    <div className="flex flex-col gap-3 p-4">
      {frame.loadError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive-text">
          <div className="flex items-center gap-2"><DangerTriangleIcon className="size-4 shrink-0" /><span>{frame.loadError}</span></div>
          {hasIssueTicket ? <Button onClick={frame.triggerRefresh} size="xs" type="button" variant="outline">{t("inkadeArtifact.retryLoad")}</Button> : null}
        </div>
      ) : null}
      <div className="flex items-center gap-2"><Badge variant="outline">{t("inkadeArtifact.fallbackBadge")}</Badge></div>
      <div className="inkade-prose max-w-none text-sm">
        <Markdown remarkPlugins={ARTIFACT_FALLBACK_REMARK_PLUGINS} urlTransform={artifactFallbackUrlTransform}>{effectiveFallback}</Markdown>
      </div>
    </div>
  );
}

export function InkadeArtifactBlock({
  artifactId,
  title: initialTitle,
  heightPx: initialHeightPx,
  fallbackMarkdown: initialFallbackMarkdown,
  theme: explicitTheme,
  paperMode: explicitPaperMode,
  readOnly = false,
  headerExtra,
  className,
  handshakeTimeoutMs = 3000,
  onUpdateHeight,
  onIssueTicket,
  onSubmitComment,
  onOpenSecuritySettings,
}: InkadeArtifactBlockProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const frame = useArtifactSandboxFrame({ artifactId, initialHeightPx, explicitTheme, explicitPaperMode, handshakeTimeoutMs, onUpdateHeight, onIssueTicket, onSubmitComment });

  if (!frame.parsedArtifactId) {
    return (
      <div className={cn("not-typeset my-3 rounded-[var(--radius-card)] border border-dashed border-amber-500/40 bg-amber-500/5 px-4 py-3 text-sm", className)}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300"><DangerTriangleIcon className="size-4 shrink-0" /><span>{t("inkadeArtifact.missingIdError")}</span></div>
          {headerExtra}
        </div>
      </div>
    );
  }

  const displayTitle = frame.ticket?.title || initialTitle?.trim() || t("inkadeArtifact.titleFallback");
  const effectiveFallback = frame.ticket?.fallbackMarkdown || initialFallbackMarkdown?.trim() || `> **${displayTitle}**`;
  const effectiveSources = frame.ticket?.sources ?? [];
  const sandboxAttr = frame.ticket?.sameSite ? "allow-scripts" : "allow-scripts allow-same-origin";

  return (
    <div className={cn("not-typeset my-4 overflow-hidden rounded-[var(--radius-card)] border border-border bg-card text-card-foreground shadow-xs transition-[border-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]", className)} data-inkade-artifact-block={frame.parsedArtifactId}>
      <div data-inkade-artifact-live="1">
        <ArtifactHeaderBar displayTitle={displayTitle} hasIssueTicket={Boolean(onIssueTicket)} hasUpdateHeight={Boolean(onUpdateHeight)} headerExtra={headerExtra} heightPx={frame.heightPx} loading={frame.loading} onApplyHeightPreset={frame.applyHeightPreset} onOpenFullscreen={() => frame.setFullscreenOpen(true)} onOpenSources={() => frame.setSourcesOpen(true)} onRefresh={frame.triggerRefresh} onToggleFallback={() => frame.setShowFallback((prev) => !prev)} readOnly={readOnly} showFallback={frame.showFallback} sourcesCount={effectiveSources.length} ticket={frame.ticket} />
        {frame.ticket?.sameSite ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-950 dark:text-amber-100">
            <div className="flex items-start gap-2">
              <ShieldWarningIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="flex flex-col gap-0.5"><span className="font-medium">{t("inkadeArtifact.sameSiteNoticeTitle")}</span><span className="text-[11px] opacity-85">{t("inkadeArtifact.sameSiteNoticeDesc")}</span></div>
            </div>
            {onOpenSecuritySettings ? <Button onClick={onOpenSecuritySettings} size="xs" type="button" variant="outline">{t("inkadeArtifact.openSecuritySettings")}</Button> : null}
          </div>
        ) : null}
        <ArtifactBlockBody displayTitle={displayTitle} effectiveFallback={effectiveFallback} frame={frame} hasIssueTicket={Boolean(onIssueTicket)} sandboxAttr={sandboxAttr} />
      </div>
      <div aria-hidden="true" className="hidden" data-inkade-artifact-static-fallback="1">
        <div className="inkade-pending-card" data-artifact-id={frame.parsedArtifactId}>
          <div className="inkade-pending-header"><span className="inkade-pending-badge">{displayTitle}</span><span className="inkade-pending-id">{frame.parsedArtifactId}</span></div>
          <Markdown remarkPlugins={ARTIFACT_FALLBACK_REMARK_PLUGINS} urlTransform={artifactFallbackUrlTransform}>{effectiveFallback}</Markdown>
        </div>
      </div>
      <ArtifactSourcesDialog displayTitle={displayTitle} onOpenChange={frame.setSourcesOpen} open={frame.sourcesOpen} sources={effectiveSources} />
      <ArtifactFullscreenDialog displayTitle={displayTitle} fullscreenIframeRef={frame.fullscreenIframeRef} onOpenChange={frame.setFullscreenOpen} onSyncTheme={frame.syncThemeToFrame} open={frame.fullscreenOpen} sandboxAttr={sandboxAttr} ticket={frame.ticket} />
    </div>
  );
}
