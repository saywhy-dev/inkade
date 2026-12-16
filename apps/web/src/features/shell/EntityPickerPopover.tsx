import { useInkadeTranslation } from "@inkade/i18n";
import {
  cn,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SelectPopoverList,
} from "@inkade/ui";
import { SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useState } from "react";

export interface EntityPickerOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string | undefined;
  readonly keywords?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly shortcut?: string | undefined;
  readonly trailing?: React.ReactNode | undefined;
  readonly disabled?: boolean | undefined;
}

export interface EntityPickerPopoverBaseProps<T extends string = string> {
  readonly trigger: React.ReactElement;
  readonly options: readonly EntityPickerOption<T>[];
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly searchPlaceholder?: string | undefined;
  readonly emptyLabel?: string | undefined;
  readonly popupClassName?: string | undefined;
  readonly testId?: string | undefined;
  readonly onCreateOption?: ((query: string) => void) | undefined;
  readonly headerSlot?: React.ReactNode | undefined;
  /**
   * Renders `1…9` affordance keycaps so the picker advertises its digit quick-select.
   * Enabled automatically for short, non-multi lists (≤ 9 entries).
   */
  readonly showDigitHints?: boolean | undefined;
  readonly footerSlot?: React.ReactNode | undefined;
}

export interface EntityPickerSingleProps<T extends string = string>
  extends EntityPickerPopoverBaseProps<T> {
  readonly multiple?: false | undefined;
  readonly value: T | null;
  readonly onChange: (value: T) => void;
}

export interface EntityPickerMultiProps<T extends string = string>
  extends EntityPickerPopoverBaseProps<T> {
  readonly multiple: true;
  readonly values: readonly T[];
  readonly onChange: (values: readonly T[]) => void;
}

export type EntityPickerPopoverProps<T extends string = string> =
  | EntityPickerSingleProps<T>
  | EntityPickerMultiProps<T>;

function matchesPickerOption<T extends string>(
  option: EntityPickerOption<T>,
  normalizedQuery: string,
): boolean {
  if (!normalizedQuery) return true;
  return (
    option.label.toLowerCase().includes(normalizedQuery) ||
    Boolean(option.description?.toLowerCase().includes(normalizedQuery)) ||
    Boolean(option.keywords?.toLowerCase().includes(normalizedQuery)) ||
    option.value.toLowerCase().includes(normalizedQuery)
  );
}

const DIGIT_KEYS = new Set(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);

/** `Alt+1..9` quick-pick, or a bare `1..9` while the query is still empty. */
function resolveDigitQuickPickIndex(
  event: React.KeyboardEvent<HTMLInputElement>,
  query: string,
): number | null {
  if (!DIGIT_KEYS.has(event.key)) return null;
  const modifierOnly = !event.metaKey && !event.ctrlKey && !event.shiftKey;
  if (event.altKey && modifierOnly) return Number(event.key) - 1;
  if (!event.altKey && modifierOnly && query.length === 0) return Number(event.key) - 1;
  return null;
}

function useEntityPickerState<T extends string>(props: EntityPickerPopoverProps<T>) {
  const { options, open: controlledOpen, onOpenChange, onCreateOption } = props;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  const isMultiple = props.multiple === true;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!next) {
        setQuery("");
        setActiveIndex(0);
      }
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const selectedSet = useMemo(
    () => (props.multiple === true ? new Set<T>(props.values) : props.value === null ? new Set<T>() : new Set<T>([props.value])),
    [props],
  );
  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();
  const filteredOptions = useMemo(
    () => options.filter((opt) => matchesPickerOption(opt, normalizedQuery)),
    [normalizedQuery, options],
  );
  const canCreate = Boolean(
    onCreateOption &&
      trimmedQuery &&
      !options.some((opt) => opt.label.toLowerCase() === normalizedQuery || opt.value.toLowerCase() === normalizedQuery),
  );
  const safeActiveIndex = filteredOptions.length === 0 ? 0 : Math.min(activeIndex, filteredOptions.length - 1);

  const selectOption = useCallback(
    (option: EntityPickerOption<T>) => {
      if (option.disabled) return;
      if (props.multiple === true) {
        const next = new Set(props.values);
        if (next.has(option.value)) next.delete(option.value);
        else next.add(option.value);
        props.onChange([...next]);
        return;
      }
      props.onChange(option.value);
      setOpen(false);
    },
    [props, setOpen],
  );

  const handleCreate = useCallback(() => {
    if (!onCreateOption || !trimmedQuery) return;
    onCreateOption(trimmedQuery);
    setQuery("");
    setActiveIndex(0);
    if (!isMultiple) setOpen(false);
  }, [isMultiple, onCreateOption, setOpen, trimmedQuery]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    const digitIndex = resolveDigitQuickPickIndex(event, query);
    if (digitIndex !== null) {
      const digitTarget = filteredOptions[digitIndex];
      if (digitTarget) {
        event.preventDefault();
        selectOption(digitTarget);
      }
      return;
    }
    if (event.key === "ArrowDown" && filteredOptions.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filteredOptions.length);
    } else if (event.key === "ArrowUp" && filteredOptions.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
    } else if (event.key === "Escape") {
      // Progressive escape: first drop the filter, then dismiss the popover.
      if (query.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        setQuery("");
        setActiveIndex(0);
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = filteredOptions[safeActiveIndex];
      if (target) selectOption(target);
      else if (canCreate) handleCreate();
    }
  };

  return {
    open, setOpen, query, setQuery, setActiveIndex, isMultiple, selectedSet,
    trimmedQuery, filteredOptions, canCreate, safeActiveIndex, selectOption, handleCreate, handleKeyDown,
  };
}

export function EntityPickerPopover<T extends string = string>(
  props: EntityPickerPopoverProps<T>,
): React.ReactElement {
  const {
    trigger, align = "start", side = "bottom", searchPlaceholder, emptyLabel, popupClassName,
    testId, headerSlot, footerSlot, showDigitHints,
  } = props;
  const { t } = useInkadeTranslation();
  const s = useEntityPickerState(props);
  const digitHintsEnabled =
    showDigitHints ?? (s.isMultiple === false && s.filteredOptions.length > 1 && s.filteredOptions.length <= 9);

  return (
    <Popover onOpenChange={s.setOpen} open={s.open}>
      <PopoverTrigger render={trigger} />
      <PopoverPopup align={align} className={cn("w-60", popupClassName)} side={side} sideOffset={4} viewportClassName="p-1.5">
        <div className="flex flex-col gap-1" data-testid={testId}>
          {headerSlot}
          <Input
            aria-label={searchPlaceholder ?? t("common.pickerSearchPlaceholder")}
            autoFocus
            onChange={(e) => {
              s.setQuery(e.target.value);
              s.setActiveIndex(0);
            }}
            onKeyDown={s.handleKeyDown}
            placeholder={searchPlaceholder ?? t("common.pickerSearchPlaceholder")}
            size="xs"
            startAddon={<SearchIcon />}
            value={s.query}
          />
          <SelectPopoverList<T>
            activeIndex={s.safeActiveIndex}
            createOption={
              s.canCreate
                ? {
                    label: t("common.pickerCreateOption", { value: s.trimmedQuery }),
                    onSelect: s.handleCreate,
                    testId: "picker-create-option",
                  }
                : undefined
            }
            emptyLabel={emptyLabel ?? t("common.pickerEmpty")}
            listClassName="py-0.5"
            maxHeightClassName="max-h-60"
            multiple={s.isMultiple}
            onActiveIndexChange={s.setActiveIndex}
            onSelect={(opt) => {
              const matched = s.filteredOptions.find((item) => item.value === opt.value);
              if (matched) s.selectOption(matched);
            }}
            options={s.filteredOptions.map((option, idx) => ({
              value: option.value,
              label: option.label,
              description: option.description,
              leading: option.icon,
              trailing: option.trailing,
              shortcut: option.shortcut ?? (digitHintsEnabled && idx < 9 ? String(idx + 1) : undefined),
              disabled: option.disabled,
              dataAttributes: { "data-picker-option": option.value },
            }))}
            selectedValue={props.multiple ? undefined : props.value}
            selectedValues={s.isMultiple ? s.selectedSet : undefined}
          />
          {footerSlot}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
