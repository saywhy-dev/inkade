"use client";
import type { EffectiveTheme } from "@inkade/core";

import {
  READER_PAPER_MODES,
  splitMarkdownIntoSlides,
  type AdeThreadBinding,
  type ArtifactSandboxTicket,
  type DocumentArtifactId,
  type DocumentId,
  type ReaderTypographyPrefs,
  type Space,
  type SubmitArtifactCommentInput,
  type ViewQueryRequestInput,
  type ViewQueryResponse,
} from "@inkade/core";
import { DEFAULT_TYPOGRAPHY_PREFS, type DispatchEntityCommentResult, type TaskEmbedSummary } from "@inkade/editor/core";
import { MemoizedMarkdownProse, type ReaderWorkspaceDoc } from "@inkade/editor/reader";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, Dialog, DialogPopup, DialogTitle, EmptyState, useResolvedTheme } from "@inkade/ui";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatPresentationSlideLabel,
  PresentationFooterControls,
  PresentationHeaderHud,
  PresentationSpeakerNotesDrawer,
  usePresentationKeyboardNavigation,
} from "./PresentationControls.tsx";

export { formatPresentationSlideLabel };

const EMPTY_WORKSPACE_DOCS: readonly ReaderWorkspaceDoc[] = [];
const EMPTY_SPACES: readonly Pick<Space, "id" | "name" | "color" | "icon">[] = [];
const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];

export interface PresentationModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly markdown: string;
  readonly typographyPrefs?: ReaderTypographyPrefs | undefined;
  readonly theme?: EffectiveTheme | undefined;
  readonly workspaceDocs?: readonly ReaderWorkspaceDoc[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly embeddedViewSnapshots?: Readonly<Record<string, ViewQueryResponse>> | undefined;
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<DispatchEntityCommentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onOpenWikilink?: ((targetSlugOrTitle: string, event?: React.MouseEvent) => void) | undefined;
}

export interface PresentationStageProps
  extends Omit<PresentationModalProps, "open" | "onOpenChange"> {
  readonly active?: boolean | undefined;
  readonly isFullscreen?: boolean | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly onRequestClose: () => void;
  readonly renderHeadingTitle?: ((headingText: string) => React.ReactElement) | undefined;
}

function usePresentationFullscreen({
  controlledFullscreen,
  onFullscreenChange,
  stageRootRef,
}: {
  readonly controlledFullscreen?: boolean | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly stageRootRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [uncontrolledFullscreen, setUncontrolledFullscreen] = useState(false);
  const isFullscreen = controlledFullscreen ?? uncontrolledFullscreen;

  const setFullscreenState = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setUncontrolledFullscreen((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        onFullscreenChange?.(resolved);
        return resolved;
      });
    },
    [onFullscreenChange],
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    const handleFsChange = (): void => setFullscreenState(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", handleFsChange);
    return () => document.removeEventListener("fullscreenchange", handleFsChange);
  }, [setFullscreenState]);

  const toggleFullscreen = useCallback(async () => {
    const el = stageRootRef.current;
    if (typeof document !== "undefined" && document.fullscreenElement) {
      try { await document.exitFullscreen(); setFullscreenState(false); return; } catch { /* fallback */ }
    }
    if (el && typeof el.requestFullscreen === "function") {
      try { await el.requestFullscreen(); setFullscreenState(true); return; } catch { /* fallback */ }
    }
    setFullscreenState((prev) => !prev);
  }, [setFullscreenState, stageRootRef]);

  return { isFullscreen, setFullscreenState, toggleFullscreen };
}

function PresentationSlideViewport({
  activeSlide,
  safeIndex,
  typographyPrefs,
  theme,
  workspaceDocs,
  spaces,
  bindings,
  embeddedViewSnapshots,
  resolveTask,
  onQueryInkadeView,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
  onOpenDocument,
  onOpenWikilink,
}: Pick<
  PresentationStageProps,
  | "typographyPrefs"
  | "workspaceDocs"
  | "spaces"
  | "bindings"
  | "embeddedViewSnapshots"
  | "resolveTask"
  | "onQueryInkadeView"
  | "onIssueArtifactTicket"
  | "onSubmitArtifactComment"
  | "onOpenSecuritySettings"
  | "onOpenDocument"
  | "onOpenWikilink"
> & {
  readonly activeSlide: ReturnType<typeof splitMarkdownIntoSlides>["slides"][number] | null;
  readonly safeIndex: number;
  readonly theme: EffectiveTheme;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedTypography = typographyPrefs ?? DEFAULT_TYPOGRAPHY_PREFS;
  const resolvedDocs = workspaceDocs ?? EMPTY_WORKSPACE_DOCS;
  const resolvedSpaces = spaces ?? EMPTY_SPACES;
  const resolvedBindings = bindings ?? EMPTY_BINDINGS;
  const docsByKey = useMemo(() => {
    const map = new Map<string, ReaderWorkspaceDoc>();
    for (const item of resolvedDocs) {
      map.set(item.id.toLowerCase(), item);
      map.set(item.slug.toLowerCase(), item);
      map.set(item.title.toLowerCase(), item);
    }
    return map;
  }, [resolvedDocs]);
  const spaceById = useMemo(() => new Map(resolvedSpaces.map((s) => [s.id, s])), [resolvedSpaces]);
  const paperMode = resolvedTypography.paper;

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4 sm:p-8">
      {activeSlide ? (
        <section
          aria-label={activeSlide.title}
          className={cn(
            "relative flex aspect-video max-h-full w-full max-w-[min(100%,calc((100vh-11.5rem)*16/9))] flex-col overflow-hidden rounded-2xl border border-border bg-background text-foreground shadow-[var(--elevation-raised)] transition-colors duration-[var(--duration-fast)]",
            paperMode === READER_PAPER_MODES.byKey.Sepia && "inkade-paper-sepia",
          )}
          data-paper={paperMode === READER_PAPER_MODES.byKey.Sepia ? "sepia" : undefined}
          data-slide-index={safeIndex}
          data-testid="presentation-slide-stage"
        >
          <div className="flex min-h-0 flex-1 overflow-y-auto px-6 py-6 sm:px-10 sm:py-7">
            <div className="inkade-prose my-auto w-full min-w-0" data-font={resolvedTypography.fontFamily} data-measure="full" data-paper={paperMode === READER_PAPER_MODES.byKey.Sepia ? "sepia" : undefined} data-size={resolvedTypography.fontSize}>
              <MemoizedMarkdownProse
                bindings={resolvedBindings} docsByKey={docsByKey} embeddedViewSnapshots={embeddedViewSnapshots}
                onIssueArtifactTicket={onIssueArtifactTicket} onOpenDocument={onOpenDocument}
                onOpenSecuritySettings={onOpenSecuritySettings} onOpenWikilink={onOpenWikilink}
                onQueryInkadeView={onQueryInkadeView} onSubmitArtifactComment={onSubmitArtifactComment}
                paperMode={paperMode} renderedMarkdown={activeSlide.markdown} resolveTask={resolveTask} spaceById={spaceById}
                spaces={resolvedSpaces} theme={theme} workspaceDocs={resolvedDocs}
              />
            </div>
          </div>
        </section>
      ) : (
        <EmptyState
          className="bg-card px-6 py-8"
          density="compact"
          description={t("presentation.emptyDocument")}
          surface="dashed"
        />
      )}
    </div>
  );
}

export function PresentationStage(props: PresentationStageProps): React.ReactElement {
  const {
    active = true, isFullscreen: controlledFullscreen, onFullscreenChange, onRequestClose,
    renderHeadingTitle, title, markdown, typographyPrefs = DEFAULT_TYPOGRAPHY_PREFS, theme: explicitTheme,
  } = props;
  const { t } = useInkadeTranslation();
  const theme = useResolvedTheme(explicitTheme);
  const stageRootRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const previousScrollRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const touchStartXRef = useRef<number | null>(null);

  const hasContent = markdown.trim().length > 0;
  const { slides } = useMemo(
    () => (hasContent ? splitMarkdownIntoSlides(markdown, title) : { slides: [] }),
    [hasContent, markdown, title],
  );
  const [currentSlideIndex, setCurrentSlideIndex] = useState(0);
  const [notesOpen, setNotesOpen] = useState(false);
  const { isFullscreen, setFullscreenState, toggleFullscreen } = usePresentationFullscreen({
    controlledFullscreen, onFullscreenChange, stageRootRef,
  });

  const totalSlides = slides.length;
  const safeIndex = totalSlides > 0 ? Math.min(currentSlideIndex, totalSlides - 1) : 0;
  const activeSlide = slides[safeIndex] ?? null;

  useEffect(() => {
    if (!active) { setFullscreenState(false); return undefined; }
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }
    if (typeof window !== "undefined") {
      previousScrollRef.current = { x: window.scrollX, y: window.scrollY };
    }
    setCurrentSlideIndex(0);
    const focusStage = (): void => stageRootRef.current?.focus({ preventScroll: true });
    let rafId: number | null = null;
    if (typeof globalThis.requestAnimationFrame === "function") {
      rafId = globalThis.requestAnimationFrame(focusStage);
    } else {
      focusStage();
    }
    return () => {
      if (rafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafId);
      }
      const prevScroll = previousScrollRef.current;
      previousScrollRef.current = null;
      if (prevScroll && typeof window !== "undefined" && typeof window.scrollTo === "function") {
        window.scrollTo(prevScroll.x, prevScroll.y);
      }
      const prevFocus = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prevFocus && prevFocus.isConnected) {
        prevFocus.focus({ preventScroll: true });
      }
    };
  }, [active, setFullscreenState]);

  const goPrev = useCallback(() => setCurrentSlideIndex((prev) => Math.max(0, prev - 1)), []);
  const goNext = useCallback(() => setCurrentSlideIndex((prev) => Math.min(Math.max(0, totalSlides - 1), prev + 1)), [totalSlides]);

  usePresentationKeyboardNavigation({
    active, totalSlides, stageRootRef, goPrev, goNext, setCurrentSlideIndex,
    setNotesOpen, toggleFullscreen, setFullscreenState, onRequestClose,
  });

  const paperMode = typographyPrefs.paper;
  const progressPercent = totalSlides > 0 ? Math.round(((safeIndex + 1) / totalSlides) * 100) : 0;

  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-full flex-col text-foreground outline-none",
        paperMode === READER_PAPER_MODES.byKey.Sepia
          ? "bg-muted"
          : "bg-[var(--studio-ground,var(--muted))]",
      )}
      data-fullscreen={isFullscreen ? "true" : "false"}
      data-paper={paperMode === READER_PAPER_MODES.byKey.Sepia ? "sepia" : undefined}
      data-testid="presentation-stage-root"
      ref={stageRootRef}
      tabIndex={-1}
    >
      <PresentationHeaderHud
        activeSlide={activeSlide} headingLabel={t("presentation.dialogTitle", { title })} isFullscreen={isFullscreen}
        notesOpen={notesOpen} onRequestClose={onRequestClose} onToggleFullscreen={() => void toggleFullscreen()}
        onToggleNotes={() => setNotesOpen((prev) => !prev)} renderHeadingTitle={renderHeadingTitle} safeIndex={safeIndex} totalSlides={totalSlides}
      />
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row"
        onTouchEnd={(event) => {
          const startX = touchStartXRef.current;
          touchStartXRef.current = null;
          if (startX === null) return;
          const endX = event.changedTouches[0]?.clientX;
          if (typeof endX !== "number") return;
          const deltaX = endX - startX;
          if (deltaX <= -48) goNext();
          else if (deltaX >= 48) goPrev();
        }}
        onTouchStart={(event) => {
          touchStartXRef.current = event.changedTouches[0]?.clientX ?? null;
        }}
      >
        <PresentationSlideViewport {...props} activeSlide={activeSlide} safeIndex={safeIndex} theme={theme} typographyPrefs={typographyPrefs} />
        {notesOpen && (
          <PresentationSpeakerNotesDrawer safeIndex={safeIndex} speakerNotes={activeSlide?.speakerNotes} totalSlides={totalSlides} />
        )}
      </div>
      <PresentationFooterControls
        isFullscreen={isFullscreen} onNext={goNext} onPrev={goPrev} onSelectSlide={setCurrentSlideIndex}
        progressPercent={progressPercent} safeIndex={safeIndex} slides={slides} stageRootRef={stageRootRef} totalSlides={totalSlides}
      />
    </div>
  );
}

export function PresentationModal({
  open,
  onOpenChange,
  ...stageProps
}: PresentationModalProps): React.ReactElement {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const paperSepia =
    (stageProps.typographyPrefs?.paper ?? DEFAULT_TYPOGRAPHY_PREFS.paper) ===
    READER_PAPER_MODES.byKey.Sepia;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup
        backdropClassName="bg-black/85 backdrop-blur-md"
        bottomStickOnMobile={false}
        className={cn(
          "inset-0 top-0 left-0 flex h-dvh max-h-dvh w-dvw max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-0 p-0 text-foreground transition-[width,height,border-radius] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]",
          paperSepia ? "bg-muted" : "bg-[var(--studio-ground,var(--muted))]",
        )}
        data-fullscreen={isFullscreen ? "true" : "false"}
        data-paper={paperSepia ? "sepia" : undefined}
        data-testid="presentation-modal"
        paperSepia={paperSepia}
        showCloseButton={false}
      >
        <PresentationStage
          {...stageProps}
          active={open}
          isFullscreen={isFullscreen}
          onFullscreenChange={setIsFullscreen}
          onRequestClose={() => onOpenChange(false)}
          renderHeadingTitle={(headingLabel) => (
            <DialogTitle className="truncate font-sans text-sm font-semibold">{headingLabel}</DialogTitle>
          )}
        />
      </DialogPopup>
    </Dialog>
  );
}
