import { formatPropertyScalar, type PropertyFieldDefinition } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  PropertyOptionPill,
  SelectPopoverList,
} from "@inkade/ui";
import type React from "react";

export function SchemaSelectCell({
  field,
  raw,
  readOnly,
  onSaveValue,
}: {
  readonly field: PropertyFieldDefinition;
  readonly raw: unknown;
  readonly readOnly: boolean;
  readonly onSaveValue: (next: unknown) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const strVal = typeof raw === "string" ? raw : "";
  const activeOpt = field.options.find((o) => o.value === strVal);
  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Menu>
        <MenuTrigger
          render={
            <button
              className="cursor-pointer rounded px-1 py-0.5 transition-colors hover:bg-muted disabled:cursor-default"
              disabled={readOnly}
              type="button"
            />
          }
        >
          {activeOpt ? (
            <PropertyOptionPill color={activeOpt.color} label={activeOpt.label} />
          ) : strVal ? (
            <PropertyOptionPill label={strVal} />
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuRadioGroup
            onValueChange={(nextVal) => onSaveValue(nextVal || undefined)}
            value={strVal}
          >
            <MenuRadioItem closeOnClick value="">
              <span className="text-muted-foreground">{t("schema.selectOptionPlaceholder")}</span>
            </MenuRadioItem>
            {field.options.map((opt) => (
              <MenuRadioItem closeOnClick key={opt.value} value={opt.value}>
                <PropertyOptionPill color={opt.color} label={opt.label} />
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </div>
  );
}

export function SchemaMultiSelectCell({
  field,
  raw,
  readOnly,
  onSaveValue,
}: {
  readonly field: PropertyFieldDefinition;
  readonly raw: unknown;
  readonly readOnly: boolean;
  readonly onSaveValue: (next: unknown) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const vals = Array.isArray(raw) ? raw.map(formatPropertyScalar).filter(Boolean) : [];
  const selectedSet = new Set(vals);

  const toggleOption = (optionValue: string): void => {
    const next = selectedSet.has(optionValue)
      ? vals.filter((v) => v !== optionValue)
      : [...vals, optionValue];
    onSaveValue(next.length > 0 ? next : undefined);
  };

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Popover>
        <PopoverTrigger
          render={
            <button
              aria-label={field.label}
              className="flex min-w-10 cursor-pointer flex-wrap items-center gap-1 rounded px-1 py-0.5 text-left transition-colors hover:bg-muted disabled:cursor-default"
              disabled={readOnly}
              type="button"
            />
          }
        >
          {vals.length === 0 ? (
            <span className="text-xs text-muted-foreground">—</span>
          ) : (
            vals.slice(0, 3).map((v) => {
              const opt = field.options.find((o) => o.value === v);
              return <PropertyOptionPill color={opt?.color} key={v} label={opt?.label ?? v} />;
            })
          )}
        </PopoverTrigger>
        <PopoverPopup align="start" className="flex w-52 flex-col gap-1.5" density="compact">
          <div className="flex items-center justify-between gap-2 px-1 pb-1 text-[11px] font-medium text-muted-foreground">
            <span className="truncate">{field.label}</span>
            {vals.length > 0 && (
              <button
                className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                onClick={() => onSaveValue(undefined)}
                type="button"
              >
                {t("common.clear")}
              </button>
            )}
          </div>
          <SelectPopoverList
            emptyLabel={t("schema.selectOptionPlaceholder")}
            maxHeightClassName="max-h-56"
            multiple
            onSelect={(opt) => toggleOption(opt.value)}
            options={field.options.map((opt) => ({
              value: opt.value,
              label: <PropertyOptionPill color={opt.color} label={opt.label} />,
            }))}
            selectedValues={selectedSet}
          />
        </PopoverPopup>
      </Popover>
    </div>
  );
}
