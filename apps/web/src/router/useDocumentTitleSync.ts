import {
  resolveDocumentDisplayTitle,
  type DocumentRecord,
  type DocumentSummary,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { extractRouteEntityIds } from "../components/shell/route-meta-resolver.ts";
import { resolveRouteStaticData } from "../features/shell/route-meta.ts";
import { getSettingsSectionEntry } from "../pages/settings/registry.ts";
import { resolveSettingsSection } from "../pages/settings/types.ts";

const NO_DOC_QUERY_KEY = ["inkade", "document", "__title_sync_none__"] as const;
const ACTIVE_DOCS_CACHE_LIMIT = 300;

export function formatAppDocumentTitle(pageTitle: string | null | undefined, appName: string): string {
  const cleaned = pageTitle?.trim();
  if (!cleaned || cleaned === appName) {
    return appName;
  }
  return `${cleaned} · ${appName}`;
}

export function useDocumentTitleSync(): void {
  const { t } = useInkadeTranslation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const matches = useRouterState({ select: (s) => s.matches });

  const entities = extractRouteEntityIds({ pathname, matches });
  const activeDocId =
    pathname.startsWith("/docs/") && pathname !== "/docs/new" ? entities.docId : null;

  const cachedDocQuery = useQuery<DocumentRecord>({
    queryKey: activeDocId ? inkadeQueryKeys.document(activeDocId) : NO_DOC_QUERY_KEY,
    queryFn: () => Promise.reject(new Error("title sync reads React Query cache only")),
    enabled: false,
  });

  const cachedListQuery = useQuery<readonly DocumentSummary[]>({
    queryKey: inkadeQueryKeys.documents({ limit: ACTIVE_DOCS_CACHE_LIMIT }),
    queryFn: () => Promise.reject(new Error("title sync reads React Query cache only")),
    enabled: false,
  });

  const matchedDoc =
    cachedDocQuery.data ??
    (activeDocId
      ? cachedListQuery.data?.find((item) => item.id === activeDocId)
      : undefined);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const appName = t("common.appName");

    if (pathname.startsWith("/invite/")) {
      document.title = formatAppDocumentTitle(t("invite.pageTitle"), appName);
      return;
    }

    if (pathname === "/trash") {
      document.title = formatAppDocumentTitle(t("nav.trash"), appName);
      return;
    }

    if (pathname === "/settings" || pathname.startsWith("/settings/")) {
      const leaf = matches[matches.length - 1];
      const rawSection =
        leaf && typeof leaf.params === "object" && leaf.params !== null
          ? (leaf.params as Record<string, unknown>)["section"]
          : undefined;
      const sectionEntry = getSettingsSectionEntry(
        resolveSettingsSection(typeof rawSection === "string" ? rawSection : undefined),
      );
      document.title = formatAppDocumentTitle(t(sectionEntry.labelKey), appName);
      return;
    }

    if (activeDocId) {
      // While the document is still loading there is no title to show yet. Falling back to the
      // "untitled" copy flashes a wrong (and private-looking) label for the first frames.
      if (!matchedDoc) {
        document.title = appName;
        return;
      }
      document.title = formatAppDocumentTitle(
        resolveDocumentDisplayTitle(matchedDoc, t("tabs.untitled")),
        appName,
      );
      return;
    }

    if (entities.dailyDate) {
      document.title = formatAppDocumentTitle(`${t("tabs.daily")} ${entities.dailyDate}`, appName);
      return;
    }

    const staticMeta = resolveRouteStaticData(matches);
    const hasMatchedLeaf = matches.length > 1;
    if (!hasMatchedLeaf && pathname !== "/") {
      document.title = formatAppDocumentTitle(t("common.notFoundTitle"), appName);
      return;
    }

    if (staticMeta.tabTitleKey) {
      document.title = formatAppDocumentTitle(t(staticMeta.tabTitleKey), appName);
      return;
    }

    // Public surfaces (share links, digital gardens, quick capture, clipper pairing, mobile canvas)
    // ship a meaningful server-rendered `<title>`/og:title, and each public page updates it itself
    // (`usePublicDocumentTitle`) after client-side navigation. Never overwrite it here: doing so
    // either downgraded the SSR title or kept the previous article's title forever.
    if (staticMeta.isPublic) return;

    document.title = appName;
  }, [activeDocId, entities.dailyDate, matchedDoc, matches, pathname, t]);
}
