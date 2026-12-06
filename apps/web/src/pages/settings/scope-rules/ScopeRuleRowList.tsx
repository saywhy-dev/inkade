import type { ProjectScopeRule, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, SettingsEmptyCard, SettingsGroup } from "@inkade/ui";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import type React from "react";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";
import { SpaceBadgesPair } from "./SpaceBadgesPair.tsx";

export interface ScopeRuleRowListProps {
  readonly isPending: boolean;
  readonly rules: readonly ProjectScopeRule[];
  readonly matchedRuleIds: ReadonlySet<string>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly onEdit: (rule: ProjectScopeRule) => void;
}

export function ScopeRuleRowList({
  isPending,
  rules,
  matchedRuleIds,
  spaceById,
  onEdit,
}: ScopeRuleRowListProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isPending) {
    return <SettingsGroupSkeleton rows={3} variant="rule" />;
  }

  if (rules.length === 0) {
    return <SettingsEmptyCard title={t("settings.noRules")} />;
  }

  return (
    <SettingsGroup>
      {rules.map((rule) => (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5 ${
            matchedRuleIds.has(rule.id) ? "bg-success/[0.06]" : ""
          }`}
          key={rule.id}
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge size="sm" variant="outline">{rule.matchType}</Badge>
              <code className="font-mono text-xs font-semibold text-foreground">{rule.pattern}</code>
              <Badge size="sm" variant="secondary">
                {t("settings.priorityBadge", { priority: rule.priority })}
              </Badge>
            </div>
            <SpaceBadgesPair
              readonlySpaceIds={rule.readonlySpaceIds}
              spaceById={spaceById}
              writableSpaceIds={rule.writableSpaceIds}
            />
          </div>

          <Button onClick={() => onEdit(rule)} size="xs" variant="outline">
            <Pen2Icon />
            {t("common.edit")}
          </Button>
        </div>
      ))}
    </SettingsGroup>
  );
}
