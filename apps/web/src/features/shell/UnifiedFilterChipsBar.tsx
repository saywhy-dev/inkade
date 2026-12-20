import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { BookmarkCheckIcon, CloseIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  formatRuleValuesSummary,
  toggleFilterRuleOperator,
} from "./unified-filter-logic.ts";
import { FILTER_RULE_OPERATORS } from "@inkade/core";

export interface UnifiedFilterChipsBarProps {
  readonly dimensions: readonly FilterDimensionDefinition[];
  readonly rules: readonly ActiveFilterRule[];
  readonly onChangeRules: (next: readonly ActiveFilterRule[]) => void;
  readonly onClearAll?: (() => void) | undefined;
  readonly onSaveView?: (() => void) | undefined;
  readonly saveViewLabel?: string | undefined;
  readonly saveViewPending?: boolean | undefined;
  readonly testId?: string | undefined;
  readonly renderAddPopoverContent?: ((onClose: () => void) => React.ReactElement) | undefined;
}

function ActiveFilterChipItem({
  rule,
  dimension,
  onToggleOperator,
  onRemove,
}: {
  readonly rule: ActiveFilterRule;
  readonly dimension: FilterDimensionDefinition;
  readonly onToggleOperator: () => void;
  readonly onRemove: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  let opLabel = t("common.filterOperatorIs");
  if (rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot) opLabel = t("common.filterOperatorIsNot");
  else if (rule.operator === FILTER_RULE_OPERATORS.byKey.IsAnyOf) opLabel = t("common.filterOperatorIsAnyOf");

  return (
    <div
      className="inline-flex h-6 items-center overflow-hidden rounded-md border border-border bg-card text-xs"
      data-filter-chip={rule.dimensionId}
    >
      <span className="inline-flex items-center gap-1 px-2 text-muted-foreground">
        {dimension.icon ? <span className="shrink-0">{dimension.icon}</span> : null}
        <span>{dimension.label}</span>
      </span>
      {dimension.allowExclude !== false ? (
        <button
          aria-label={t("common.filterToggleOperatorAria")}
          aria-pressed={rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot}
          className={`h-full cursor-pointer border-x border-border/60 px-1.5 text-[11px] font-medium transition-colors ${
            rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot
              ? "bg-destructive/10 text-destructive-text hover:bg-destructive/15"
              : "text-muted-foreground hover:bg-accent hover:text-foreground"
          }`}
          data-filter-chip-op={rule.dimensionId}
          onClick={onToggleOperator}
          title={t("common.filterToggleOperatorAria")}
          type="button"
        >
          {opLabel}
        </button>
      ) : (
        <span className="border-x border-border/60 px-1.5 text-[11px] text-muted-foreground">
          {opLabel}
        </span>
      )}
      <span className="max-w-44 truncate px-2 font-medium text-foreground">
        {formatRuleValuesSummary(dimension, rule.values)}
      </span>
      <Button
        aria-label={t("common.filterRemoveRuleAria", { label: dimension.label })}
        className="h-full rounded-none border-l border-border/60 px-1.5 text-muted-foreground"
        data-filter-chip-remove={rule.dimensionId}
        onClick={onRemove}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <CloseIcon />
      </Button>
    </div>
  );
}

export function UnifiedFilterChipsBarView({
  dimensions,
  rules,
  onChangeRules,
  onClearAll,
  onSaveView,
  saveViewLabel,
  saveViewPending = false,
  testId = "unified-filter-chips-bar",
  renderAddPopoverContent,
}: UnifiedFilterChipsBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [addOpen, setAddOpen] = useState(false);

  const dimById = new Map(dimensions.map((d) => [d.id, d]));
  const visibleRules = rules.filter((rule) => dimById.has(rule.dimensionId));
  if (visibleRules.length === 0) return null;

  return (
    <div
      className="flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-4 py-1 lg:px-6"
      data-testid={testId}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {visibleRules.map((rule) => {
          const dim = dimById.get(rule.dimensionId);
          if (!dim) return null;
          return (
            <ActiveFilterChipItem
              dimension={dim}
              key={rule.dimensionId}
              onRemove={() => onChangeRules(rules.filter((r) => r.dimensionId !== rule.dimensionId))}
              onToggleOperator={() => onChangeRules(toggleFilterRuleOperator(rules, rule.dimensionId))}
              rule={rule}
            />
          );
        })}
        {renderAddPopoverContent ? (
          <Popover onOpenChange={setAddOpen} open={addOpen}>
            <PopoverTrigger
              render={<Button aria-label={t("common.filterAddAria")} size="icon-xs" title={t("common.filterAddAria")} variant="ghost" />}
            >
              <PlusIcon className="size-3.5" />
            </PopoverTrigger>
            <PopoverPopup align="start" className="w-64 p-1.5" density="flush" sideOffset={4}>
              {addOpen ? renderAddPopoverContent(() => setAddOpen(false)) : null}
            </PopoverPopup>
          </Popover>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button onClick={() => (onClearAll ? onClearAll() : onChangeRules([]))} size="xs" type="button" variant="ghost">
          {t("common.filterClearAll")}
        </Button>
        {onSaveView ? (
          <Button loading={saveViewPending} onClick={onSaveView} size="xs" type="button" variant="secondary">
            <BookmarkCheckIcon className="size-3.5" />
            <span>{saveViewLabel ?? t("common.filterSaveAsView")}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
