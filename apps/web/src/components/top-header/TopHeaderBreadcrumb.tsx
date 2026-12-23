import { type DocumentRecord, type DocumentSummary, type Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DocumentKindIcon, SpaceIcon, TagPill } from "@inkade/ui";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { formatTimestamp, getRelativeDailyBadge, getTodayDailyDate } from "../../features/shell/dates.ts";
import { resolveSpaceParentChain } from "../../features/shell/space-hierarchy.ts";
import { matchRouteMeta } from "../shell/route-meta-resolver.ts";
import { WorkspaceNavIcon } from "../shell/workspace-nav-icons.tsx";

export interface MobileRouteMeta {
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly meta: string | null;
}

interface BreadcrumbContext {
  readonly pathname: string;
  readonly searchStr: string;
  readonly isSettingsRoute: boolean;
  readonly spaces: readonly Space[];
  readonly docs: readonly DocumentSummary[];
  readonly inspectorDoc: DocumentRecord | null;
  readonly docMissing?: boolean | undefined;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}

function resolveDocumentFromRoute(
  docId: string | null,
  docs: readonly DocumentSummary[],
  inspectorDoc: DocumentRecord | null,
): DocumentSummary | DocumentRecord | null {
  if (!docId) return null;
  if (inspectorDoc?.id === docId) return inspectorDoc;
  return docs.find((d) => d.id === docId) ?? null;
}

export function resolveMobileRouteMeta({
  pathname,
  searchStr,
  isSettingsRoute,
  spaces,
  docs,
  inspectorDoc,
  docMissing = false,
  t,
}: BreadcrumbContext): MobileRouteMeta {
  const { rule, entities } = matchRouteMeta({ pathname, searchStr, isSettingsRoute });

  if (!rule) {
    return { icon: null, label: t("common.appName"), meta: null };
  }
  if (rule.id === "daily") {
    const activeDate = entities.dailyDate ?? getTodayDailyDate();
    return {
      icon: <WorkspaceNavIcon className="size-3.5 shrink-0 text-muted-foreground" iconKey="daily" />,
      label: t(rule.labelKey),
      meta: formatTimestamp(`${activeDate}T12:00:00`, { variant: "month-day" }),
    };
  }
  if (rule.id === "library") {
    return {
      icon: <WorkspaceNavIcon className="size-3.5 shrink-0 text-muted-foreground" iconKey="library" />,
      label: t(rule.labelKey),
      meta: entities.libraryTag ? `#${entities.libraryTag}` : null,
    };
  }
  if (rule.id === "space") {
    const space = entities.spaceId ? (spaces.find((s) => s.id === entities.spaceId) ?? null) : null;
    return {
      icon: <SpaceIcon color={space?.color} icon={space?.icon} size="xs" tone="mono" />,
      label: space?.name ?? t("nav.spaces"),
      meta: null,
    };
  }
  if (rule.id === "document") {
    const doc = resolveDocumentFromRoute(entities.docId, docs, inspectorDoc);
    return {
      icon: doc ? <DocumentKindIcon kind={doc.kind} size="xs" /> : null,
      label: doc?.title ?? (docMissing ? t("document.notFoundTitle") : t("common.loading")),
      meta: null,
    };
  }
  return {
    icon: <WorkspaceNavIcon className="size-3.5 shrink-0 text-muted-foreground" iconKey={rule.iconKey} />,
    label: t(rule.labelKey),
    meta: null,
  };
}

export function TopHeaderBreadcrumb({
  pathname,
  searchStr,
  isSettingsRoute,
  spaces,
  docs,
  inspectorDoc,
  docMissing = false,
}: Omit<BreadcrumbContext, "t">): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { rule, entities, isSettings } = matchRouteMeta({ pathname, searchStr, isSettingsRoute });

  if (!rule) {
    return (
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <span className="truncate font-medium text-foreground">{t("common.appName")}</span>
      </div>
    );
  }

  if (isSettings) {
    return (
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <WorkspaceNavIcon className="size-4 shrink-0 text-muted-foreground" iconKey="settings" />
        <span className="truncate font-semibold text-foreground">{t(rule.labelKey)}</span>
      </div>
    );
  }

  if (rule.id === "daily") {
    const activeDate = entities.dailyDate ?? getTodayDailyDate();
    const rel = getRelativeDailyBadge(activeDate);
    return (
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <WorkspaceNavIcon className="size-3.5 shrink-0 text-muted-foreground" iconKey="daily" />
        <span className="truncate font-medium text-foreground">
          {t(rule.labelKey)} ·{" "}
          <span className="font-mono text-xs text-muted-foreground">{activeDate}</span>
        </span>
        {rel ? <span className="hidden text-xs text-muted-foreground sm:inline">{rel}</span> : null}
      </div>
    );
  }

  if (rule.id === "library") {
    return (
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <WorkspaceNavIcon className="size-3.5 shrink-0 text-muted-foreground" iconKey="library" />
        <span className="truncate font-medium text-foreground">{t(rule.labelKey)}</span>
        {entities.libraryTag ? <TagPill size="sm" tag={entities.libraryTag} /> : null}
      </div>
    );
  }

  if (rule.id === "space") {
    const spaceChain = resolveSpaceParentChain(spaces, entities.spaceId);
    if (spaceChain.length === 0) {
      return (
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <SpaceIcon color={null} icon={null} size="xs" tone="mono" />
          <span className="truncate font-medium text-foreground">{t("nav.spaces")}</span>
        </div>
      );
    }
    const ancestors = spaceChain.slice(0, -1);
    const leaf = spaceChain[spaceChain.length - 1];
    if (!leaf) {
      return (
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <SpaceIcon color={null} icon={null} size="xs" tone="mono" />
          <span className="truncate font-medium text-foreground">{t("nav.spaces")}</span>
        </div>
      );
    }
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-sm">
        {ancestors.map((ancestor) => (
          <div className="flex min-w-0 items-center gap-1.5" key={ancestor.id}>
            <Link
              className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              params={{ spaceId: ancestor.id }}
              to="/spaces/$spaceId"
            >
              <SpaceIcon color={ancestor.color} icon={ancestor.icon} size="xs" tone="mono" />
              <span className="hidden max-w-28 truncate sm:inline">{ancestor.name}</span>
            </Link>
            <span aria-hidden="true" className="text-muted-foreground/50">
              /
            </span>
          </div>
        ))}
        <SpaceIcon color={leaf.color} icon={leaf.icon} size="xs" tone="mono" />
        <span className="truncate font-medium text-foreground">{leaf.name}</span>
      </div>
    );
  }

  if (rule.id === "document") {
    const doc = resolveDocumentFromRoute(entities.docId, docs, inspectorDoc);
    const spaceChain = doc?.spaceId ? resolveSpaceParentChain(spaces, doc.spaceId) : [];
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-sm">
        {spaceChain.map((chainSpace) => (
          <div className="flex min-w-0 items-center gap-1.5" key={chainSpace.id}>
            <Link
              className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              params={{ spaceId: chainSpace.id }}
              to="/spaces/$spaceId"
            >
              <SpaceIcon color={chainSpace.color} icon={chainSpace.icon} size="xs" tone="mono" />
              <span className="hidden max-w-28 truncate sm:inline">{chainSpace.name}</span>
            </Link>
            <span aria-hidden="true" className="text-muted-foreground/50">
              /
            </span>
          </div>
        ))}
        {doc ? <DocumentKindIcon kind={doc.kind} size="xs" /> : null}
        <span className="truncate font-medium text-foreground">
          {doc?.title ?? (docMissing ? t("document.notFoundTitle") : t("common.loading"))}
        </span>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <WorkspaceNavIcon className="size-3.5 shrink-0 text-muted-foreground" iconKey={rule.iconKey} />
      <span className="truncate font-medium text-foreground">{t(rule.labelKey)}</span>
    </div>
  );
}
