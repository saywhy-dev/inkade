import type { EffectiveTheme } from "@inkade/core";
import { DOCUMENT_KINDS, extractToc, stripLeadingDuplicateTitle, TYPESET_PRESETS } from "@inkade/core";
import { DocumentCanvasFrame } from "@inkade/editor/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { ArticleReader } from "@inkade/editor/reader";
import { useInkadeTranslation } from "@inkade/i18n";
import { isInkadeApiError } from "@inkade/sdk";
import { useInkadePublicShare } from "@inkade/client-runtime";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import { formatTimestamp } from "../features/shell/dates.ts";
import {
  syncAppearanceToDocument,
  useMotionProfile,
  usePaperMode,
  useReaderTypography,
  useThemePreference,
  useTypesetPreset,
} from "../features/shell/preferences-store.ts";
import { useKatexStylesheet } from "@inkade/editor/katex-css";
import {
  formatPublicDocumentTitle,
  usePublicDocumentTitle,
} from "../router/public-document-title.ts";
import {
  PublicShareErrorView,
  PublicShareHeader,
  PublicShareLoadingSkeleton,
} from "./public/PublicShareHeader.tsx";
import {
  toPublicShareDocumentRecord,
  toPublicShareOutlineNodes,
} from "./public/public-mappers.ts";

const TYPESET_LABEL_KEYS: Readonly<Record<(typeof TYPESET_PRESETS.values)[number], string>> = {
  compact: "settings.typesetCompact",
  standard: "settings.typesetStandard",
  relaxed: "settings.typesetRelaxed",
};

export function usePublicShareScrollTracker(
  docId: string | undefined,
  contentMarkdown: string | undefined,
  toc: ReturnType<typeof extractToc>,
) {
  const [scrollProgress, setScrollProgress] = useState(0);
  const lastRoundedProgressRef = useRef(0);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);

  const updateScrollProgress = useCallback((): void => {
    if (typeof window === "undefined") return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const next = max <= 0 ? 0 : Math.min(100, Math.max(0, (window.scrollY / max) * 100));
    const rounded = Math.round(next);
    // The header only renders whole percents: short-circuit before setState so scroll ticks inside
    // one integer percent never trigger React bailout passes or re-render the article body.
    if (lastRoundedProgressRef.current === rounded) return;
    lastRoundedProgressRef.current = rounded;
    setScrollProgress(next);
  }, []);

  useEffect(() => {
    updateScrollProgress();
  }, [docId, contentMarkdown, updateScrollProgress]);

  useEventListener("scroll", updateScrollProgress, undefined, { passive: true });
  useEventListener("resize", updateScrollProgress, undefined, { passive: true });

  useEffect(() => {
    if (typeof document === "undefined" || typeof IntersectionObserver === "undefined" || toc.length === 0) {
      return;
    }
    const headings = toc.map((e) => document.getElementById(e.slug)).filter((el): el is HTMLElement => el !== null);
    if (headings.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const item of entries) {
          if (item.isIntersecting && item.target.id) {
            setActiveSlug(item.target.id);
            break;
          }
        }
      },
      { rootMargin: "-72px 0px -70% 0px", threshold: 0.1 },
    );
    for (const heading of headings) observer.observe(heading);
    return () => observer.disconnect();
  }, [toc]);

  return { scrollProgress, activeSlug, setActiveSlug };
}

function PublicShareFooter({ createdAt }: { readonly createdAt: string }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <footer className="border-t py-6 text-center text-xs text-muted-foreground">
      {t("publicShare.readOnlyNote")} · {t("document.sharePoweredBy")} ·{" "}
      {t("document.shareCreatedAt", {
        time: formatTimestamp(createdAt, { variant: "local-date" }),
      })}
    </footer>
  );
}

function PublicShareMainContent({
  shared,
  docRecord,
  outlineNodes,
  typography,
  setTypography,
  paperMode,
  navigationActions,
  effectiveTheme,
  toc,
}: {
  readonly shared: NonNullable<ReturnType<typeof useInkadePublicShare>["data"]>;
  readonly docRecord: ReturnType<typeof toPublicShareDocumentRecord>;
  readonly outlineNodes: ReturnType<typeof toPublicShareOutlineNodes>;
  readonly typography: ReturnType<typeof useReaderTypography>["typography"];
  readonly setTypography: ReturnType<typeof useReaderTypography>["setTypography"];
  readonly paperMode: ReturnType<typeof usePaperMode>["paperMode"];
  readonly navigationActions: { readonly onOpenDocument: (_docId: string, shareToken?: string | null) => void };
  readonly effectiveTheme: EffectiveTheme;
  readonly toc: ReturnType<typeof extractToc>;
}): React.ReactElement {
  return (
    <main className="w-full min-w-0">
      {shared.document.kind === DOCUMENT_KINDS.byKey.Outline && outlineNodes.length > 0 ? (
        <DocumentCanvasFrame
          fontFamily={typography.fontFamily}
          hasMarginRail={false}
          header={
            <h1 className="font-heading text-2xl font-bold tracking-tight">
              {shared.document.title}
            </h1>
          }
          measure={typography.measure}
          paper={paperMode}
        >
          <ProseMirrorOutlineEditor
            documentId={shared.document.id}
            nodes={outlineNodes}
            readOnly
            rootTitle={shared.document.title}
          />
        </DocumentCanvasFrame>
      ) : (
        <ArticleReader
          document={docRecord}
          embeddedViewSnapshots={shared.embeddedViews}
          enableKeyboardNav={false}
          navigationActions={navigationActions}
          onChangeTypographyPrefs={setTypography}
          showToc
          theme={effectiveTheme}
          toc={toc}
          typographyPrefs={typography}
        />
      )}
    </main>
  );
}

export function PublicSharePage({ token }: { readonly token: string }): React.ReactElement {
  useKatexStylesheet();
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const { effectiveTheme, toggleLightDark } = useThemePreference();
  const { paperMode, togglePaperMode } = usePaperMode();
  const { typesetPreset, setTypesetPreset } = useTypesetPreset();
  const { typography, setTypography } = useReaderTypography();
  useMotionProfile();

  useEffect(() => {
    syncAppearanceToDocument();
  }, []);

  const shareQuery = useInkadePublicShare(token);
  const shared = shareQuery.data;

  const toc = useMemo(() => {
    if (!shared || shared.document.kind === DOCUMENT_KINDS.byKey.Outline) return [];
    return extractToc(stripLeadingDuplicateTitle(shared.document.contentMarkdown, shared.document.title));
  }, [shared]);

  const navigationActions = useMemo(
    () => ({
      onOpenDocument: (_docId: string, shareToken?: string | null) => {
        if (shareToken) void navigate({ to: "/share/$token", params: { token: shareToken } });
      },
    }),
    [navigate],
  );

  const { scrollProgress, activeSlug, setActiveSlug } = usePublicShareScrollTracker(
    shared?.document.id,
    shared?.document.contentMarkdown,
    toc,
  );

  // Client-side navigation between share links must refresh the tab/history title too.
  usePublicDocumentTitle(
    shared
      ? formatPublicDocumentTitle(
          [shared.document.title || t("tabs.untitled")],
          t("common.appName"),
        )
      : null,
  );

  if (shareQuery.isPending) return <PublicShareLoadingSkeleton />;

  if (shareQuery.isError || !shared) {
    const err = shareQuery.error;
    const isGoneOrNotFound = isInkadeApiError(err) && (err.status === 404 || err.status === 410);
    return (
      <PublicShareErrorView
        isTransientError={shareQuery.isError && !isGoneOrNotFound}
        onRetry={() => void shareQuery.refetch()}
      />
    );
  }

  const docRecord = toPublicShareDocumentRecord(shared.document);
  const outlineNodes = toPublicShareOutlineNodes(shared.document.id, shared.nodes ?? []);
  const progressRounded = Math.round(scrollProgress);
  const cycleTypeset = (): void => {
    const idx = TYPESET_PRESETS.values.indexOf(typesetPreset);
    setTypesetPreset(
      TYPESET_PRESETS.values[(idx + 1) % TYPESET_PRESETS.values.length] ??
        TYPESET_PRESETS.byKey.Standard,
    );
  };

  return (
    <div className="min-h-svh bg-background text-foreground">
      <PublicShareHeader
        activeSlug={activeSlug}
        effectiveTheme={effectiveTheme}
        expiresAt={shared.shareLink.expiresAt}
        onCycleTypeset={cycleTypeset}
        onJumpToHeading={(slug) => {
          setActiveSlug(slug);
          document.getElementById(slug)?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
        onTogglePaperMode={togglePaperMode}
        onToggleTheme={toggleLightDark}
        paperMode={paperMode}
        progressRounded={progressRounded}
        toc={toc}
        typesetLabel={t(TYPESET_LABEL_KEYS[typesetPreset] as "settings.typesetStandard")}
      />

      <PublicShareMainContent
        docRecord={docRecord}
        effectiveTheme={effectiveTheme}
        navigationActions={navigationActions}
        outlineNodes={outlineNodes}
        paperMode={paperMode}
        setTypography={setTypography}
        shared={shared}
        toc={toc}
        typography={typography}
      />

      <PublicShareFooter createdAt={shared.shareLink.createdAt} />
    </div>
  );
}
