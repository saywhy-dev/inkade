import { useInkadeTranslation } from "@inkade/i18n";
import { Button, FormControl, FormField, FormItem, FormMessage, Input } from "@inkade/ui";
import { KeyMinimalisticIcon } from "@solar-icons/react/linear/key-minimalistic";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import type { FieldValues, Path, PathValue, UseFormReturn } from "react-hook-form";

export interface MaskedSecretFieldProps<TValues extends FieldValues> {
  readonly form: UseFormReturn<TValues>;
  readonly draftFieldName: Path<TValues>;
  readonly clearFieldName: Path<TValues>;
  readonly hasStoredKey: boolean;
  readonly maskedKey: string | null | undefined;
  readonly isClearingKey: boolean;
  readonly disabled: boolean;
  readonly ariaLabel: string;
  readonly fieldLabel?: string | undefined;
  readonly clearActionLabel: string;
  readonly clearPendingNotice: string;
  readonly itemClassName?: string | undefined;
}

export function MaskedSecretField<TValues extends FieldValues>({
  form,
  draftFieldName,
  clearFieldName,
  hasStoredKey,
  maskedKey,
  isClearingKey,
  disabled,
  ariaLabel,
  fieldLabel,
  clearActionLabel,
  clearPendingNotice,
  itemClassName = "gap-1",
}: MaskedSecretFieldProps<TValues>): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <FormField
      control={form.control}
      name={draftFieldName}
      render={({ field }) => (
        <FormItem className={itemClassName}>
          {fieldLabel ? (
            <span className="text-[11px] font-medium text-muted-foreground">{fieldLabel}</span>
          ) : null}
          <div className="flex items-center gap-1.5">
            <FormControl>
              <Input
                aria-label={ariaLabel}
                autoComplete="new-password"
                className="flex-1"
                disabled={disabled}
                onBlur={field.onBlur}
                onChange={(e) => {
                  form.setValue(clearFieldName, false as PathValue<TValues, Path<TValues>>, {
                    shouldDirty: true,
                  });
                  field.onChange(e);
                }}
                placeholder={
                  hasStoredKey && maskedKey && !isClearingKey
                    ? t("settings.aiApiKeyMaskedPlaceholder", { masked: maskedKey })
                    : t("settings.aiApiKeyEmptyPlaceholder")
                }
                size="sm"
                startAddon={<KeyMinimalisticIcon className="size-3.5 text-muted-foreground" />}
                type="password"
                value={typeof field.value === "string" ? field.value : ""}
              />
            </FormControl>
            {hasStoredKey && !isClearingKey ? (
              <Button
                aria-label={clearActionLabel}
                disabled={disabled}
                onClick={() => {
                  form.setValue(draftFieldName, "" as PathValue<TValues, Path<TValues>>, {
                    shouldDirty: true,
                  });
                  form.setValue(clearFieldName, true as PathValue<TValues, Path<TValues>>, {
                    shouldDirty: true,
                  });
                }}
                size="sm"
                title={clearActionLabel}
                type="button"
                variant="outline"
              >
                <TrashBinMinimalisticIcon className="size-3.5" />
                <span>{clearActionLabel}</span>
              </Button>
            ) : null}
          </div>
          {isClearingKey ? <p className="text-[11px] text-warning-text">{clearPendingNotice}</p> : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
