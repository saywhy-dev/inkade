import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SpaceIcon } from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import { EntityPickerPopover, type EntityPickerOption } from "../EntityPickerPopover.tsx";
import { flattenSpaceHierarchy } from "../space-hierarchy.ts";
import {
  PICKER_NONE_VALUE,
  PickerSelectTrigger,
  type DomainPickerBaseProps,
} from "./picker-shared.tsx";

export interface SpacePickerBaseProps extends DomainPickerBaseProps {
  readonly spaces: readonly Space[];
  readonly value: SpaceId | null;
  readonly includeArchived?: boolean | undefined;
  readonly excludeSpaceIds?: readonly SpaceId[] | undefined;
  readonly clearLabel?: string | undefined;
}

export type SpacePickerProps =
  | (SpacePickerBaseProps & {
      readonly allowClear: true;
      readonly onChange: (value: SpaceId | null) => void;
    })
  | (SpacePickerBaseProps & {
      readonly allowClear?: false | undefined;
      readonly onChange: (value: SpaceId) => void;
    });

/**
 * Domain Space picker built on `EntityPickerPopover`: renders `SpaceIcon` with nested sub-space
 * indentation, filters archived spaces by default, and switches between type-to-filter (`<= 5`)
 * and explicit search input (`> 5`).
 */
export function SpacePicker(props: SpacePickerProps): React.ReactElement {
  const {
    spaces,
    value,
    includeArchived = false,
    excludeSpaceIds,
    allowClear = false,
    clearLabel,
    trigger,
    placeholder,
    ariaLabel,
    testId,
    size = "xs",
    variant = "outline",
    className,
    popupClassName,
    disabled = false,
    align = "start",
    side = "bottom",
    searchMode = "auto",
    open,
    onOpenChange,
  } = props;
  const { t } = useInkadeTranslation();

  const excludedSet = useMemo(() => new Set(excludeSpaceIds ?? []), [excludeSpaceIds]);
  const flatSpaces = useMemo(() => {
    const eligible = excludedSet.size > 0 ? spaces.filter((s) => !excludedSet.has(s.id)) : spaces;
    return flattenSpaceHierarchy(eligible, { includeArchived });
  }, [excludedSet, includeArchived, spaces]);

  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const selectedSpace = value ? (spaceById.get(value) ?? null) : null;
  const resolvedClearLabel = clearLabel ?? t("common.none");

  const options = useMemo<readonly EntityPickerOption<string>[]>(() => {
    const items: EntityPickerOption<string>[] = flatSpaces.map((item) => ({
      value: item.space.id,
      label: item.space.name,
      keywords: item.depth > 0 ? item.pathLabel : undefined,
      icon: (
        <span
          className="inline-flex items-center"
          style={item.depth > 0 ? { paddingInlineStart: `${item.depth * 12}px` } : undefined}
        >
          <SpaceIcon color={item.space.color} icon={item.space.icon} size="xs" />
        </span>
      ),
    }));
    if (allowClear) {
      items.unshift({
        value: PICKER_NONE_VALUE,
        label: resolvedClearLabel,
        skipValueMatch: true,
      });
    }
    return items;
  }, [allowClear, flatSpaces, resolvedClearLabel]);

  const fallbackLabel = placeholder ?? (allowClear ? resolvedClearLabel : t("projects.spaceLabel"));
  const resolvedTrigger = trigger ?? (
    <PickerSelectTrigger
      ariaLabel={ariaLabel ?? t("projects.spaceLabel")}
      className={className}
      disabled={disabled}
      isPlaceholder={!selectedSpace}
      label={selectedSpace ? selectedSpace.name : fallbackLabel}
      leading={
        selectedSpace ? (
          <SpaceIcon color={selectedSpace.color} icon={selectedSpace.icon} size="xs" />
        ) : null
      }
      size={size}
      testId={testId}
      variant={variant}
    />
  );

  const resolvedValue = allowClear ? (value ?? PICKER_NONE_VALUE) : value;

  return (
    <EntityPickerPopover<string>
      align={align}
      disabled={disabled}
      emptyLabel={t("common.pickerEmpty")}
      onChange={(next) => {
        if (props.allowClear) {
          props.onChange(next === PICKER_NONE_VALUE ? null : (next as SpaceId));
        } else if (next !== PICKER_NONE_VALUE) {
          props.onChange(next as SpaceId);
        }
      }}
      onOpenChange={onOpenChange}
      open={open}
      options={options}
      popupClassName={popupClassName}
      searchableCount={flatSpaces.length}
      searchMode={searchMode}
      searchThreshold={5}
      searchPlaceholder={t("common.pickerSearchPlaceholder")}
      side={side}
      testId={testId ? `${testId}-popover` : undefined}
      trigger={resolvedTrigger}
      value={resolvedValue}
    />
  );
}
