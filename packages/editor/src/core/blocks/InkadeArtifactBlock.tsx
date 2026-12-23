"use client";
import type { EffectiveTheme } from "@inkade/core/pure";

import type {
  ArtifactSandboxTicket,
  DocumentArtifactId,
  ReaderPaperModePref,
  SubmitArtifactCommentInput,
} from "@inkade/core";
import type { DispatchEntityCommentResult } from "../marginalia-helpers.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  InlineCallout,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
} from "@inkade/ui";
import {
  AlertTriangleIcon,
  CodeIcon,
  DatabaseIcon,
  FileTextIcon,
  MaximizeIcon,
  RefreshIcon,
  ShieldCheckIcon,
  ShieldWarningIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import Markdown from "react-markdown";
import {
  ARTIFACT_BLOCK_OUTER_MARGIN_CLASS,
  resolveArtifactPlaceholderStyle,
} from "../block-geometry.ts";
import {
  ARTIFACT_FALLBACK_REMARK_PLUGINS,
  artifactFallbackUrlTransform,
} from "./artifact-sandbox-utils.ts";
import { ArtifactFullscreenDialog, ArtifactSourcesDialog } from "./ArtifactDialogs.tsx";
import { TechnicalErrorDetails } from "../UserFacingErrorNotice.tsx";
import { useArtifactSandboxFrame } from "./useArtifactSandboxFrame.ts";

export interface InkadeArtifactBlockProps {
  readonly artifactId: string;
  readonly title?: string | undefined;
  readonly heightPx?: number | undefined;
  readonly fallbackMarkdown?: string | undefined;
  readonly theme?: EffectiveTheme | undefined;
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
  ) => Promise<DispatchEntityCommentResult>) | undefined;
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
  isDegraded,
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
  readonly isDegraded: boolean;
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
        <Badge size="sm" variant="outline">{t("inkadeArtifact.badgeLabel")}</Badge>
        {ticket ? (
          <Badge size="sm" variant={ticket.sameSite ? "warning" : "success"}>
            {ticket.sameSite ? <ShieldWarningIcon className="size-3" /> : <ShieldCheckIcon className="size-3" />}
            <span>{ticket.sameSite ? t("inkadeArtifact.securityModeSameSite") : t("inkadeArtifact.securityModeDualOrigin")}</span>
          </Badge>
        ) : null}
      </div>

      <div className="ml-auto flex flex-wrap items-center gap-1">
        {!readOnly && hasUpdateHeight ? (
          <>
            <SegmentedControl
              aria-label={t("inkadeArtifact.heightPresetDefault")}
              className="hidden sm:inline-flex"
              size="xs"
            >
              <SegmentedControlItem onClick={() => onApplyHeightPreset(260)} pressed={heightPx <= 300}>
                {t("inkadeArtifact.heightPresetCompact")}
              </SegmentedControlItem>
              <SegmentedControlItem onClick={() => onApplyHeightPreset(420)} pressed={heightPx > 300 && heightPx <= 540}>
                {t("inkadeArtifact.heightPresetDefault")}
              </SegmentedControlItem>
              <SegmentedControlItem onClick={() => onApplyHeightPreset(680)} pressed={heightPx > 540}>
                {t("inkadeArtifact.heightPresetTall")}
              </SegmentedControlItem>
            </SegmentedControl>
            <span aria-hidden="true" className="mx-1 hidden h-4 w-px bg-border/70 sm:inline-block" />
          </>
        ) : null}

        <div className="flex items-center gap-1">
          <Button onClick={onOpenSources} size="xs" type="button" variant="ghost">
            <DatabaseIcon className="size-3.5" /><span>{t("inkadeArtifact.sourcesAction", { count: sourcesCount })}</span>
          </Button>
          {hasIssueTicket ? (
            <Button aria-label={t("inkadeArtifact.refreshAction")} loading={loading} onClick={onRefresh} size="icon-xs" title={t("inkadeArtifact.refreshAction")} type="button" variant="ghost">
              <RefreshIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>

        <span aria-hidden="true" className="mx-1 h-4 w-px bg-border/70" />

        <div className="flex items-center gap-1">
          <Button onClick={onToggleFallback} size="xs" type="button" variant={showFallback ? "secondary" : "ghost"}>
            <FileTextIcon className="size-3.5" /><span>{showFallback ? t("inkadeArtifact.toggleLive") : t("inkadeArtifact.toggleFallback")}</span>
          </Button>
          {ticket && !isDegraded && !showFallback ? (
            <Button aria-label={t("inkadeArtifact.fullscreenOpen")} onClick={onOpenFullscreen} size="icon-xs" title={t("inkadeArtifact.fullscreenOpen")} type="button" variant="ghost">
              <MaximizeIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>

        {headerExtra ? (
          <>
            <span aria-hidden="true" className="mx-1 h-4 w-px bg-border/70" />
            <div className="flex items-center">{headerExtra}</div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function ArtifactStaticFallbackCard({
  frame,
  effectiveFallback,
  hasIssueTicket,
  isSandboxDegraded,
}: {
  readonly frame: ReturnType<typeof useArtifactSandboxFrame>;
  readonly effectiveFallback: string;
  readonly hasIssueTicket: boolean;
  readonly isSandboxDegraded: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-3 p-4" data-testid="inkade-artifact-fallback-card">
      {frame.loadError ? (
        <InlineCallout
          actions={
            hasIssueTicket ? (
              <Button onClick={frame.triggerRefresh} size="xs" type="button" variant="outline">{t("inkadeArtifact.retryLoad")}</Button>
            ) : undefined
          }
          className="flex-wrap justify-between px-3 py-2"
          icon={<AlertTriangleIcon />}
          role="alert"
          tone="danger"
        >
          <p>{frame.loadError}</p>
          <TechnicalErrorDetails detail={frame.loadErrorDetail} />
        </InlineCallout>
      ) : isSandboxDegraded ? (
        <InlineCallout
          actions={
            !frame.remoteSandboxUnreachable || hasIssueTicket ? (
              <div className="flex shrink-0 items-center gap-1.5">
                {!frame.remoteSandboxUnreachable ? (
                  <Button onClick={() => frame.setShowFallback(true)} size="xs" type="button" variant="outline">
                    {t("inkadeArtifact.handshakeTimeoutFallbackBtn")}
                  </Button>
                ) : null}
                {hasIssueTicket ? (
                  <Button onClick={frame.triggerRetryHandshake} size="xs" type="button" variant="outline">
                    {t("inkadeArtifact.retryLoad")}
                  </Button>
                ) : null}
              </div>
            ) : undefined
          }
          className="flex-wrap items-start justify-between px-3 py-2"
          icon={<AlertTriangleIcon className="mt-0.5 text-warning" />}
          role="status"
          testId={frame.remoteSandboxUnreachable ? "inkade-artifact-degraded-notice" : "inkade-artifact-handshake-warning"}
          title={
            frame.remoteSandboxUnreachable
              ? t("connect.sandboxPostureRemote")
              : t("inkadeArtifact.handshakeTimeoutTitle")
          }
          tone="warning"
        >
          {t("inkadeArtifact.handshakeTimeoutDesc")}
        </InlineCallout>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge size="sm" variant="outline">{t("inkadeArtifact.fallbackBadge")}</Badge>
        <Button
          data-testid="inkade-artifact-source-toggle"
          onClick={() => frame.setShowSourcePreview((prev) => !prev)}
          size="xs"
          type="button"
          variant={frame.showSourcePreview ? "secondary" : "ghost"}
        >
          <CodeIcon className="size-3.5" />
          <span>{frame.showSourcePreview ? t("editor.codeMermaidPreview") : t("editor.codeMermaidSource")}</span>
        </Button>
      </div>

      {frame.showSourcePreview ? (
        <pre
          className="overflow-x-auto rounded-md border border-border/70 bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground"
          data-testid="inkade-artifact-source-preview"
        >
          {effectiveFallback}
        </pre>
      ) : (
        <div className="inkade-prose max-w-none text-sm">
          <Markdown remarkPlugins={ARTIFACT_FALLBACK_REMARK_PLUGINS} urlTransform={artifactFallbackUrlTransform}>{effectiveFallback}</Markdown>
        </div>
      )}
    </div>
  );
}

function ArtifactBlockBody({
  frame,
  displayTitle,
  effectiveFallback,
  sandboxAttr,
  hasIssueTicket,
  isSandboxDegraded,
}: {
  readonly frame: ReturnType<typeof useArtifactSandboxFrame>;
  readonly displayTitle: string;
  readonly effectiveFallback: string;
  readonly sandboxAttr: string;
  readonly hasIssueTicket: boolean;
  readonly isSandboxDegraded: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (frame.loading) {
    return (
      <div
        className="flex flex-col gap-2.5 p-4"
        data-testid="inkade-artifact-loading-shell"
        style={resolveArtifactPlaceholderStyle(frame.heightPx)}
      >
        <div className="text-xs text-muted-foreground">{t("inkadeArtifact.loadingSandbox")}</div>
        <Skeleton className="min-h-0 w-full flex-1 rounded-lg" />
      </div>
    );
  }
  if (frame.ticket && !frame.loadError && !frame.showFallback && !isSandboxDegraded) {
    return (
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
    );
  }
  const keepHiddenLateHandshakeFrame = Boolean(
    frame.ticket &&
      !frame.loadError &&
      !frame.showFallback &&
      !frame.remoteSandboxUnreachable &&
      frame.handshakeTimedOut &&
      !frame.handshakeReady,
  );
  return (
    <>
      {keepHiddenLateHandshakeFrame && frame.ticket ? (
        <iframe
          aria-hidden="true"
          className="hidden"
          onLoad={() => frame.syncThemeToFrame(frame.inlineIframeRef.current?.contentWindow, frame.ticket)}
          ref={frame.inlineIframeRef}
          referrerPolicy="no-referrer"
          sandbox={sandboxAttr}
          src={frame.ticket.sandboxUrl}
          tabIndex={-1}
          title={displayTitle}
        />
      ) : null}
      <ArtifactStaticFallbackCard
        effectiveFallback={effectiveFallback}
        frame={frame}
        hasIssueTicket={hasIssueTicket}
        isSandboxDegraded={isSandboxDegraded}
      />
    </>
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
      <InlineCallout
        actions={headerExtra}
        className={cn("not-typeset my-3 justify-between rounded-[var(--radius-card)] px-4 py-3 text-sm", className)}
        icon={<AlertTriangleIcon />}
        role="alert"
        tone="warning"
      >
        <span className="text-xs font-medium">{t("inkadeArtifact.missingIdError")}</span>
      </InlineCallout>
    );
  }

  const displayTitle = frame.ticket?.title || initialTitle?.trim() || t("inkadeArtifact.titleFallback");
  const effectiveFallback = frame.ticket?.fallbackMarkdown || initialFallbackMarkdown?.trim() || `> **${displayTitle}**`;
  const effectiveSources = frame.ticket?.sources ?? [];
  const sandboxAttr = frame.ticket?.sameSite ? "allow-scripts" : "allow-scripts allow-same-origin";
  const isSandboxDegraded =
    frame.remoteSandboxUnreachable || (frame.handshakeTimedOut && !frame.handshakeReady);

  return (
    <div className={cn("not-typeset overflow-hidden rounded-[var(--radius-card)] border border-border bg-card text-card-foreground shadow-xs transition-[border-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]", ARTIFACT_BLOCK_OUTER_MARGIN_CLASS, className)} data-inkade-artifact-block={frame.parsedArtifactId}>
      <div data-inkade-artifact-live="1">
        <ArtifactHeaderBar displayTitle={displayTitle} hasIssueTicket={Boolean(onIssueTicket)} hasUpdateHeight={Boolean(onUpdateHeight)} headerExtra={headerExtra} heightPx={frame.heightPx} isDegraded={isSandboxDegraded} loading={frame.loading} onApplyHeightPreset={frame.applyHeightPreset} onOpenFullscreen={() => frame.setFullscreenOpen(true)} onOpenSources={() => frame.setSourcesOpen(true)} onRefresh={frame.triggerRefresh} onToggleFallback={() => frame.setShowFallback((prev) => !prev)} readOnly={readOnly} showFallback={frame.showFallback} sourcesCount={effectiveSources.length} ticket={frame.ticket} />
        {frame.ticket?.sameSite && !isSandboxDegraded && !frame.showFallback ? (
          <InlineCallout
            actions={
              onOpenSecuritySettings ? (
                <Button onClick={onOpenSecuritySettings} size="xs" type="button" variant="outline">{t("inkadeArtifact.openSecuritySettings")}</Button>
              ) : undefined
            }
            className="items-start justify-between rounded-none border-x-0 border-t-0 px-3.5 py-2"
            icon={<ShieldWarningIcon className="mt-0.5 text-warning" />}
            role="status"
            title={t("inkadeArtifact.sameSiteNoticeTitle")}
            tone="warning"
          >
            {t("inkadeArtifact.sameSiteNoticeDesc")}
          </InlineCallout>
        ) : null}
        <ArtifactBlockBody displayTitle={displayTitle} effectiveFallback={effectiveFallback} frame={frame} hasIssueTicket={Boolean(onIssueTicket)} isSandboxDegraded={isSandboxDegraded} sandboxAttr={sandboxAttr} />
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
