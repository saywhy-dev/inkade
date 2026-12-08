import { extractToc, stripLeadingDuplicateTitle, TYPESET_PRESETS } from "@inkade/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { ArticleReader } from "@inkade/editor/reader";
import { useInkadeTranslation } from "@inkade/i18n";
import { isInkadeApiError } from "@inkade/sdk";
import { useInkadePublicShare } from "@inkade/sdk/react";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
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
import { useKatexStylesheet } from "../lib/katex-css.ts";
import {
  PublicShareErrorView,
  PublicShareHeader,
  PublicShareLoadingSkeleton,
} from "./public/PublicShareHeader.tsx";
import {
  toPublicShareDocumentRecord,
  toPublicShareOutlineNodes,
} from "./public/public-mappers.ts";

const TYPESET_LABEL_KEYS: Readonly<Record<(typeof TYPESET_PRESETS)[number], string>> = {
  compact: "settings.typesetCompact",
  standard: "settings.typesetStandard",
  relaxed: "settings.typesetRelaxed",
};

function usePublicShareScrollTracker(
  docId: string | undefined,
  contentMarkdown: string | undefined,
  toc: ReturnType<typeof extractToc>,
) {
  const [scrollProgress, setScrollProgress] = useState(0);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);

  const updateScrollProgress = useCallback((): void => {
    if (typeof window === "undefined") return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    setScrollProgress(max <= 0 ? 0 : Math.min(100, Math.max(0, (window.scrollY / max) * 100)));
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
    if (!shared || shared.document.kind === "outline") return [];
    return extractToc(stripLeadingDuplicateTitle(shared.document.contentMarkdown, shared.document.title));
  }, [shared]);

  const { scrollProgress, activeSlug, setActiveSlug } = usePublicShareScrollTracker(
    shared?.document.id,
    shared?.document.contentMarkdown,
    toc,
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
    const idx = TYPESET_PRESETS.indexOf(typesetPreset);
    setTypesetPreset(TYPESET_PRESETS[(idx + 1) % TYPESET_PRESETS.length] ?? "standard");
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

      <main className="mx-auto max-w-5xl px-4 py-8 lg:px-8">
        {shared.document.kind === "outline" && outlineNodes.length > 0 ? (
          <div className="flex flex-col gap-4">
            <h1 className="font-heading text-2xl font-bold tracking-tight">{shared.document.title}</h1>
            <ProseMirrorOutlineEditor
              documentId={shared.document.id}
              nodes={outlineNodes}
              readOnly
              rootTitle={shared.document.title}
            />
          </div>
        ) : (
          <ArticleReader
            document={docRecord}
            embeddedViewSnapshots={shared.embeddedViews}
            enableKeyboardNav={false}
            navigationActions={{
              onOpenDocument: (_docId, shareToken) => {
                if (shareToken) void navigate({ to: "/share/$token", params: { token: shareToken } });
              },
            }}
            onChangeTypographyPrefs={setTypography}
            showToc
            theme={effectiveTheme}
            toc={toc}
            typographyPrefs={typography}
          />
        )}
      </main>

      <footer className="border-t py-6 text-center text-xs text-muted-foreground">
        {t("publicShare.readOnlyNote")} · {t("document.sharePoweredBy")} ·{" "}
        {t("document.shareCreatedAt", {
          time: formatTimestamp(shared.shareLink.createdAt, { variant: "iso-date" }),
        })}
      </footer>
    </div>
  );
}
