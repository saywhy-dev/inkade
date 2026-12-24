import { asSpaceId, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { EntityPickerPopover, type EntityPickerOption } from "@inkade/ui/composites";
import { Button, Field, FieldLabel, SpaceIcon } from "@inkade/ui/primitives";
import { ChevronDownIcon } from "@inkade/ui/icons";
import { useMemo } from "react";

export interface SpaceSelectFieldProps {
  readonly id: string;
  readonly label: string;
  readonly labelClassName?: string | undefined;
  readonly spaces: readonly Space[];
  readonly value: SpaceId | "";
  readonly onChange: (spaceId: SpaceId | "") => void;
  readonly includeUnspecified?: boolean | undefined;
  readonly showUnspecifiedLabelWhenEmpty?: boolean | undefined;
}

interface FlatSpaceEntry {
  readonly space: Space;
  readonly depth: number;
  readonly pathLabel: string;
}

function flattenSpaces(spaces: readonly Space[]): readonly FlatSpaceEntry[] {
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const children = new Map<string | null, Space[]>();
  for (const space of spaces) {
    const parentKey =
      space.parentId && byId.has(space.parentId) && space.parentId !== space.id
        ? space.parentId
        : null;
    const list = children.get(parentKey);
    if (list) list.push(space);
    else children.set(parentKey, [space]);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  const result: FlatSpaceEntry[] = [];
  const visited = new Set<string>();
  const visit = (parentId: string | null, depth: number, ancestors: readonly string[]): void => {
    for (const space of children.get(parentId) ?? []) {
      if (visited.has(space.id)) continue;
      visited.add(space.id);
      const path = [...ancestors, space.name];
      result.push({ space, depth, pathLabel: path.join(" / ") });
      visit(space.id, depth + 1, path);
    }
  };
  visit(null, 0, []);
  // Cycle protection: append any orphaned/cyclic spaces as roots instead of dropping them.
  for (const space of spaces) {
    if (visited.has(space.id)) continue;
    visited.add(space.id);
    result.push({ space, depth: 0, pathLabel: space.name });
    visit(space.id, 1, [space.name]);
  }
  return result;
}

export function SpaceSelectField({
  id,
  label,
  labelClassName = "text-[11.5px] text-muted-foreground",
  spaces,
  value,
  onChange,
  includeUnspecified = false,
  showUnspecifiedLabelWhenEmpty = false,
}: SpaceSelectFieldProps) {
  const { t } = useInkadeTranslation();
  const selectedSpace = value ? spaces.find((space) => space.id === value) : undefined;
  const emptyFallback =
    includeUnspecified || showUnspecifiedLabelWhenEmpty ? t("common.unspecified") : "";
  const flatSpaces = useMemo(() => flattenSpaces(spaces), [spaces]);
  const spaceOptions = useMemo<readonly EntityPickerOption<string>[]>(() => {
    const items: EntityPickerOption<string>[] = flatSpaces.map((item) => ({
      value: item.space.id,
      label: item.space.name,
      keywords: item.depth > 0 ? item.pathLabel : undefined,
      icon: (
        <span
          className="inline-flex items-center"
          style={item.depth > 0 ? { paddingInlineStart: `${item.depth * 12}px` } : undefined}
        >
          <SpaceIcon color={item.space.color} icon={item.space.icon} size="xs" tone="mono" />
        </span>
      ),
    }));
    if (includeUnspecified) {
      items.unshift({
        value: "",
        label: t("common.unspecified"),
        skipValueMatch: true,
      });
    }
    return items;
  }, [flatSpaces, includeUnspecified, t]);

  const trigger = (
    <Button
      className="w-full min-w-0 justify-between font-normal"
      id={id}
      size="sm"
      type="button"
      variant="outline"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {selectedSpace ? (
          <SpaceIcon
            color={selectedSpace.color}
            icon={selectedSpace.icon}
            size="xs"
            tone="mono"
          />
        ) : null}
        <span className="truncate">{selectedSpace ? selectedSpace.name : emptyFallback}</span>
      </span>
      <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
    </Button>
  );

  return (
    <Field className="w-full min-w-0">
      <FieldLabel className={labelClassName} htmlFor={id}>
        {label}
      </FieldLabel>
      <EntityPickerPopover<string>
        align="start"
        emptyLabel={t("common.pickerEmpty")}
        listAriaLabel={label}
        onChange={(next) => onChange(next ? asSpaceId(next) : "")}
        options={spaceOptions}
        searchMode="auto"
        searchPlaceholder={t("common.pickerSearchPlaceholder")}
        searchThreshold={5}
        searchableCount={flatSpaces.length}
        side="bottom"
        trigger={trigger}
        value={value}
      />
    </Field>
  );
}
