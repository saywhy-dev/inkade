"use client";

import type { ScopeEffectiveSummary, TokenScope } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge } from "@inkade/ui";
import type React from "react";
import { getPermissionLabels } from "../shared/scope-labels.ts";
import { formatEntityTypePatternLabel } from "./ScopeSentence.tsx";

export function ScopeSummaryBadges({
  value,
  summary,
  effectiveCountLabel,
}: {
  readonly value: TokenScope;
  readonly summary: ScopeEffectiveSummary;
  readonly effectiveCountLabel: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const permissionLabelMap = getPermissionLabels(t);
  let entityTypeSummaryLabel = t("scope.allEntityTypes");
  let entityTypeVariant: "outline" | "destructive" = "outline";
  if (summary.allowedEntityTypes !== null) {
    if (summary.allowedEntityTypes.length === 0) {
      entityTypeSummaryLabel = t("scope.denyAllEntityTypes");
      entityTypeVariant = "destructive";
    } else {
      entityTypeSummaryLabel = summary.allowedEntityTypes
        .map((pattern) => formatEntityTypePatternLabel(pattern, t))
        .join(", ");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-3 text-xs">
      <Badge size="sm" variant="default">
        {permissionLabelMap[summary.permission]}
      </Badge>
      <Badge size="sm" variant="outline">
        {effectiveCountLabel}
      </Badge>
      {summary.includeDescendants && value.spaceIds !== "*" && (
        <Badge size="sm" variant="info">
          {t("scope.plusDescendants")}
        </Badge>
      )}
      <Badge size="sm" variant={entityTypeVariant}>
        {entityTypeSummaryLabel}
      </Badge>
      {summary.tagAllowlist && summary.tagAllowlist.length > 0 && (
        <Badge size="sm" variant="secondary">
          {t("scope.tagsSummary", {
            tags: summary.tagAllowlist.map((tag) => `#${tag}`).join(" "),
          })}
        </Badge>
      )}
      {summary.denyHardDelete && (
        <Badge size="sm" variant="warning">
          {t("scope.noHardDeleteBadge")}
        </Badge>
      )}
    </div>
  );
}
