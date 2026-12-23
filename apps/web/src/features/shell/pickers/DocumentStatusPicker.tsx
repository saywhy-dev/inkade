import { DOCUMENT_STATUSES, type DocumentStatus } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn } from "@inkade/ui";
import {
  ArchiveIcon,
  CircleDashedIcon,
  PencilIcon,
  SparklesIcon,
  type InkadeIconComponent,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { EnumOptionPicker, type EnumOptionItem } from "./EnumOptionPicker.tsx";

const DOCUMENT_STATUS_META = {
  draft: {
    labelKey: "document.statusDraft",
    variant: "outline",
    iconName: "pencil",
    Icon: PencilIcon,
    iconClass: "text-muted-foreground",
  },
  active: {
    labelKey: "document.statusActive",
    variant: "info",
    iconName: "circle-dashed",
    Icon: CircleDashedIcon,
    iconClass: "text-info-text",
  },
  evergreen: {
    labelKey: "document.statusEvergreen",
    variant: "success",
    iconName: "sparkles",
    Icon: SparklesIcon,
    iconClass: "text-success-text",
  },
  archived: {
    labelKey: "document.statusArchived",
    variant: "secondary",
    iconName: "archive",
    Icon: ArchiveIcon,
    iconClass: "text-muted-foreground",
  },
} as const satisfies Record<
  DocumentStatus,
  {
    readonly labelKey:
      | "document.statusDraft"
      | "document.statusActive"
      | "document.statusEvergreen"
      | "document.statusArchived";
    readonly variant: "outline" | "info" | "success" | "secondary";
    readonly iconName: string;
    readonly Icon: InkadeIconComponent;
    readonly iconClass: string;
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
      DOCUMENT_STATUSES.values.map((status) => {
        const meta = DOCUMENT_STATUS_META[status];
        const Icon = meta.Icon;
        return {
          value: status,
          label: t(meta.labelKey),
          leading: (
            <Icon
              aria-hidden="true"
              className={cn("size-3.5 shrink-0", meta.iconClass)}
              data-status-icon={meta.iconName}
            />
          ),
          dataAttributes: { "data-status-option": status },
        };
      }),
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
  const Icon = meta.Icon;
  return (
    <Badge size="sm" variant={meta.variant}>
      <Icon aria-hidden="true" className="size-3 shrink-0" data-status-icon={meta.iconName} />
      <span>{t(meta.labelKey)}</span>
    </Badge>
  );
}
