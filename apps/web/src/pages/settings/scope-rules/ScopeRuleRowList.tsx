import type { ProjectScopeRule, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  InlineCallout,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingsGroup,
} from "@inkade/ui";
import { InfoCircleIcon, MoreHorizontalIcon, PencilIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "../SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "../SettingsSkeletons.tsx";
import { formatMatchTypeLabel } from "./rule-form-schema.ts";
import { SpaceBadgesPair } from "./SpaceBadgesPair.tsx";

export interface ScopeRuleRowListProps {
  readonly isPending: boolean;
  readonly isError?: boolean | undefined;
  readonly error?: unknown;
  readonly onRetry?: (() => void) | undefined;
  readonly canManage?: boolean | undefined;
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
  isError = false,
  error,
  onRetry,
  canManage = true,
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
    <SettingsGroup action={canManage ? action : undefined} description={description} title={title}>
      <div className="border-b border-border/70 px-4 py-3 sm:px-5">
        <InlineCallout
          icon={<InfoCircleIcon />}
          testId="scope-rules-narrowing-notice"
          tone="info"
        >
          {t("settings.rulesNarrowingBoundaryNotice")}
        </InlineCallout>
      </div>
      {!canManage && !isError ? (
        <SettingsReadOnlyNotice
          message={t("connect.adminRequiredNote")}
          testId="scope-rules-panel-readonly-hint"
        />
      ) : null}
      <SettingsPanelStateShell
        emptyLabel={t("settings.noRules")}
        emptyTestId="scope-rules-panel-empty"
        error={error}
        errorTestId="scope-rules-panel-error"
        isEmpty={rules.length === 0}
        isError={isError}
        isPending={false}
        onRetry={onRetry ?? (() => undefined)}
      >
        {rules.map((rule) => (
          <div
            className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5 ${
              matchedRuleIds.has(rule.id) ? "bg-success/[0.06]" : ""
            }`}
            key={rule.id}
          >
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge size="sm" variant="outline">{formatMatchTypeLabel(rule.matchType, t)}</Badge>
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

            {canManage ? (
              onRequestDelete ? (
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
              )
            ) : null}
          </div>
        ))}
      </SettingsPanelStateShell>
    </SettingsGroup>
  );
}
