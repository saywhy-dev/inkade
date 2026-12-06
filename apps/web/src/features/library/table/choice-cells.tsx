import { formatPropertyScalar, type PropertyFieldDefinition } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Checkbox,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  PropertyOptionPill,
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
          <MenuItem onClick={() => onSaveValue(undefined)}>
            <span className="text-muted-foreground">{t("schema.selectOptionPlaceholder")}</span>
          </MenuItem>
          {field.options.map((opt) => (
            <MenuItem key={opt.value} onClick={() => onSaveValue(opt.value)}>
              <PropertyOptionPill color={opt.color} label={opt.label} />
            </MenuItem>
          ))}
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
        <PopoverPopup align="start" className="w-52" viewportClassName="gap-1.5 p-2">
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
          {field.options.length === 0 ? (
            <span className="px-1 py-1 text-xs text-muted-foreground">
              {t("schema.selectOptionPlaceholder")}
            </span>
          ) : (
            <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
              {field.options.map((opt) => {
                const checked = selectedSet.has(opt.value);
                return (
                  <label
                    className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-muted/70"
                    key={opt.value}
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() => toggleOption(opt.value)}
                    />
                    <PropertyOptionPill color={opt.color} label={opt.label} />
                  </label>
                );
              })}
            </div>
          )}
        </PopoverPopup>
      </Popover>
    </div>
  );
}
