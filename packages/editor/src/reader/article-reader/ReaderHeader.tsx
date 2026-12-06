"use client";

import type {
  DocumentRecord,
  ReaderFontFamilyPref,
  ReaderMeasurePref,
  ReaderPaperModePref,
  ReaderTypographyPrefs,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Book2Icon } from "@solar-icons/react/linear/book-2";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { GitDiffIcon } from "@solar-icons/react/linear/git-diff";
import { GlobeIcon } from "@solar-icons/react/linear/globe";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import { SliderHorizontalIcon } from "@solar-icons/react/linear/slider-horizontal";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  TagPill,
} from "@inkade/ui";
import { TypographySettingsPanel } from "../../core/TypographyPopover.tsx";
import { getDocumentKindLabels } from "./reader-utils.ts";

export interface ReaderClipMeta {
  readonly snapshotAttachmentId: string | null;
  readonly clipFaviconUrl: string | null;
  readonly clipDomain: string | null;
  readonly hasClipMeta: boolean;
}

export function extractCleanDomain(urlOrDomain: string | null | undefined): string | null {
  if (!urlOrDomain) return null;
  const trimmed = urlOrDomain.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).hostname.replace(/^www\./i, "") || null;
    } catch {
      // Invalid sourceUrl falls back to null.
      return null;
    }
  }
  return trimmed.replace(/^www\./i, "") || null;
}

function readNonEmptyMetaString(
  meta: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = meta[key];
    if (typeof val === "string" && val.trim()) {
      return val;
    }
  }
  return null;
}

export function deriveReaderClipMeta(doc: DocumentRecord): ReaderClipMeta {
  const sourceMeta: Readonly<Record<string, unknown>> = doc.sourceMeta ?? {};
  const snapshotAttachmentId = readNonEmptyMetaString(sourceMeta, [
    "snapshotAttachmentId",
    "htmlSnapshotAttachmentId",
  ]);
  const clipFaviconUrl = readNonEmptyMetaString(sourceMeta, ["faviconUrl", "favicon"]);
  const clipDomain =
    extractCleanDomain(readNonEmptyMetaString(sourceMeta, ["domain"])) ??
    extractCleanDomain(doc.sourceUrl);
  const hasClipMeta =
    doc.kind === "clip" || Boolean(doc.sourceUrl) || Boolean(snapshotAttachmentId);

  return {
    snapshotAttachmentId,
    clipFaviconUrl,
    clipDomain,
    hasClipMeta,
  };
}

function extractDomainInitial(domain: string | null | undefined): string | null {
  const clean = extractCleanDomain(domain);
  if (!clean) return null;
  const first = clean.charAt(0).toUpperCase();
  return /^[A-Z0-9]$/.test(first) ? first : null;
}

function ReaderSourceFavicon({
  faviconUrl,
  domain,
}: {
  readonly faviconUrl?: string | null | undefined;
  readonly domain?: string | null | undefined;
}): React.ReactElement {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [faviconUrl]);

  if (faviconUrl && !failed) {
    return (
      <img
        alt=""
        aria-hidden="true"
        className="size-4 shrink-0 rounded-sm bg-muted/40 object-contain"
        data-slot="reader-source-favicon"
        loading="lazy"
        onError={() => setFailed(true)}
        referrerPolicy="no-referrer"
        src={faviconUrl}
      />
    );
  }

  const initial = extractDomainInitial(domain);
  if (initial) {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm border border-border/70 bg-muted/70 text-[10px] font-semibold uppercase leading-none text-foreground/80"
        data-slot="reader-source-favicon-fallback"
      >
        {initial}
      </span>
    );
  }

  return (
    <GlobeIcon
      aria-hidden="true"
      className="size-3.5 shrink-0 text-teal-600 dark:text-teal-400"
      data-slot="reader-source-favicon-globe"
    />
  );
}

export interface ReaderAgentUpdateBannerProps {
  readonly version: number;
  readonly onViewDiff?: (() => void) | undefined;
  readonly onMarkAgentUpdateRead?: (() => void) | undefined;
}

export function ReaderAgentUpdateBanner({
  version,
  onViewDiff,
  onMarkAgentUpdateRead,
}: ReaderAgentUpdateBannerProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-1.5 text-xs text-muted-foreground"
      data-slot="reader-quiet-update-banner"
      role="status"
    >
      <div className="flex items-center gap-2 text-foreground/85">
        <SparklesIcon className="size-3.5 shrink-0 text-primary/75" />
        <span>{t("reader.quietUpdateNotice", { version })}</span>
      </div>
      <div className="flex items-center gap-1.5">
        {onViewDiff && (
          <Button onClick={onViewDiff} size="xs" variant="ghost">
            <GitDiffIcon />
            {t("reader.quietToggleChanges")}
          </Button>
        )}
        {onMarkAgentUpdateRead && (
          <Button onClick={onMarkAgentUpdateRead} size="xs" variant="ghost">
            <CheckIcon />
            {t("reader.markRead")}
          </Button>
        )}
      </div>
    </div>
  );
}

export interface ReaderHeaderProps {
  readonly document: DocumentRecord;
  readonly readingStats: { readonly wordCount: number; readonly minutes: number };
  readonly hideTitleHeader: boolean;
  readonly hideTypographyControl?: boolean | undefined;
  readonly prefs: ReaderTypographyPrefs;
  readonly activeFontFamily: ReaderFontFamilyPref;
  readonly activeMeasure: ReaderMeasurePref;
  readonly paperMode: ReaderPaperModePref;
  readonly onUpdatePrefs: (patch: Partial<ReaderTypographyPrefs>) => void;
  readonly onEdit?: (() => void) | undefined;
}

export function ReaderHeader({
  document: doc,
  readingStats,
  hideTitleHeader,
  hideTypographyControl = false,
  prefs,
  activeFontFamily,
  activeMeasure,
  paperMode,
  onUpdatePrefs,
  onEdit,
}: ReaderHeaderProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  const kindLabels = getDocumentKindLabels(t);
  const { snapshotAttachmentId, clipFaviconUrl, clipDomain, hasClipMeta } = useMemo(
    () => deriveReaderClipMeta(doc),
    [doc],
  );
  const showLeftSection = !hideTitleHeader || hasClipMeta;
  const showRightControls = !hideTypographyControl || Boolean(onEdit);

  if (!showLeftSection && !showRightControls) {
    return null;
  }

  return (
    <header
      className={cn(
        "flex flex-wrap items-start justify-between gap-3",
        hideTitleHeader ? "mb-3" : "mb-6 border-b pb-4",
      )}
      data-slot="reader-header"
    >
      {showLeftSection && (
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {!hideTitleHeader && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge size="sm" variant="secondary">
                  <DocumentKindIcon kind={doc.kind} size="xs" />
                  {kindLabels[doc.kind]}
                </Badge>
                <span className="font-mono text-xs text-muted-foreground">
                  {t("common.version", { version: doc.version })}
                </span>
                <Badge size="sm" variant="outline">
                  <ClockCircleIcon className="size-3" />
                  <span>{t("reader.readingTime", { minutes: readingStats.minutes })}</span>
                </Badge>
                <span className="font-mono text-xs text-muted-foreground">
                  {t("reader.wordCount", { count: readingStats.wordCount })}
                </span>
                {doc.tags.map((tag) => (
                  <TagPill key={tag} size="sm" tag={tag} />
                ))}
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-foreground">
                {doc.title}
              </h1>
            </>
          )}

          {(doc.kind === "clip" || doc.sourceUrl || snapshotAttachmentId) && (
            <div className="mt-1 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-1.5 text-xs">
              <ReaderSourceFavicon domain={clipDomain} faviconUrl={clipFaviconUrl} />
              <span className="font-medium text-foreground">
                {clipDomain ?? t("reader.clipSourceLabel")}
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="text-muted-foreground">
                {t("reader.clipCapturedAt", { time: doc.createdAt.slice(0, 10) })}
              </span>
              {doc.sourceUrl && (
                <a
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                  href={doc.sourceUrl}
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  <span>{t("reader.openOriginalUrl")}</span>
                  <SquareTopDownIcon className="size-3" />
                </a>
              )}
              {snapshotAttachmentId && (
                <a
                  className="inline-flex items-center gap-1 rounded border bg-background px-2 py-0.5 font-medium text-foreground hover:bg-accent"
                  href={`/api/v1/attachments/${encodeURIComponent(snapshotAttachmentId)}/download`}
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  <Book2Icon className="size-3" />
                  <span>{t("reader.openOfflineSnapshot")}</span>
                </a>
              )}
            </div>
          )}
        </div>
      )}

      {showRightControls && (
        <div className={cn("flex items-center gap-1.5", hideTitleHeader && "ml-auto")}>
          {!hideTypographyControl && (
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    aria-label={t("reader.readingPrefsAria")}
                    size="xs"
                    variant="ghost"
                  />
                }
              >
                <SliderHorizontalIcon />
                <span className="hidden sm:inline">{t("reader.readingPrefs")}</span>
              </PopoverTrigger>
              <PopoverPopup align="end" className="w-[min(20rem,calc(100vw-2rem))] p-3.5" sideOffset={8}>
                <TypographySettingsPanel
                  onChange={(next) => onUpdatePrefs(next)}
                  value={{
                    fontFamily: activeFontFamily,
                    fontSize: prefs.fontSize,
                    measure: activeMeasure,
                    paper: paperMode,
                  }}
                />
              </PopoverPopup>
            </Popover>
          )}

          {onEdit && (
            <Button onClick={onEdit} size="sm" variant="outline">
              <Pen2Icon />
              {t("common.edit")}
            </Button>
          )}
        </div>
      )}
    </header>
  );
}
