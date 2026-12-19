"use client";

import type { splitMarkdownIntoSlides } from "@inkade/core";

type PresentationSlide = ReturnType<typeof splitMarkdownIntoSlides>["slides"][number];
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  Kbd,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  StatusDot,
} from "@inkade/ui";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  MaximizeIcon,
  MinimizeIcon,
  NotebookIcon,
  PresentationIcon,
} from "@inkade/ui/icons";
import React, { useEffect } from "react";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import {
  hasActivePopupMenuInDom,
  isHotkeyRecorderActive,
  isImeEvent,
  isSuppressedBySequencePrefix,
} from "../../lib/shortcuts.ts";

export function formatPresentationSlideLabel(rawTitle: string, idx: number): string {
  const trimmedTitle = rawTitle.trim();
  const slideNum = idx + 1;
  const prefixMatch = /^(\d+)[.、)]\s*/.exec(trimmedTitle);
  if (prefixMatch) {
    return prefixMatch[1] === String(slideNum) ? trimmedTitle : `${slideNum} · ${trimmedTitle}`;
  }
  return `${slideNum}. ${trimmedTitle}`;
}

function renderSpeakerNotesEmptyHint(rawHint: string): React.ReactNode {
  const token = "<!-- notes: ... -->";
  const idx = rawHint.indexOf(token);
  if (idx === -1) return rawHint;
  return (
    <>
      {rawHint.slice(0, idx)}
      <code className="mx-0.5 inline-block whitespace-nowrap rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground/85">
        {token}
      </code>
      {rawHint.slice(idx + token.length)}
    </>
  );
}

function shouldIgnorePresentationKey(
  event: KeyboardEvent,
  stageRoot: HTMLDivElement | null,
): boolean {
  if (
    event.defaultPrevented ||
    isImeEvent(event) ||
    isHotkeyRecorderActive() ||
    isSuppressedBySequencePrefix(event) ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    hasActivePopupMenuInDom()
  ) {
    return true;
  }
  const rawTarget = event.target;
  const target =
    rawTarget &&
    typeof rawTarget === "object" &&
    "nodeType" in rawTarget &&
    typeof (rawTarget as { readonly nodeType?: unknown }).nodeType === "number"
      ? (rawTarget as HTMLElement)
      : null;
  if (!target || !stageRoot?.contains(target)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

export function usePresentationKeyboardNavigation({
  active,
  totalSlides,
  stageRootRef,
  goPrev,
  goNext,
  setCurrentSlideIndex,
  setNotesOpen,
  toggleFullscreen,
  setFullscreenState,
  onRequestClose,
}: {
  readonly active: boolean;
  readonly totalSlides: number;
  readonly stageRootRef: React.RefObject<HTMLDivElement | null>;
  readonly goPrev: () => void;
  readonly goNext: () => void;
  readonly setCurrentSlideIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly setNotesOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly toggleFullscreen: () => Promise<void>;
  readonly setFullscreenState: (next: boolean | ((prev: boolean) => boolean)) => void;
  readonly onRequestClose: () => void;
}): void {
  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (shouldIgnorePresentationKey(event, stageRootRef.current)) return;

      if (event.key === "ArrowRight" || event.key === "PageDown") { event.preventDefault(); goNext(); return; }
      if (event.key === "ArrowLeft" || event.key === "PageUp") { event.preventDefault(); goPrev(); return; }
      if (event.key === " " || event.code === "Space") { event.preventDefault(); if (event.shiftKey) goPrev(); else goNext(); return; }
      if (event.key === "Home") { event.preventDefault(); setCurrentSlideIndex(0); return; }
      if (event.key === "End") { event.preventDefault(); setCurrentSlideIndex(Math.max(0, totalSlides - 1)); return; }
      if (event.key === "n" || event.key === "N") { event.preventDefault(); setNotesOpen((prev) => !prev); return; }
      if (event.key === "f" || event.key === "F") { event.preventDefault(); void toggleFullscreen(); return; }
      if (event.key === "Escape") {
        event.preventDefault();
        if (typeof document !== "undefined" && document.fullscreenElement) {
          void document.exitFullscreen().catch(() => undefined);
          setFullscreenState(false);
        }
        onRequestClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [active, goNext, goPrev, onRequestClose, setCurrentSlideIndex, setFullscreenState, setNotesOpen, stageRootRef, toggleFullscreen, totalSlides]);
}

export function PresentationHeaderHud({
  headingLabel,
  renderHeadingTitle,
  safeIndex,
  totalSlides,
  activeSlide,
  notesOpen,
  isFullscreen,
  onToggleNotes,
  onToggleFullscreen,
  onRequestClose,
}: {
  readonly headingLabel: string;
  readonly renderHeadingTitle?: ((headingText: string) => React.ReactElement) | undefined;
  readonly safeIndex: number;
  readonly totalSlides: number;
  readonly activeSlide: PresentationSlide | null;
  readonly notesOpen: boolean;
  readonly isFullscreen: boolean;
  readonly onToggleNotes: () => void;
  readonly onToggleFullscreen: () => void;
  readonly onRequestClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card/85 px-4 py-2.5 backdrop-blur-sm sm:px-6">
      <div className="flex min-w-0 items-center gap-2.5">
        <PresentationIcon className="size-4 shrink-0 text-primary" />
        {renderHeadingTitle ? renderHeadingTitle(headingLabel) : (
          <h2 className="truncate font-sans text-sm font-semibold">{headingLabel}</h2>
        )}
        {totalSlides > 0 && (
          <Badge className="shrink-0 tabular-nums" size="sm" variant="secondary">
            {t("presentation.slideCounter", { current: safeIndex + 1, total: totalSlides })}
          </Badge>
        )}
        {activeSlide?.title && (
          <span className="hidden truncate text-xs text-muted-foreground md:inline">{activeSlide.title}</span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button aria-label={t("presentation.toggleNotesAria")} aria-pressed={notesOpen} data-testid="presentation-toggle-notes" onClick={onToggleNotes} size="xs" title={t("presentation.toggleNotesAria")} type="button" variant={notesOpen ? "secondary" : "ghost"}>
          <NotebookIcon className="size-3.5" />
          <span className="hidden sm:inline">{t("presentation.toggleNotes")}</span>
          {activeSlide?.speakerNotes && <StatusDot size="xs" tone="primary" />}
        </Button>
        <Button aria-label={t("presentation.fullscreenAria")} aria-pressed={isFullscreen} data-testid="presentation-toggle-fullscreen" onClick={onToggleFullscreen} size="xs" title={t("presentation.fullscreenAria")} type="button" variant={isFullscreen ? "secondary" : "ghost"}>
          {isFullscreen ? <MinimizeIcon className="size-3.5" /> : <MaximizeIcon className="size-3.5" />}
          <span className="hidden sm:inline">{isFullscreen ? t("presentation.exitFullscreen") : t("presentation.enterFullscreen")}</span>
        </Button>
        <Button aria-label={t("presentation.closeAria")} data-testid="presentation-close" onClick={onRequestClose} size="xs" title={t("presentation.closeAria")} type="button" variant="ghost">
          <CloseIcon />
          <span className="hidden sm:inline">{t("presentation.closeBtn")}</span>
        </Button>
      </div>
    </header>
  );
}

export function PresentationSpeakerNotesDrawer({
  safeIndex,
  totalSlides,
  speakerNotes,
}: {
  readonly safeIndex: number;
  readonly totalSlides: number;
  readonly speakerNotes?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <aside
      aria-label={t("presentation.speakerNotesHeading")}
      className="flex h-48 shrink-0 flex-col border-t border-border bg-card/95 sm:h-auto sm:w-80 sm:border-t-0 sm:border-l lg:w-96"
      data-testid="presentation-notes-drawer"
    >
      <div className="flex items-center justify-between border-b border-border/70 px-4 py-2.5">
        <span className="text-xs font-semibold text-foreground">{t("presentation.speakerNotesHeading")}</span>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {t("presentation.slideCounter", { current: safeIndex + 1, total: Math.max(1, totalSlides) })}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm leading-relaxed text-foreground/90">
        {speakerNotes ? (
          <p className="whitespace-pre-wrap">{speakerNotes}</p>
        ) : (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {renderSpeakerNotesEmptyHint(t("presentation.noSpeakerNotes"))}
          </p>
        )}
      </div>
    </aside>
  );
}

export function PresentationFooterControls({
  slides,
  safeIndex,
  totalSlides,
  progressPercent,
  isFullscreen,
  stageRootRef,
  onPrev,
  onNext,
  onSelectSlide,
}: {
  readonly slides: readonly PresentationSlide[];
  readonly safeIndex: number;
  readonly totalSlides: number;
  readonly progressPercent: number;
  readonly isFullscreen: boolean;
  readonly stageRootRef: React.RefObject<HTMLDivElement | null>;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onSelectSlide: (index: number) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const formatShortcut = useShortcutDisplayFormatter();
  const slideItems = slides.map((slide, idx) => ({
    value: String(idx),
    label: formatPresentationSlideLabel(slide.title, idx),
    key: slide.index,
  }));
  const activeLabel = slideItems[safeIndex]?.label ?? "";

  return (
    <footer className="flex shrink-0 flex-col gap-2 border-t border-border bg-card/90 px-4 py-2.5 sm:px-6">
      <div
        aria-label={t("presentation.slideCounter", { current: safeIndex + 1, total: Math.max(1, totalSlides) })}
        aria-valuemax={Math.max(1, totalSlides)}
        aria-valuemin={1}
        aria-valuenow={safeIndex + 1}
        className="flex h-2 w-full items-center gap-1"
        data-testid="presentation-progress"
        role="progressbar"
      >
        {totalSlides <= 24 && totalSlides > 0 ? (
          slides.map((slide, idx) => (
            <button
              aria-label={t("presentation.slideLabel", { index: idx + 1 })}
              className={cn(
                "h-1.5 flex-1 cursor-pointer rounded-full transition-colors duration-[var(--duration-quick)]",
                idx <= safeIndex ? "bg-primary" : "bg-muted-foreground/20 hover:bg-muted-foreground/40",
              )}
              key={slide.index}
              onClick={() => onSelectSlide(idx)}
              title={slide.title}
              type="button"
            />
          ))
        ) : (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary transition-[width] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]" style={{ width: `${progressPercent}%` }} />
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button aria-label={t("presentation.prevSlide")} data-testid="presentation-prev" disabled={safeIndex <= 0} onClick={onPrev} size="xs" type="button" variant="outline">
            <ChevronLeftIcon className="size-3.5" />
            <span className="hidden sm:inline">{t("presentation.prevSlide")}</span>
          </Button>
          {totalSlides > 0 && (
            <Select
              onValueChange={(nextVal) => {
                const nextIdx = Number.parseInt(nextVal, 10);
                if (Number.isFinite(nextIdx) && nextIdx >= 0 && nextIdx < totalSlides) onSelectSlide(nextIdx);
              }}
              value={String(safeIndex)}
            >
              <SelectTrigger aria-label={t("presentation.jumpToSlide")} className="h-7 max-w-64 text-xs sm:max-w-80" data-testid="presentation-slide-select" size="sm">
                <SelectValue>{activeLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" portalContainer={isFullscreen ? stageRootRef : undefined} side="top">
                {slideItems.map((item) => (
                  <SelectItem key={item.key} value={item.value}>{item.label}</SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )}
          <Button aria-label={t("presentation.nextSlide")} data-testid="presentation-next" disabled={safeIndex >= totalSlides - 1} onClick={onNext} size="xs" type="button" variant="outline">
            <span className="hidden sm:inline">{t("presentation.nextSlide")}</span>
            <ChevronRightIcon className="size-3.5" />
          </Button>
        </div>

        <div className="hidden items-center gap-3 text-[11px] text-muted-foreground lg:flex">
          <span className="inline-flex items-center gap-1"><Kbd>{formatShortcut("ArrowLeft")}</Kbd><Kbd>{formatShortcut("ArrowRight")}</Kbd><Kbd>{t("presentation.keySpace")}</Kbd><span>{t("presentation.shortcutsHintPrevNext")}</span></span>
          <span className="inline-flex items-center gap-1"><Kbd>{formatShortcut("N")}</Kbd><span>{t("presentation.shortcutsHintNotes")}</span></span>
          <span className="inline-flex items-center gap-1"><Kbd>{formatShortcut("F")}</Kbd><span>{t("presentation.shortcutsHintFullscreen")}</span></span>
          <span className="inline-flex items-center gap-1"><Kbd>{formatShortcut("Escape")}</Kbd><span>{t("presentation.shortcutsHintExit")}</span></span>
        </div>
      </div>
    </footer>
  );
}
