"use client";

import {
  getHostInitials,
  isCustomEntityType,
  THREAD_CONFLICT_SCOPES,
  type AdeKind,
  type AdeThreadBinding,
  type ThreadBindingId,
  type ThreadConflictItem,
} from "@inkade/core";
import { CONFLICT_SCOPE_LABEL_KEYS } from "../shared/conflict-presenters.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import { AlertTriangleIcon, GitDiffIcon } from "@inkade/ui/icons";
import type React from "react";
import { Badge, Button, Card, cn, getHostToneStyle } from "@inkade/ui";

export interface ConflictHostBadge {
  readonly id: ThreadBindingId;
  readonly adeKind: AdeKind;
  readonly initials: string;
  readonly title: string;
}

/**
 * Returns compact 2-letter initials for an ADE host binding pill.
 */
export function getHostBadgeInitials(binding: Pick<AdeThreadBinding, "adeKind">): string {
  return getHostInitials(binding.adeKind);
}

/**
 * Computes visible overlapping host initials badges and overflow count for a conflict set.
 */
export function summarizeConflictHosts(
  bindings: readonly AdeThreadBinding[],
  maxVisible = 4,
): {
  readonly visible: readonly ConflictHostBadge[];
  readonly overflowCount: number;
} {
  const uniqueBindings: AdeThreadBinding[] = [];
  const seenIds = new Set<string>();
  for (const b of bindings) {
    if (seenIds.has(b.id)) continue;
    seenIds.add(b.id);
    uniqueBindings.push(b);
  }
  const safeMax = Math.max(1, maxVisible);
  const visible = uniqueBindings.slice(0, safeMax).map((b) => ({
    id: b.id,
    adeKind: b.adeKind,
    initials: getHostBadgeInitials(b),
    title: b.title,
  }));
  return {
    visible,
    overflowCount: Math.max(0, uniqueBindings.length - visible.length),
  };
}

export interface ConflictRadarBannerProps {
  readonly conflicts: readonly ThreadConflictItem[];
  readonly documentTitlesById?: ReadonlyMap<string, string> | Readonly<Record<string, string>> | undefined;
  readonly onCompare?: ((conflict: ThreadConflictItem) => void) | undefined;
  readonly onSelectBinding?: ((bindingId: ThreadBindingId, conflict: ThreadConflictItem) => void) | undefined;
  readonly className?: string | undefined;
}

function isStringReadonlyMap(
  value: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): value is ReadonlyMap<string, string> {
  return value instanceof Map;
}

function resolveConflictTargetName(
  conflict: ThreadConflictItem,
  t: ReturnType<typeof useInkadeTranslation>["t"],
  map?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): string {
  const entityKey = conflict.entityKey;
  const entityId = conflict.target.entityId;
  if (map) {
    if (isStringReadonlyMap(map)) {
      const hit = map.get(entityKey) ?? map.get(entityId);
      if (hit) return hit;
    } else {
      const hit = map[entityKey] ?? map[entityId];
      if (hit) return hit;
    }
  }
  const bindingTitle = conflict.bindings.find((b) => b.targetTitle?.trim())?.targetTitle?.trim();
  if (bindingTitle) return bindingTitle;
  return isCustomEntityType(conflict.target.entityType)
    ? t("common.customEntityLabel")
    : t(`entities.${conflict.target.entityType}`);
}

/**
 * Compact 1px neutral hairline banner surfacing concurrent ADE bindings targeting the same entity or node.
 */
export function ConflictRadarBanner({
  conflicts,
  documentTitlesById,
  onCompare,
  onSelectBinding,
  className,
}: ConflictRadarBannerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  if (conflicts.length === 0) {
    return null;
  }

  const primary = conflicts[0]!;
  const allBindings = conflicts.flatMap((c) => c.bindings);
  const { visible, overflowCount } = summarizeConflictHosts(allBindings, 4);

  const targetName = resolveConflictTargetName(primary, t, documentTitlesById);
  const isDelegateRace = primary.scope === THREAD_CONFLICT_SCOPES.byKey.DelegateRace;
  const summaryText =
    conflicts.length === 1
      ? t("agentControl.conflictSingleSummary", {
          count: primary.bindings.length,
          target: targetName,
        })
      : t("agentControl.conflictMultiSummary", {
          conflicts: conflicts.length,
          threads: allBindings.length,
        });

  return (
    <Card
      className={cn(
        "flex-row flex-wrap items-center justify-between gap-3 px-3.5 py-2.5",
        isDelegateRace ? "border-destructive-border" : "border-border",
        className,
      )}
      data-conflict-count={conflicts.length}
      data-conflict-scope={primary.scope}
      data-slot="conflict-radar-banner"
      role="status"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            "inline-flex size-[22px] shrink-0 items-center justify-center rounded-md",
            isDelegateRace
              ? "bg-destructive/12 text-destructive-text"
              : "bg-warning/12 text-warning-text dark:bg-warning/15",
          )}
        >
          <AlertTriangleIcon className="size-3.5" />
        </span>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate text-xs font-medium text-foreground">{summaryText}</span>
          <Badge size="sm" variant={isDelegateRace ? "error" : "warning"}>
            {t(CONFLICT_SCOPE_LABEL_KEYS[primary.scope])}
          </Badge>
        </div>
      </div>

      <div className="flex w-full shrink-0 items-center justify-between gap-2.5 sm:w-auto sm:justify-end">
        <div className="flex items-center" data-slot="conflict-host-pills">
          {visible.map((host) => (
            <button
              aria-label={t("agentControl.selectBindingAria", { title: host.title })}
              className={cn(
                "-ml-1.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-full border-2 border-card text-[11px] font-semibold transition-transform duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)] first:ml-0 hover:z-10 hover:scale-105",
                getHostToneStyle(host.adeKind).pillClass,
              )}
              key={host.id}
              onClick={() => onSelectBinding?.(host.id, primary)}
              title={host.title}
              type="button"
            >
              {host.initials}
            </button>
          ))}
          {overflowCount > 0 ? (
            <Badge
              className="-ml-1.5 size-6 justify-center rounded-full border-2 border-card font-mono tabular-nums text-muted-foreground"
              size="sm"
              variant="secondary"
            >
              {t("agentControl.hostOverflowCount", { count: overflowCount })}
            </Badge>
          ) : null}
        </div>

        {onCompare ? (
          <Button
            onClick={() => onCompare(primary)}
            size="xs"
            type="button"
            variant="outline"
          >
            <GitDiffIcon className="size-3.5" />
            <span>{t("agentControl.compareDiff")}</span>
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
