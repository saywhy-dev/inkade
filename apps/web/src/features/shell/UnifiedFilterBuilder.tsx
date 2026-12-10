import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Checkbox,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  ScrollArea,
} from "@inkade/ui";
import { ArrowLeftIcon, ChevronRightIcon, FilterIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import {
  type UnifiedFilterChipsBarProps,
  UnifiedFilterChipsBarView,
} from "./UnifiedFilterChipsBar.tsx";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  type FilterDimensionOption,
  type FilterRuleOperator,
  findFilterRule,
  setFilterRuleOperator,
  toggleFilterRuleOperator,
  toggleFilterRuleValue,
} from "./unified-filter-logic.ts";

export {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  type FilterDimensionOption,
  type FilterRuleOperator,
  toggleFilterRuleOperator,
  toggleFilterRuleValue,
  type UnifiedFilterChipsBarProps,
};

export interface UnifiedFilterTriggerProps {
  readonly dimensions: readonly FilterDimensionDefinition[];
  readonly rules: readonly ActiveFilterRule[];
  readonly onChangeRules: (next: readonly ActiveFilterRule[]) => void;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly compact?: boolean | undefined;
  readonly testId?: string | undefined;
}

function FilterDimensionListStep({
  dimensions,
  rules,
  query,
  onQueryChange,
  onSelectDim,
}: {
  readonly dimensions: readonly FilterDimensionDefinition[];
  readonly rules: readonly ActiveFilterRule[];
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly onSelectDim: (id: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const normalized = query.trim().toLowerCase();
  const visible = useMemo(
    () => dimensions.filter((d) => !normalized || d.label.toLowerCase().includes(normalized)),
    [dimensions, normalized],
  );

  return (
    <div className="flex flex-col gap-1" data-testid="unified-filter-dimensions">
      <Input
        aria-label={t("common.filterSelectDimension")}
        autoFocus
        onChange={(e) => onQueryChange(e.target.value)}
        placeholder={t("common.filterSelectDimension")}
        size="xs"
        startAddon={<SearchIcon />}
        value={query}
      />
      <ScrollArea className="max-h-60" scrollFade>
        <div className="flex flex-col gap-0.5 py-0.5">
          {visible.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">{t("common.pickerEmpty")}</p>
          ) : (
            visible.map((dim) => {
              const count = rules.find((r) => r.dimensionId === dim.id)?.values.length ?? 0;
              return (
                <button
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
                  data-filter-dimension={dim.id}
                  key={dim.id}
                  onClick={() => onSelectDim(dim.id)}
                  type="button"
                >
                  {dim.icon ? <span className="shrink-0 text-muted-foreground">{dim.icon}</span> : null}
                  <span className="min-w-0 flex-1 truncate font-medium">{dim.label}</span>
                  {count > 0 ? <span className="font-mono text-[11px] text-primary tabular-nums">{count}</span> : null}
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              );
            })
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function FilterOperatorRow({
  dimension,
  operator,
  onChangeOperator,
}: {
  readonly dimension: FilterDimensionDefinition;
  readonly operator: FilterRuleOperator | undefined;
  readonly onChangeOperator: (next: FilterRuleOperator) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (dimension.allowExclude === false && dimension.multiple === false) return null;
  const allowMulti = dimension.multiple !== false;
  const allowExclude = dimension.allowExclude !== false;
  const active: FilterRuleOperator = operator ?? "is";

  return (
    <div className="flex items-center gap-1 px-1 pb-0.5" data-testid={`unified-filter-operator-${dimension.id}`}>
      <button
        aria-pressed={active === "is"}
        className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[pressed=true]:bg-secondary aria-[pressed=true]:text-foreground"
        data-filter-operator="is"
        onClick={() => onChangeOperator("is")}
        type="button"
      >
        {t("common.filterOperatorIs")}
      </button>
      {allowMulti ? (
        <button
          aria-pressed={active === "is_any_of"}
          className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[pressed=true]:bg-secondary aria-[pressed=true]:text-foreground"
          data-filter-operator="is_any_of"
          onClick={() => onChangeOperator("is_any_of")}
          type="button"
        >
          {t("common.filterOperatorIsAnyOf")}
        </button>
      ) : null}
      {allowExclude ? (
        <button
          aria-pressed={active === "is_not"}
          className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[pressed=true]:bg-secondary aria-[pressed=true]:text-foreground"
          data-filter-operator="is_not"
          onClick={() => onChangeOperator("is_not")}
          type="button"
        >
          {t("common.filterOperatorIsNot")}
        </button>
      ) : null}
    </div>
  );
}

function FilterDimensionValuesStep({
  dimension,
  rule,
  selectedValues,
  query,
  onQueryChange,
  onBack,
  onToggleValue,
  onChangeOperator,
}: {
  readonly dimension: FilterDimensionDefinition;
  readonly rule: ActiveFilterRule | undefined;
  readonly selectedValues: ReadonlySet<string>;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly onBack: () => void;
  readonly onToggleValue: (value: string) => void;
  readonly onChangeOperator: (next: FilterRuleOperator) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const normalized = query.trim().toLowerCase();
  const visibleOptions = useMemo(
    () =>
      dimension.options.filter(
        (o) => !normalized || o.label.toLowerCase().includes(normalized) || o.value.toLowerCase().includes(normalized),
      ),
    [dimension.options, normalized],
  );

  return (
    <div className="flex flex-col gap-1" data-testid={`unified-filter-values-${dimension.id}`}>
      <div className="flex items-center gap-1 px-1 py-0.5">
        <button
          aria-label={t("common.filterBackToDimensions")}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={onBack}
          type="button"
        >
          <ArrowLeftIcon className="size-3" />
          <span>{dimension.label}</span>
        </button>
      </div>
      <Input
        aria-label={t("common.pickerSearchPlaceholder")}
        autoFocus
        onChange={(e) => onQueryChange(e.target.value)}
        placeholder={t("common.pickerSearchPlaceholder")}
        size="xs"
        startAddon={<SearchIcon />}
        value={query}
      />
      <FilterOperatorRow dimension={dimension} onChangeOperator={onChangeOperator} operator={rule?.operator} />
      <ScrollArea className="max-h-60" scrollFade>
        <div className="flex flex-col gap-0.5 py-0.5">
          {visibleOptions.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">{t("common.pickerEmpty")}</p>
          ) : (
            visibleOptions.map((opt) => (
              <button
                className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
                data-filter-value={opt.value}
                key={opt.value}
                onClick={() => onToggleValue(opt.value)}
                type="button"
              >
                <Checkbox checked={selectedValues.has(opt.value)} className="pointer-events-none shrink-0" tabIndex={-1} />
                {opt.icon ? <span className="shrink-0">{opt.icon}</span> : null}
                <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                {typeof opt.count === "number" ? (
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{opt.count}</span>
                ) : null}
              </button>
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function FilterBuilderPopoverContent({
  dimensions,
  rules,
  onChangeRules,
  onClose,
}: {
  readonly dimensions: readonly FilterDimensionDefinition[];
  readonly rules: readonly ActiveFilterRule[];
  readonly onChangeRules: (next: readonly ActiveFilterRule[]) => void;
  readonly onClose: () => void;
}): React.ReactElement {
  const [activeDimId, setActiveDimId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const activeDim = useMemo(
    () => dimensions.find((d) => d.id === activeDimId) ?? null,
    [activeDimId, dimensions],
  );
  const activeRule = activeDim ? findFilterRule(rules, activeDim.id) : undefined;
  const selectedValues = useMemo(
    () => new Set(activeRule?.values ?? []),
    [activeRule],
  );

  if (!activeDim) {
    return (
      <FilterDimensionListStep
        dimensions={dimensions}
        onQueryChange={setQuery}
        onSelectDim={(id) => {
          setActiveDimId(id);
          setQuery("");
        }}
        query={query}
        rules={rules}
      />
    );
  }
  return (
    <FilterDimensionValuesStep
      dimension={activeDim}
      onBack={() => {
        setActiveDimId(null);
        setQuery("");
      }}
      onChangeOperator={(next) => onChangeRules(setFilterRuleOperator(rules, activeDim.id, next))}
      onQueryChange={setQuery}
      onToggleValue={(value) => {
        onChangeRules(toggleFilterRuleValue(rules, activeDim, value));
        if (activeDim.multiple === false) onClose();
      }}
      query={query}
      rule={activeRule}
      selectedValues={selectedValues}
    />
  );
}

export function UnifiedFilterTrigger({
  dimensions,
  rules,
  onChangeRules,
  open: controlledOpen,
  onOpenChange,
  compact = false,
  testId = "unified-filter-trigger",
}: UnifiedFilterTriggerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen;
  const handleOpenChange = (next: boolean): void => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const activeCount = rules.length;

  return (
    <Popover onOpenChange={handleOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("common.filterAddAria")}
            className="gap-1.5"
            data-testid={testId}
            size="sm"
            title={t("common.filterAddAria")}
            variant={activeCount > 0 ? "secondary" : "ghost"}
          />
        }
      >
        <FilterIcon />
        <span className={compact ? "hidden sm:inline" : undefined}>{t("common.filterTriggerLabel")}</span>
        {activeCount > 0 ? <span className="font-mono text-[11px] tabular-nums">{activeCount}</span> : null}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-64" sideOffset={4} viewportClassName="p-1.5">
        {open ? (
          <FilterBuilderPopoverContent
            dimensions={dimensions}
            onChangeRules={onChangeRules}
            onClose={() => handleOpenChange(false)}
            rules={rules}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

export function UnifiedFilterChipsBar(props: UnifiedFilterChipsBarProps): React.ReactElement | null {
  return (
    <UnifiedFilterChipsBarView
      {...props}
      renderAddPopoverContent={(onClose) => (
        <FilterBuilderPopoverContent
          dimensions={props.dimensions}
          onChangeRules={props.onChangeRules}
          onClose={onClose}
          rules={props.rules}
        />
      )}
    />
  );
}
