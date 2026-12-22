import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn } from "@inkade/ui";
import { CloseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { EntityPickerPopover, type EntityPickerOption } from "../EntityPickerPopover.tsx";
import { PickerSelectTrigger } from "./picker-shared.tsx";

const DEFAULT_ENUM_SEARCH_THRESHOLD = 7;

export interface EnumOptionItem<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string | undefined;
  readonly keywords?: string | undefined;
  readonly leading?: React.ReactNode | undefined;
  readonly trailing?: React.ReactNode | undefined;
  readonly shortcut?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly dataAttributes?: Readonly<Record<string, string>> | undefined;
}

export interface EnumOptionPickerProps<T extends string = string> {
  readonly options: readonly EnumOptionItem<T>[];
  readonly value: T | null;
  readonly onChange: (value: T) => void;
  readonly trigger?: React.ReactElement | undefined;
  readonly anchor?: React.ReactElement | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly listAriaLabel?: string | undefined;
  readonly title?: React.ReactNode | undefined;
  readonly testId?: string | undefined;
  readonly listTestId?: string | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly variant?: "outline" | "secondary" | "ghost" | undefined;
  readonly className?: string | undefined;
  readonly popupClassName?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly sideOffset?: number | undefined;
  readonly collisionPadding?: number | undefined;
  readonly searchMode?: "always" | "auto" | "never" | undefined;
  readonly searchThreshold?: number | undefined;
  readonly searchPlaceholder?: string | undefined;
  readonly emptyLabel?: string | undefined;
  readonly scrollable?: boolean | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onEscape?: (() => void) | undefined;
  readonly onPopupClick?: ((event: React.MouseEvent<HTMLElement>) => void) | undefined;
  readonly onClear?: (() => void) | undefined;
  readonly clearLabel?: string | undefined;
  readonly clearTestId?: string | undefined;
}

/**
 * Lightweight fixed-enum picker primitive built on `EntityPickerPopover`:
 * defaults to `searchMode="auto"` with `searchThreshold={7}` so short enums omit the search box,
 * preserves custom `shortcut` bindings, supports `j`/`k` navigation and IME guards, and keeps
 * trigger heights strictly on `PickerSelectTrigger` `size` tokens.
 */
export function EnumOptionPicker<T extends string = string>({
  options,
  value,
  onChange,
  trigger,
  anchor,
  placeholder,
  ariaLabel,
  listAriaLabel,
  title,
  testId,
  listTestId,
  size = "xs",
  variant = "outline",
  className,
  popupClassName,
  disabled = false,
  align = "start",
  side = "bottom",
  sideOffset = 4,
  collisionPadding,
  searchMode = "auto",
  searchThreshold = DEFAULT_ENUM_SEARCH_THRESHOLD,
  searchPlaceholder,
  emptyLabel,
  scrollable = true,
  open,
  onOpenChange,
  onEscape,
  onPopupClick,
  onClear,
  clearLabel,
  clearTestId,
}: EnumOptionPickerProps<T>): React.ReactElement {
  const { t } = useInkadeTranslation();

  const mappedOptions = useMemo<readonly EntityPickerOption<T>[]>(
    () =>
      options.map((option) => ({
        value: option.value,
        label: option.label,
        description: option.description,
        keywords: option.keywords,
        icon: option.leading,
        trailing: option.trailing,
        shortcut: option.shortcut,
        disabled: option.disabled,
        dataAttributes: option.dataAttributes,
      })),
    [options],
  );

  const selectedOption = useMemo(
    () => (value !== null ? (options.find((opt) => opt.value === value) ?? null) : null),
    [options, value],
  );

  const fallbackLabel = placeholder ?? t("common.none");
  const resolvedTrigger =
    anchor === undefined
      ? (trigger ?? (
          <PickerSelectTrigger
            ariaLabel={ariaLabel ?? fallbackLabel}
            className={className}
            disabled={disabled}
            isPlaceholder={!selectedOption}
            label={selectedOption ? selectedOption.label : fallbackLabel}
            leading={selectedOption?.leading}
            size={size}
            testId={testId}
            variant={variant}
          />
        ))
      : undefined;

  const canClear = Boolean(onClear && value !== null);
  const footerSlot = canClear
    ? ({ close }: { readonly close: () => void }) => (
        <div className="mt-1 border-t border-border/50 pt-1">
          <Button
            className={cn(
              "w-full justify-start px-2 text-[11px] text-muted-foreground hover:text-foreground",
            )}
            data-testid={clearTestId}
            onClick={() => {
              onClear?.();
              close();
            }}
            size="xs"
            type="button"
            variant="ghost"
          >
            <CloseIcon />
            <span>{clearLabel ?? t("common.clear")}</span>
          </Button>
        </div>
      )
    : undefined;

  return (
    <EntityPickerPopover<T>
      align={align}
      anchor={anchor}
      collisionPadding={collisionPadding}
      disabled={disabled}
      emptyLabel={emptyLabel ?? t("common.pickerEmpty")}
      footerSlot={footerSlot}
      listAriaLabel={listAriaLabel ?? ariaLabel}
      listTestId={listTestId}
      onChange={onChange}
      onEscape={onEscape}
      onOpenChange={onOpenChange}
      onPopupClick={onPopupClick}
      open={open}
      options={mappedOptions}
      popupClassName={cn("w-52 p-1.5", popupClassName)}
      scrollable={scrollable}
      searchableCount={options.length}
      searchMode={searchMode}
      searchPlaceholder={searchPlaceholder}
      searchThreshold={searchThreshold}
      side={side}
      sideOffset={sideOffset}
      testId={testId ? `${testId}-popover` : undefined}
      title={title}
      trigger={resolvedTrigger}
      value={value}
    />
  );
}
