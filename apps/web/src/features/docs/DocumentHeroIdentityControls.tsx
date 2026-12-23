import type { DocumentRecord, DocumentStatus } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SPACE_ICON_NAMES,
  SpaceIcon,
  cn,
} from "@inkade/ui";
import { CheckCircleIcon, CloseIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  DocumentStatusBadge,
  DocumentStatusPicker,
} from "../shell/pickers/DocumentStatusPicker.tsx";

const QUICK_DOCUMENT_EMOJIS = [
  "📝",
  "💡",
  "🔬",
  "📐",
  "🎯",
  "⚡",
  "📚",
  "🌿",
] as const;

export interface DocumentHeroIdentityControlsProps {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly onUpdateIdentity?:
    | ((patch: { readonly icon?: string | null | undefined; readonly docStatus?: DocumentStatus | null | undefined }) => void)
    | undefined;
}

function DocumentIconPickerControl({
  currentIcon,
  isReadOnly,
  open,
  onOpenChange,
  onSelectIcon,
}: {
  readonly currentIcon: string | null | undefined;
  readonly isReadOnly: boolean;
  readonly open: boolean;
  readonly onOpenChange: (next: boolean) => void;
  readonly onSelectIcon?: ((next: string | null) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const hasIcon = Boolean(currentIcon);
  if (!hasIcon && (isReadOnly || !onSelectIcon)) return null;

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        disabled={isReadOnly || !onSelectIcon}
        render={
          <Button
            aria-label={hasIcon ? t("document.addIconBtn") : t("document.addIconBtn")}
            className={cn(
              "size-9 shrink-0 p-0 transition-opacity duration-[var(--duration-quick)]",
              hasIcon
                ? "text-foreground hover:bg-accent/70"
                : "text-muted-foreground opacity-35 hover:bg-accent/70 hover:text-foreground hover:opacity-100 group-hover/hero:opacity-80 group-focus-within/hero:opacity-100",
              open && "bg-accent/70 opacity-100",
            )}
            data-testid="doc-hero-icon-trigger"
            size="icon-sm"
            title={t("document.addIconBtn")}
            type="button"
            variant="ghost"
          />
        }
      >
        {hasIcon ? (
          <SpaceIcon icon={currentIcon} size={28} tone="mono" />
        ) : (
          <SparklesIcon className="size-4" />
        )}
      </PopoverTrigger>
      {!isReadOnly && onSelectIcon ? (
        <PopoverPopup align="start" className="w-64 p-2.5" collisionPadding={12} sideOffset={4}>
          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-8 gap-1">
              {QUICK_DOCUMENT_EMOJIS.map((emoji) => (
                <button
                  className={cn("flex size-7 cursor-pointer items-center justify-center rounded-md text-sm transition-colors hover:bg-accent", currentIcon === emoji && "bg-accent ring-1 ring-primary/50")}
                  key={emoji}
                  onClick={() => { onSelectIcon(emoji); onOpenChange(false); }}
                  type="button"
                >
                  {emoji}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-8 gap-1 border-t border-border/50 pt-2">
              {SPACE_ICON_NAMES.slice(0, 16).map((iconName) => (
                <Button
                  aria-label={iconName}
                  className={cn(currentIcon === iconName && "bg-accent text-foreground ring-1 ring-primary/50")}
                  key={iconName}
                  onClick={() => { onSelectIcon(iconName); onOpenChange(false); }}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <SpaceIcon icon={iconName} size="xs" tone="mono" />
                </Button>
              ))}
            </div>
            {hasIcon ? (
              <Button className="h-6 justify-center text-[11px] text-muted-foreground" onClick={() => { onSelectIcon(null); onOpenChange(false); }} size="xs" type="button" variant="ghost">
                <CloseIcon />
                <span>{t("common.clear")}</span>
              </Button>
            ) : null}
          </div>
        </PopoverPopup>
      ) : null}
    </Popover>
  );
}

function DocumentStatusPickerControl({
  currentStatus,
  isReadOnly,
  open,
  onOpenChange,
  onSelectStatus,
}: {
  readonly currentStatus: DocumentStatus | null | undefined;
  readonly isReadOnly: boolean;
  readonly open: boolean;
  readonly onOpenChange: (next: boolean) => void;
  readonly onSelectStatus?: ((next: DocumentStatus | null) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const hasStatus = Boolean(currentStatus);
  if (!hasStatus && (isReadOnly || !onSelectStatus)) return null;

  const triggerButton = (
    <Button
      aria-label={hasStatus ? undefined : t("document.addStatusBtn")}
      className={cn(
        "shrink-0 transition-opacity duration-[var(--duration-quick)] hover:text-foreground",
        hasStatus
          ? "h-7 gap-1 px-1.5 text-[11px] text-muted-foreground"
          : "size-7 p-0 text-muted-foreground opacity-35 hover:opacity-100 group-hover/hero:opacity-80 group-focus-within/hero:opacity-100",
        open && "opacity-100",
      )}
      data-testid="doc-hero-status-trigger"
      disabled={isReadOnly || !onSelectStatus}
      size={hasStatus ? "xs" : "icon-xs"}
      title={t("document.addStatusBtn")}
      type="button"
      variant="ghost"
    >
      {currentStatus ? (
        <DocumentStatusBadge status={currentStatus} />
      ) : (
        <CheckCircleIcon className="size-3.5" />
      )}
    </Button>
  );

  if (isReadOnly || !onSelectStatus) {
    return triggerButton;
  }

  return (
    <DocumentStatusPicker
      clearTestId="doc-hero-clear-status-btn"
      collisionPadding={12}
      onChange={onSelectStatus}
      onOpenChange={onOpenChange}
      open={open}
      sideOffset={4}
      trigger={triggerButton}
      value={currentStatus ?? null}
    />
  );
}

export function DocumentHeroIdentityControls({
  doc,
  isReadOnly,
  onUpdateIdentity,
}: DocumentHeroIdentityControlsProps): React.ReactElement | null {
  const [iconOpen, setIconOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);

  const hasIcon = Boolean(doc.icon);
  const hasStatus = Boolean(doc.docStatus);
  const isEmpty = !hasIcon && !hasStatus;
  if (isEmpty && (isReadOnly || !onUpdateIdentity)) {
    return null;
  }

  return (
    <div
      className="flex shrink-0 items-center gap-1 text-xs"
      data-empty={isEmpty ? "true" : undefined}
      data-testid="doc-hero-identity-controls"
    >
      <DocumentIconPickerControl
        currentIcon={doc.icon}
        isReadOnly={isReadOnly}
        onOpenChange={setIconOpen}
        onSelectIcon={onUpdateIdentity ? (icon) => onUpdateIdentity({ icon }) : undefined}
        open={iconOpen}
      />
      <DocumentStatusPickerControl
        currentStatus={doc.docStatus}
        isReadOnly={isReadOnly}
        onOpenChange={setStatusOpen}
        onSelectStatus={onUpdateIdentity ? (docStatus) => onUpdateIdentity({ docStatus }) : undefined}
        open={statusOpen}
      />
    </div>
  );
}
