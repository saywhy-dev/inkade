import { useInkadeTranslation } from "@inkade/i18n";
import {
  Field,
  FieldLabel,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui/primitives";
import { findCatalogOption, isOptionMember, type CatalogOption } from "../../shared/clipper-catalog.ts";

export interface TypedSelectFieldProps<T extends string> {
  readonly id: string;
  readonly label: string;
  readonly labelClassName?: string | undefined;
  readonly value: T;
  readonly options: readonly CatalogOption<T>[];
  readonly onChange: (value: T) => void;
  readonly triggerClassName?: string | undefined;
}

export function TypedSelectField<T extends string>({
  id,
  label,
  labelClassName = "text-xs font-medium text-foreground",
  value,
  options,
  onChange,
  triggerClassName = "w-full min-w-0",
}: TypedSelectFieldProps<T>) {
  const { t } = useInkadeTranslation();
  const selected = findCatalogOption(options, value);

  const selectedLabel = t(selected.labelKey);

  return (
    <Field className="w-full min-w-0">
      <FieldLabel className={labelClassName} htmlFor={id}>
        {label}
      </FieldLabel>
      <Select<string>
        onValueChange={(next) => {
          if (isOptionMember(options, next)) onChange(next);
        }}
        value={value}
      >
        <SelectTrigger className={triggerClassName} id={id} size="sm" title={selectedLabel}>
          <SelectValue title={selectedLabel}>{selectedLabel}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {options.map((opt) => (
            <SelectItem key={opt.id} value={opt.id}>
              {t(opt.labelKey)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </Field>
  );
}
