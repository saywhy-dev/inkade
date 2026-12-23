import { FILTER_RULE_OPERATORS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Drawer,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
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

export interface UnifiedFilterChipsBarProps {
  readonly dimensions: readonly FilterDimensionDefinition[];
  readonly rules: readonly ActiveFilterRule[];
  readonly lockedDimensionIds?: readonly string[] | undefined;
  readonly onChangeRules: (next: readonly ActiveFilterRule[]) => void;
  readonly onClearAll?: (() => void) | undefined;
  readonly onSaveView?: (() => void) | undefined;
  readonly saveViewLabel?: string | undefined;
  readonly saveViewPending?: boolean | undefined;
  readonly testId?: string | undefined;
  readonly isMobile?: boolean | undefined;
  readonly renderAddPopoverContent?: ((onClose: () => void) => React.ReactElement) | undefined;
  readonly renderDimensionPopoverContent?:
    | ((dimension: FilterDimensionDefinition, onClose: () => void) => React.ReactElement)
    | undefined;
}

function getOperatorLabel(
  operator: ActiveFilterRule["operator"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (operator === FILTER_RULE_OPERATORS.byKey.IsNot) return t("common.filterOperatorIsNot");
  if (operator === FILTER_RULE_OPERATORS.byKey.IsAnyOf) return t("common.filterOperatorIsAnyOf");
  return t("common.filterOperatorIs");
}

function formatRawValuesSummary(values: readonly string[]): string {
  if (values.length <= 2) return values.join(", ");
  return `${values[0]} +${values.length - 1}`;
}

function UnknownFilterChipItem({
  rule,
  onRemove,
}: {
  readonly rule: ActiveFilterRule;
  readonly onRemove: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const opLabel = getOperatorLabel(rule.operator, t);

  return (
    <div
      className="inline-flex h-6 items-center overflow-hidden rounded-md border border-border/80 bg-muted/50 text-xs text-muted-foreground"
      data-filter-chip={rule.dimensionId}
      data-filter-chip-unknown="true"
      title={t("common.filterUnknownDimension")}
    >
      <span className="inline-flex items-center gap-1 px-2 font-medium">
        <span>{rule.dimensionId}</span>
      </span>
      <span className="border-x border-border/60 px-1.5 text-[11px]">{opLabel}</span>
      <span className="max-w-44 truncate px-2">{formatRawValuesSummary(rule.values)}</span>
      <Button
        aria-label={t("common.filterRemoveRuleAria", { label: rule.dimensionId })}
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

function ActiveFilterChipItem({
  rule,
  dimension,
  onToggleOperator,
  onRemove,
  renderDimensionPopoverContent,
}: {
  readonly rule: ActiveFilterRule;
  readonly dimension: FilterDimensionDefinition;
  readonly onToggleOperator: () => void;
  readonly onRemove: () => void;
  readonly renderDimensionPopoverContent?:
    | ((dimension: FilterDimensionDefinition, onClose: () => void) => React.ReactElement)
    | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [editOpen, setEditOpen] = useState(false);
  const opLabel = getOperatorLabel(rule.operator, t);
  const valuesSummary = formatRuleValuesSummary(dimension, rule.values);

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
      {renderDimensionPopoverContent ? (
        <Popover onOpenChange={setEditOpen} open={editOpen}>
          <PopoverTrigger
            render={
              <button
                aria-expanded={editOpen}
                aria-label={t("common.filterEditValueAria", { label: dimension.label })}
                className="h-full max-w-44 cursor-pointer truncate px-2 font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--border-focus)]"
                data-filter-chip-value={rule.dimensionId}
                title={t("common.filterEditValueAria", { label: dimension.label })}
                type="button"
              />
            }
          >
            {valuesSummary}
          </PopoverTrigger>
          <PopoverPopup align="start" className="w-64 p-1.5" density="flush" sideOffset={4}>
            {editOpen ? renderDimensionPopoverContent(dimension, () => setEditOpen(false)) : null}
          </PopoverPopup>
        </Popover>
      ) : (
        <span
          className="max-w-44 truncate px-2 font-medium text-foreground"
          data-filter-chip-value={rule.dimensionId}
        >
          {valuesSummary}
        </span>
      )}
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
  lockedDimensionIds,
  onChangeRules,
  onClearAll,
  onSaveView,
  saveViewLabel,
  saveViewPending = false,
  testId = "unified-filter-chips-bar",
  isMobile = false,
  renderAddPopoverContent,
  renderDimensionPopoverContent,
}: UnifiedFilterChipsBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [addOpen, setAddOpen] = useState(false);

  const dimById = new Map(dimensions.map((d) => [d.id, d]));
  const lockedSet = new Set(lockedDimensionIds ?? []);
  const visibleRules = rules.filter((rule) => !lockedSet.has(rule.dimensionId));
  if (visibleRules.length === 0) return null;

  let addFilterControl: React.ReactNode = null;
  if (renderAddPopoverContent) {
    if (isMobile) {
      addFilterControl = (
        <>
          <Button
            aria-label={t("common.filterAddAria")}
            onClick={() => setAddOpen(true)}
            size="icon-xs"
            title={t("common.filterAddAria")}
            type="button"
            variant="ghost"
          >
            <PlusIcon className="size-3.5" />
          </Button>
          <Drawer onOpenChange={setAddOpen} open={addOpen} side="bottom">
            <DrawerPopup
              data-testid="unified-filter-chips-mobile-sheet"
              showBar
              showCloseButton
            >
              <DrawerHeader bordered>
                <DrawerTitle>{t("common.filterSheetTitle")}</DrawerTitle>
              </DrawerHeader>
              <DrawerPanel className="px-3 pb-4 pt-2" padding="none">
                {addOpen ? renderAddPopoverContent(() => setAddOpen(false)) : null}
              </DrawerPanel>
            </DrawerPopup>
          </Drawer>
        </>
      );
    } else {
      addFilterControl = (
        <Popover onOpenChange={setAddOpen} open={addOpen}>
          <PopoverTrigger
            render={
              <Button
                aria-label={t("common.filterAddAria")}
                size="icon-xs"
                title={t("common.filterAddAria")}
                variant="ghost"
              />
            }
          >
            <PlusIcon className="size-3.5" />
          </PopoverTrigger>
          <PopoverPopup
            align="start"
            className="w-[min(420px,calc(100vw-24px))] p-2"
            density="flush"
            sideOffset={4}
          >
            {addOpen ? renderAddPopoverContent(() => setAddOpen(false)) : null}
          </PopoverPopup>
        </Popover>
      );
    }
  }

  return (
    <div
      className="flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-4 py-1 lg:px-6"
      data-testid={testId}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {visibleRules.map((rule) => {
          const dim = dimById.get(rule.dimensionId);
          const removeRule = (): void =>
            onChangeRules(rules.filter((r) => r.dimensionId !== rule.dimensionId));
          if (!dim) {
            return (
              <UnknownFilterChipItem
                key={rule.dimensionId}
                onRemove={removeRule}
                rule={rule}
              />
            );
          }
          return (
            <ActiveFilterChipItem
              dimension={dim}
              key={rule.dimensionId}
              onRemove={removeRule}
              onToggleOperator={() => onChangeRules(toggleFilterRuleOperator(rules, rule.dimensionId))}
              renderDimensionPopoverContent={renderDimensionPopoverContent}
              rule={rule}
            />
          );
        })}
        {addFilterControl}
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
