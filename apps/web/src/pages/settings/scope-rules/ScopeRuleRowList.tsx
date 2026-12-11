import type { ProjectScopeRule, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingsGroup,
} from "@inkade/ui";
import { MoreHorizontalIcon, PencilIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";
import { SpaceBadgesPair } from "./SpaceBadgesPair.tsx";

export interface ScopeRuleRowListProps {
  readonly isPending: boolean;
  readonly rules: readonly ProjectScopeRule[];
  readonly matchedRuleIds: ReadonlySet<string>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly onEdit: (rule: ProjectScopeRule) => void;
  readonly onRequestDelete?: ((rule: ProjectScopeRule) => void) | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly action?: React.ReactNode | undefined;
}

export function ScopeRuleRowList({
  isPending,
  rules,
  matchedRuleIds,
  spaceById,
  onEdit,
  onRequestDelete,
  title,
  description,
  action,
}: ScopeRuleRowListProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isPending) {
    return <SettingsGroupSkeleton rows={3} showGroupHeader={Boolean(title)} variant="rule" />;
  }

  return (
    <SettingsGroup action={action} description={description} title={title}>
      {rules.length === 0 ? (
        <div className="px-4 py-4 text-xs text-muted-foreground sm:px-5">
          {t("settings.noRules")}
        </div>
      ) : (
        rules.map((rule) => (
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

            {onRequestDelete ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      aria-label={t("common.moreActions")}
                      size="icon-xs"
                      title={t("common.moreActions")}
                      variant="ghost"
                    />
                  }
                >
                  <MoreHorizontalIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => onEdit(rule)}>
                    <PencilIcon />
                    <span>{t("common.edit")}</span>
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem onClick={() => onRequestDelete(rule)} variant="destructive">
                    <TrashIcon />
                    <span>{t("common.delete")}</span>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : (
              <Button onClick={() => onEdit(rule)} size="xs" variant="outline">
                <PencilIcon />
                {t("common.edit")}
              </Button>
            )}
          </div>
        ))
      )}
    </SettingsGroup>
  );
}
