import { asSpaceId, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { OptionalSelect } from "@inkade/ui/composites";
import {
  Field,
  FieldLabel,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceIcon,
} from "@inkade/ui/primitives";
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
  const selectedSpace = value ? spaces.find((s) => s.id === value) : undefined;
  const emptyFallback =
    includeUnspecified || showUnspecifiedLabelWhenEmpty ? t("common.unspecified") : "";
  const spaceOptions = useMemo(
    () =>
      spaces.map((space) => ({
        value: space.id,
        label: (
          <span className="flex min-w-0 items-center gap-1.5">
            <SpaceIcon color={space.color} icon={space.icon} size="xs" tone="mono" />
            <span className="truncate">{space.name}</span>
          </span>
        ),
      })),
    [spaces],
  );

  return (
    <Field className="w-full min-w-0">
      <FieldLabel className={labelClassName} htmlFor={id}>
        {label}
      </FieldLabel>
      {includeUnspecified ? (
        <OptionalSelect<SpaceId>
          className="w-full min-w-0"
          emptyLabel={t("common.unspecified")}
          id={id}
          onValueChange={(next) => onChange(next ?? "")}
          options={spaceOptions}
          size="sm"
          value={value ? asSpaceId(value) : null}
        />
      ) : (
        <Select<string>
          onValueChange={(next) => {
            if (next === null) return;
            onChange(next ? asSpaceId(next) : "");
          }}
          value={value}
        >
          <SelectTrigger className="w-full min-w-0" id={id} size="sm">
            <SelectValue className="min-w-0 truncate">
              {selectedSpace ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <SpaceIcon
                    color={selectedSpace.color}
                    icon={selectedSpace.icon}
                    size="xs"
                    tone="mono"
                  />
                  <span className="truncate">{selectedSpace.name}</span>
                </span>
              ) : (
                emptyFallback
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {spaceOptions.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
    </Field>
  );
}
