import { FILTER_RULE_OPERATORS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, Input, ScrollArea } from "@inkade/ui";
import { CheckIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useId, useMemo, useRef, useState } from "react";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  type FilterDimensionOption,
  type FilterRuleOperator,
  findFilterRule,
  setFilterRuleOperator,
  toggleFilterRuleValue,
} from "./unified-filter-logic.ts";

export interface CrossDimensionMatch {
  readonly key: string;
  readonly dimension: FilterDimensionDefinition;
  readonly option: FilterDimensionOption;
}

function isPureBooleanDimension(dimension: FilterDimensionDefinition): boolean {
  return (
    dimension.multiple === false &&
    dimension.allowExclude === false &&
    dimension.options.length === 1
  );
}

function buildCrossDimensionMatches(
  dimensions: readonly FilterDimensionDefinition[],
  rawQuery: string,
): readonly CrossDimensionMatch[] {
  const normalized = rawQuery.trim().toLowerCase();
  if (!normalized) return [];
  const matches: CrossDimensionMatch[] = [];
  for (const dimension of dimensions) {
    const dimMatches = dimension.label.toLowerCase().includes(normalized);
    for (const option of dimension.options) {
      if (
        dimMatches ||
        option.label.toLowerCase().includes(normalized) ||
        option.value.toLowerCase().includes(normalized)
      ) {
        matches.push({ key: `${dimension.id}:${option.value}`, dimension, option });
      }
    }
  }
  return matches;
}

function OptionSelectionIndicator({
  checked,
  excluded,
  multiple,
  pureBoolean = false,
}: {
  readonly checked: boolean;
  readonly excluded: boolean;
  readonly multiple: boolean;
  readonly pureBoolean?: boolean | undefined;
}): React.ReactElement {
  if (pureBoolean) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors",
          checked ? "border-primary bg-primary" : "border-input bg-muted",
        )}
      >
        <span
          className={cn(
            "size-3 rounded-full bg-background shadow-xs transition-transform",
            checked ? "translate-x-3" : "translate-x-0.5",
          )}
        />
      </span>
    );
  }
  if (!multiple) {
    let radioClass = "border-input bg-background";
    if (checked) {
      radioClass = excluded
        ? "border-destructive-border bg-destructive/15 text-destructive-text"
        : "border-primary bg-primary/12 text-primary";
    }
    return (
      <span
        aria-hidden="true"
        className={cn(
          "flex size-3.5 shrink-0 items-center justify-center rounded-full border transition-colors",
          radioClass,
        )}
      >
        {checked ? <span className="size-1.5 rounded-full bg-current" /> : null}
      </span>
    );
  }
  let checkboxClass = "border-input bg-background";
  if (checked) {
    checkboxClass = excluded
      ? "border-destructive-border bg-destructive/15 text-destructive-text"
      : "border-primary bg-primary text-primary-foreground";
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
        checkboxClass,
      )}
    >
      {checked ? <CheckIcon className="size-2.5" /> : null}
    </span>
  );
}

function FilterOperatorRow({
  dimension,
  isExcluded,
  selectedCount,
  onChangeExcluded,
}: {
  readonly dimension: FilterDimensionDefinition;
  readonly isExcluded: boolean;
  readonly selectedCount: number;
  readonly onChangeExcluded: (excluded: boolean) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (dimension.allowExclude === false) return null;
  const allowMulti = dimension.multiple !== false;
  const positiveOperator: FilterRuleOperator =
    allowMulti && selectedCount > 1
      ? FILTER_RULE_OPERATORS.byKey.IsAnyOf
      : FILTER_RULE_OPERATORS.byKey.Is;
  const positiveLabel =
    positiveOperator === FILTER_RULE_OPERATORS.byKey.IsAnyOf
      ? t("common.filterOperatorIsAnyOf")
      : t("common.filterOperatorIs");

  return (
    <div
      className="flex items-center gap-1"
      data-testid={`unified-filter-operator-${dimension.id}`}
    >
      <button
        aria-pressed={!isExcluded}
        className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[pressed=true]:bg-secondary aria-[pressed=true]:text-foreground"
        data-filter-operator={positiveOperator}
        onClick={() => onChangeExcluded(false)}
        type="button"
      >
        {positiveLabel}
      </button>
      <button
        aria-pressed={isExcluded}
        className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[pressed=true]:bg-destructive/12 aria-[pressed=true]:text-destructive-text"
        data-filter-operator={FILTER_RULE_OPERATORS.byKey.IsNot}
        onClick={() => onChangeExcluded(true)}
        type="button"
      >
        {t("common.filterOperatorIsNot")}
      </button>
    </div>
  );
}

function FilterDimensionValuesPane({
  dimension,
  isExcluded,
  selectedValues,
  onToggleValue,
  onChangeExcluded,
  showHeader = true,
  className,
}: {
  readonly dimension: FilterDimensionDefinition;
  readonly isExcluded: boolean;
  readonly selectedValues: ReadonlySet<string>;
  readonly onToggleValue: (value: string) => void;
  readonly onChangeExcluded: (excluded: boolean) => void;
  readonly showHeader?: boolean | undefined;
  readonly className?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const pureBoolean = isPureBooleanDimension(dimension);
  const allowMulti = dimension.multiple !== false;
  const listRole = allowMulti || pureBoolean ? "group" : "radiogroup";
  const optionRole = allowMulti || pureBoolean ? "checkbox" : "radio";

  return (
    <div
      className={cn("flex min-h-0 flex-col gap-1.5", className)}
      data-testid={`unified-filter-values-${dimension.id}`}
    >
      {showHeader || dimension.allowExclude !== false ? (
        <div className="flex min-h-6 items-center justify-between gap-2 px-1">
          {showHeader ? (
            <span className="truncate text-[11px] font-medium text-muted-foreground">
              {dimension.label}
            </span>
          ) : (
            <span />
          )}
          <FilterOperatorRow
            dimension={dimension}
            isExcluded={isExcluded}
            onChangeExcluded={onChangeExcluded}
            selectedCount={selectedValues.size}
          />
        </div>
      ) : null}
      <ScrollArea className="max-h-64" lockAxis="x" scrollFade>
        <div
          aria-label={dimension.label}
          className="flex flex-col gap-0.5 py-0.5"
          role={listRole}
        >
          {dimension.options.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {t("common.pickerEmpty")}
            </p>
          ) : (
            dimension.options.map((opt) => {
              const checked = selectedValues.has(opt.value);
              return (
                <button
                  aria-checked={checked}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--border-focus)]"
                  data-filter-value={opt.value}
                  key={opt.value}
                  onClick={() => onToggleValue(opt.value)}
                  role={optionRole}
                  type="button"
                >
                  <OptionSelectionIndicator
                    checked={checked}
                    excluded={isExcluded}
                    multiple={allowMulti}
                    pureBoolean={pureBoolean}
                  />
                  {opt.icon ? <span className="shrink-0">{opt.icon}</span> : null}
                  <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                  {typeof opt.count === "number" ? (
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {opt.count}
                    </span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function FilterSearchResultsList({
  listboxId,
  optionIdPrefix,
  matches,
  rules,
  pendingExcludedByDim,
  highlightIndex,
  onHighlight,
  onToggleMatch,
}: {
  readonly listboxId: string;
  readonly optionIdPrefix: string;
  readonly matches: readonly CrossDimensionMatch[];
  readonly rules: readonly ActiveFilterRule[];
  readonly pendingExcludedByDim: Readonly<Record<string, boolean>>;
  readonly highlightIndex: number;
  readonly onHighlight: (index: number) => void;
  readonly onToggleMatch: (match: CrossDimensionMatch) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (matches.length === 0) {
    return (
      <p
        className="px-3 py-6 text-center text-xs text-muted-foreground"
        data-testid="unified-filter-search-empty"
        role="status"
      >
        {t("common.filterSearchEmpty")}
      </p>
    );
  }
  return (
    <ScrollArea className="max-h-64" lockAxis="x" scrollFade>
      <div
        aria-label={t("common.filterSearchResultsAria")}
        aria-multiselectable="true"
        className="flex flex-col gap-0.5 py-0.5"
        data-testid="unified-filter-search-results"
        id={listboxId}
        role="listbox"
      >
        {matches.map((match, index) => {
          const rule = findFilterRule(rules, match.dimension.id);
          const selected = Boolean(rule?.values.includes(match.option.value));
          const isExcluded = rule
            ? rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot
            : Boolean(pendingExcludedByDim[match.dimension.id]);
          const highlighted = index === highlightIndex;
          return (
            <button
              aria-selected={selected}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors",
                highlighted ? "bg-accent" : "hover:bg-accent",
              )}
              data-filter-dimension={match.dimension.id}
              data-filter-search-option={match.key}
              data-filter-value={match.option.value}
              data-highlighted={highlighted ? "true" : undefined}
              id={`${optionIdPrefix}-${index}`}
              key={match.key}
              onClick={() => onToggleMatch(match)}
              onMouseEnter={() => onHighlight(index)}
              role="option"
              type="button"
            >
              <OptionSelectionIndicator
                checked={selected}
                excluded={isExcluded}
                multiple={match.dimension.multiple !== false}
                pureBoolean={isPureBooleanDimension(match.dimension)}
              />
              {match.option.icon ? <span className="shrink-0">{match.option.icon}</span> : null}
              <span className="min-w-0 flex-1 truncate">{match.option.label}</span>
              {selected && isExcluded ? (
                <Badge className="shrink-0" size="xs" variant="error">
                  {t("common.filterSearchBadgeExclude")}
                </Badge>
              ) : null}
              <Badge className="shrink-0" size="xs" variant="secondary">
                {match.dimension.label}
              </Badge>
            </button>
          );
        })}
      </div>
    </ScrollArea>
  );
}

function DimensionNavRail({
  dimensions,
  rules,
  activeDimId,
  isMobile,
  onSelectDim,
  onClickDim,
}: {
  readonly dimensions: readonly FilterDimensionDefinition[];
  readonly rules: readonly ActiveFilterRule[];
  readonly activeDimId: string;
  readonly isMobile: boolean;
  readonly onSelectDim: (id: string) => void;
  readonly onClickDim: (dim: FilterDimensionDefinition) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const tabRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());

  const handleKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ): void => {
    const prevKey = isMobile ? "ArrowLeft" : "ArrowUp";
    const nextKey = isMobile ? "ArrowRight" : "ArrowDown";
    if (event.key !== prevKey && event.key !== nextKey) return;
    if (dimensions.length === 0) return;
    event.preventDefault();
    const delta = event.key === nextKey ? 1 : -1;
    const nextIndex = (index + delta + dimensions.length) % dimensions.length;
    const nextDim = dimensions[nextIndex];
    if (!nextDim) return;
    onSelectDim(nextDim.id);
    tabRefs.current.get(nextDim.id)?.focus();
  };

  return (
    <div
      aria-label={t("common.filterDimensionsAria")}
      aria-orientation={isMobile ? "horizontal" : "vertical"}
      className={cn(
        isMobile
          ? "flex shrink-0 items-center gap-1 overflow-x-auto pb-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          : "flex w-[132px] shrink-0 flex-col gap-0.5 border-r border-border/60 pr-1.5",
      )}
      data-testid="unified-filter-dimensions"
      role="tablist"
    >
      {dimensions.map((dim, index) => {
        const rule = findFilterRule(rules, dim.id);
        const count = rule?.values.length ?? 0;
        const excluded = rule?.operator === FILTER_RULE_OPERATORS.byKey.IsNot;
        const active = dim.id === activeDimId;
        const pureBoolean = isPureBooleanDimension(dim);
        return (
          <button
            aria-selected={active}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--border-focus)]",
              isMobile ? "shrink-0 whitespace-nowrap" : "w-full",
              active
                ? "bg-accent font-medium text-foreground"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
            data-filter-dimension={dim.id}
            data-filter-pure-boolean={pureBoolean ? "true" : undefined}
            key={dim.id}
            onClick={() => onClickDim(dim)}
            onKeyDown={(e) => handleKeyDown(e, index)}
            onMouseEnter={isMobile ? undefined : () => onSelectDim(dim.id)}
            ref={(el) => {
              tabRefs.current.set(dim.id, el);
            }}
            role="tab"
            tabIndex={active ? 0 : -1}
            type="button"
          >
            {dim.icon ? <span className="shrink-0 opacity-80">{dim.icon}</span> : null}
            <span className="min-w-0 flex-1 truncate">{dim.label}</span>
            {count > 0 ? (
              <span
                className={cn(
                  "shrink-0 font-mono text-[11px] tabular-nums",
                  excluded ? "text-destructive-text" : "text-primary",
                )}
              >
                {count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function FilterMasterDetailContent({
  dimensions,
  rules,
  onChangeRules,
  isMobile = false,
  initialDimensionId,
}: {
  readonly dimensions: readonly FilterDimensionDefinition[];
  readonly rules: readonly ActiveFilterRule[];
  readonly onChangeRules: (next: readonly ActiveFilterRule[]) => void;
  readonly isMobile?: boolean | undefined;
  readonly initialDimensionId?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const baseId = useId();
  const listboxId = `${baseId}-search-listbox`;
  const optionIdPrefix = `${baseId}-search-opt`;
  const [selectedDimId, setSelectedDimId] = useState<string>(
    () => initialDimensionId ?? dimensions[0]?.id ?? "",
  );
  const [query, setQuery] = useState("");
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [hasArrowNavigated, setHasArrowNavigated] = useState(false);
  const [pendingExcludedByDim, setPendingExcludedByDim] = useState<
    Readonly<Record<string, boolean>>
  >({});

  const activeDim = useMemo(
    () => dimensions.find((d) => d.id === selectedDimId) ?? dimensions[0] ?? null,
    [dimensions, selectedDimId],
  );
  const isSearching = query.trim().length > 0;
  const searchMatches = useMemo(
    () => buildCrossDimensionMatches(dimensions, query),
    [dimensions, query],
  );
  const safeHighlightIndex =
    searchMatches.length === 0 ? -1 : Math.min(highlightIndex, searchMatches.length - 1);

  const resolvePreferredOperator = (dimension: FilterDimensionDefinition): "include" | "is_not" => {
    const rule = findFilterRule(rules, dimension.id);
    if (rule) {
      return rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot
        ? FILTER_RULE_OPERATORS.byKey.IsNot
        : "include";
    }
    return dimension.allowExclude !== false && pendingExcludedByDim[dimension.id]
      ? FILTER_RULE_OPERATORS.byKey.IsNot
      : "include";
  };

  const toggleDimensionValue = (dimension: FilterDimensionDefinition, value: string): void => {
    onChangeRules(
      toggleFilterRuleValue(rules, dimension, value, resolvePreferredOperator(dimension)),
    );
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (isImeReactKeyEvent(event)) return;
    if (event.key === "Escape" && query.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setHighlightIndex(0);
      setHasArrowNavigated(false);
      return;
    }
    if (!isSearching || searchMatches.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const base = safeHighlightIndex < 0 ? 0 : safeHighlightIndex;
      setHighlightIndex((base + delta + searchMatches.length) % searchMatches.length);
      setHasArrowNavigated(true);
      return;
    }
    const activeMatch = safeHighlightIndex >= 0 ? searchMatches[safeHighlightIndex] : undefined;
    if (!activeMatch) return;
    if (event.key === " " && hasArrowNavigated) {
      event.preventDefault();
      toggleDimensionValue(activeMatch.dimension, activeMatch.option.value);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      toggleDimensionValue(activeMatch.dimension, activeMatch.option.value);
      setQuery("");
      setHighlightIndex(0);
      setHasArrowNavigated(false);
    }
  };

  const activeRule = activeDim ? findFilterRule(rules, activeDim.id) : undefined;
  const selectedValues = useMemo(() => new Set(activeRule?.values ?? []), [activeRule]);
  let isActiveExcluded = false;
  if (activeDim) {
    isActiveExcluded = activeRule
      ? activeRule.operator === FILTER_RULE_OPERATORS.byKey.IsNot
      : Boolean(pendingExcludedByDim[activeDim.id]);
  }

  let bodyContent: React.ReactElement;
  if (isSearching) {
    bodyContent = (
      <FilterSearchResultsList
        highlightIndex={safeHighlightIndex}
        listboxId={listboxId}
        matches={searchMatches}
        onHighlight={(index) => {
          setHighlightIndex(index);
        }}
        onToggleMatch={(match) => toggleDimensionValue(match.dimension, match.option.value)}
        optionIdPrefix={optionIdPrefix}
        pendingExcludedByDim={pendingExcludedByDim}
        rules={rules}
      />
    );
  } else if (activeDim) {
    bodyContent = (
      <div
        className={cn(
          "flex min-h-0 gap-2",
          isMobile ? "flex-col" : "flex-row items-stretch",
        )}
        data-testid="unified-filter-master-detail"
      >
        <DimensionNavRail
          activeDimId={activeDim.id}
          dimensions={dimensions}
          isMobile={isMobile}
          onClickDim={(dim) => {
            setSelectedDimId(dim.id);
            const firstOption = dim.options[0];
            if (isPureBooleanDimension(dim) && firstOption) {
              toggleDimensionValue(dim, firstOption.value);
            }
          }}
          onSelectDim={setSelectedDimId}
          rules={rules}
        />
        <FilterDimensionValuesPane
          className="min-w-0 flex-1"
          dimension={activeDim}
          isExcluded={isActiveExcluded}
          onChangeExcluded={(excluded) => {
            setPendingExcludedByDim((prev) => ({ ...prev, [activeDim.id]: excluded }));
            if (activeRule) {
              onChangeRules(
                setFilterRuleOperator(
                  rules,
                  activeDim.id,
                  excluded ? FILTER_RULE_OPERATORS.byKey.IsNot : FILTER_RULE_OPERATORS.byKey.Is,
                  activeDim.multiple !== false,
                ),
              );
            }
          }}
          onToggleValue={(value) => toggleDimensionValue(activeDim, value)}
          selectedValues={selectedValues}
        />
      </div>
    );
  } else {
    bodyContent = (
      <p className="px-3 py-6 text-center text-xs text-muted-foreground">
        {t("common.pickerEmpty")}
      </p>
    );
  }

  return (
    <div
      className="flex flex-col gap-2"
      data-testid="unified-filter-panel"
    >
      <Input
        aria-activedescendant={
          isSearching && safeHighlightIndex >= 0
            ? `${optionIdPrefix}-${safeHighlightIndex}`
            : undefined
        }
        aria-controls={isSearching && searchMatches.length > 0 ? listboxId : undefined}
        aria-label={t("common.filterSearchAllPlaceholder")}
        autoFocus={!isMobile}
        data-testid="unified-filter-search-input"
        onChange={(e) => {
          setQuery(e.target.value);
          setHighlightIndex(0);
          setHasArrowNavigated(false);
        }}
        onKeyDown={handleSearchKeyDown}
        placeholder={t("common.filterSearchAllPlaceholder")}
        size="xs"
        startAddon={<SearchIcon />}
        value={query}
      />
      {bodyContent}
      {!isMobile ? (
        <p className="border-t border-border/50 px-1 pt-1.5 text-[11px] text-muted-foreground">
          {t("common.filterKeyboardHint")}
        </p>
      ) : null}
    </div>
  );
}

export function FilterSingleDimensionEditor({
  dimension,
  rules,
  onChangeRules,
  onClose,
}: {
  readonly dimension: FilterDimensionDefinition;
  readonly rules: readonly ActiveFilterRule[];
  readonly onChangeRules: (next: readonly ActiveFilterRule[]) => void;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [query, setQuery] = useState("");
  const [pendingExcluded, setPendingExcluded] = useState(false);
  const activeRule = findFilterRule(rules, dimension.id);
  const selectedValues = useMemo(() => new Set(activeRule?.values ?? []), [activeRule]);
  const isExcluded = activeRule
    ? activeRule.operator === FILTER_RULE_OPERATORS.byKey.IsNot
    : dimension.allowExclude !== false && pendingExcluded;
  const normalized = query.trim().toLowerCase();
  const filteredDimension = useMemo<FilterDimensionDefinition>(
    () =>
      normalized
        ? {
            ...dimension,
            options: dimension.options.filter(
              (o) =>
                o.label.toLowerCase().includes(normalized) ||
                o.value.toLowerCase().includes(normalized),
            ),
          }
        : dimension,
    [dimension, normalized],
  );

  return (
    <div
      className="flex flex-col gap-1.5"
      data-testid={`unified-filter-inline-editor-${dimension.id}`}
    >
      {dimension.options.length > 6 ? (
        <Input
          aria-label={t("common.pickerSearchPlaceholder")}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("common.pickerSearchPlaceholder")}
          size="xs"
          startAddon={<SearchIcon />}
          value={query}
        />
      ) : null}
      <FilterDimensionValuesPane
        dimension={filteredDimension}
        isExcluded={isExcluded}
        onChangeExcluded={(excluded) => {
          setPendingExcluded(excluded);
          if (activeRule) {
            onChangeRules(
              setFilterRuleOperator(
                rules,
                dimension.id,
                excluded ? FILTER_RULE_OPERATORS.byKey.IsNot : FILTER_RULE_OPERATORS.byKey.Is,
                dimension.multiple !== false,
              ),
            );
          }
        }}
        onToggleValue={(value) => {
          onChangeRules(
            toggleFilterRuleValue(
              rules,
              dimension,
              value,
              isExcluded ? FILTER_RULE_OPERATORS.byKey.IsNot : "include",
            ),
          );
          if (dimension.multiple === false) onClose();
        }}
        selectedValues={selectedValues}
      />
    </div>
  );
}
