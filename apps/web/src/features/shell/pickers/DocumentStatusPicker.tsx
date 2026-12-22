import { DOCUMENT_STATUSES, type DocumentStatus } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge } from "@inkade/ui";
import { FileTextIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { EnumOptionPicker, type EnumOptionItem } from "./EnumOptionPicker.tsx";

const DOCUMENT_STATUS_META = {
  draft: { labelKey: "document.statusDraft", variant: "outline" },
  active: { labelKey: "document.statusActive", variant: "info" },
  evergreen: { labelKey: "document.statusEvergreen", variant: "success" },
  archived: { labelKey: "document.statusArchived", variant: "secondary" },
} as const satisfies Record<
  DocumentStatus,
  {
    readonly labelKey:
      | "document.statusDraft"
      | "document.statusActive"
      | "document.statusEvergreen"
      | "document.statusArchived";
    readonly variant: "outline" | "info" | "success" | "secondary";
  }
>;

export interface DocumentStatusPickerProps {
  readonly value: DocumentStatus | null;
  readonly onChange: (status: DocumentStatus | null) => void;
  readonly trigger?: React.ReactElement | undefined;
  readonly ariaLabel?: string | undefined;
  readonly testId?: string | undefined;
  readonly clearTestId?: string | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly variant?: "outline" | "secondary" | "ghost" | undefined;
  readonly className?: string | undefined;
  readonly popupClassName?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly sideOffset?: number | undefined;
  readonly collisionPadding?: number | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

/**
 * Canonical fixed-enum DocumentStatus picker backed by `EnumOptionPicker` and `DOCUMENT_STATUSES`.
 * Defaults to no search box (`searchMode="never"`) and uses a straight separator clear action.
 */
export function DocumentStatusPicker({
  value,
  onChange,
  trigger,
  ariaLabel,
  testId,
  clearTestId,
  size = "xs",
  variant = "outline",
  className,
  popupClassName,
  disabled = false,
  align = "start",
  side = "bottom",
  sideOffset = 4,
  collisionPadding = 12,
  open,
  onOpenChange,
}: DocumentStatusPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const options = useMemo<readonly EnumOptionItem<DocumentStatus>[]>(
    () =>
      DOCUMENT_STATUSES.values.map((status) => ({
        value: status,
        label: t(DOCUMENT_STATUS_META[status].labelKey),
        leading: <FileTextIcon className="size-3 text-muted-foreground" />,
        dataAttributes: { "data-status-option": status },
      })),
    [t],
  );

  const selectedLabel = value ? t(DOCUMENT_STATUS_META[value].labelKey) : null;

  return (
    <EnumOptionPicker<DocumentStatus>
      align={align}
      ariaLabel={ariaLabel ?? selectedLabel ?? t("document.addStatusBtn")}
      className={className}
      clearLabel={t("document.clearStatus")}
      clearTestId={clearTestId}
      collisionPadding={collisionPadding}
      disabled={disabled}
      onChange={(next) => onChange(next)}
      onClear={value !== null ? () => onChange(null) : undefined}
      onOpenChange={onOpenChange}
      open={open}
      options={options}
      placeholder={t("document.addStatusBtn")}
      popupClassName={popupClassName ?? "w-44"}
      scrollable={false}
      searchMode="never"
      searchThreshold={7}
      side={side}
      sideOffset={sideOffset}
      size={size}
      testId={testId}
      trigger={trigger}
      value={value}
      variant={variant}
    />
  );
}

export function DocumentStatusBadge({
  status,
}: {
  readonly status: DocumentStatus;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const meta = DOCUMENT_STATUS_META[status];
  return (
    <Badge size="sm" variant={meta.variant}>
      {t(meta.labelKey)}
    </Badge>
  );
}
