import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Drawer,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  INKADE_MEDIA_QUERIES,
  Popover,
  PopoverPopup,
  type PopoverPopupProps,
  PopoverTrigger,
} from "@inkade/ui";
import { FilterIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState, useSyncExternalStore } from "react";
import {
  type UnifiedFilterChipsBarProps,
  UnifiedFilterChipsBarView,
} from "./UnifiedFilterChipsBar.tsx";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  type FilterDimensionOption,
  type FilterRuleOperator,
  toggleFilterRuleOperator,
  toggleFilterRuleValue,
} from "./unified-filter-logic.ts";
import {
  FilterMasterDetailContent,
  FilterSingleDimensionEditor,
} from "./unified-filter-panel.tsx";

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
  readonly align?: PopoverPopupProps["align"] | undefined;
  readonly size?: "xs" | "sm" | undefined;
}

function subscribeNarrowViewport(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => undefined;
  }
  const mql = window.matchMedia(INKADE_MEDIA_QUERIES.maxSm);
  mql.addEventListener("change", onStoreChange);
  return () => mql.removeEventListener("change", onStoreChange);
}

function getNarrowViewportSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(INKADE_MEDIA_QUERIES.maxSm).matches;
}

function useNarrowViewport(): boolean {
  return useSyncExternalStore(subscribeNarrowViewport, getNarrowViewportSnapshot, () => false);
}

export function UnifiedFilterTrigger({
  dimensions,
  rules,
  onChangeRules,
  open: controlledOpen,
  onOpenChange,
  compact = false,
  testId = "unified-filter-trigger",
  align = "end",
  size = "sm",
}: UnifiedFilterTriggerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isMobile = useNarrowViewport();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const handleOpenChange = (next: boolean): void => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const activeCount = rules.length;

  const triggerButton = (
    <Button
      aria-label={t("common.filterAddAria")}
      className="gap-1.5"
      data-filter-align={align}
      data-filter-size={size}
      data-testid={testId}
      data-touch-expand="true"
      onClick={isMobile ? () => handleOpenChange(true) : undefined}
      size={size}
      title={t("common.filterAddAria")}
      variant={activeCount > 0 ? "secondary" : "ghost"}
    >
      <FilterIcon />
      <span className={compact ? "hidden sm:inline" : undefined}>
        {t("common.filterTriggerLabel")}
      </span>
      {activeCount > 0 ? (
        <span className="font-mono text-[11px] tabular-nums">{activeCount}</span>
      ) : null}
    </Button>
  );

  if (isMobile) {
    return (
      <>
        {triggerButton}
        <Drawer onOpenChange={handleOpenChange} open={open} side="bottom">
          <DrawerPopup
            data-testid="unified-filter-mobile-sheet"
            showBar
            showCloseButton
          >
            <DrawerHeader bordered>
              <DrawerTitle>{t("common.filterSheetTitle")}</DrawerTitle>
            </DrawerHeader>
            <DrawerPanel className="px-3 pb-4 pt-2" padding="none">
              {open ? (
                <FilterMasterDetailContent
                  dimensions={dimensions}
                  isMobile
                  onChangeRules={onChangeRules}
                  rules={rules}
                />
              ) : null}
            </DrawerPanel>
          </DrawerPopup>
        </Drawer>
      </>
    );
  }

  return (
    <Popover onOpenChange={handleOpenChange} open={open}>
      <PopoverTrigger render={triggerButton} />
      <PopoverPopup
        align={align}
        className="w-[min(420px,calc(100vw-24px))] p-2"
        data-popover-align={align}
        density="flush"
        sideOffset={4}
      >
        {open ? (
          <FilterMasterDetailContent
            dimensions={dimensions}
            onChangeRules={onChangeRules}
            rules={rules}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

export function UnifiedFilterChipsBar(
  props: UnifiedFilterChipsBarProps,
): React.ReactElement | null {
  const isMobile = useNarrowViewport();
  return (
    <UnifiedFilterChipsBarView
      {...props}
      isMobile={isMobile}
      renderAddPopoverContent={() => (
        <FilterMasterDetailContent
          dimensions={props.dimensions}
          isMobile={isMobile}
          onChangeRules={props.onChangeRules}
          rules={props.rules}
        />
      )}
      renderDimensionPopoverContent={(dimension, onClose) => (
        <FilterSingleDimensionEditor
          dimension={dimension}
          onChangeRules={props.onChangeRules}
          onClose={onClose}
          rules={props.rules}
        />
      )}
    />
  );
}
