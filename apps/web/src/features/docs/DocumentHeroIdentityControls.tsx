import { DOCUMENT_STATUSES, type DocumentRecord, type DocumentStatus } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SPACE_ICON_NAMES,
  SpaceIcon,
  cn,
} from "@inkade/ui";
import { CheckCircleIcon, CloseIcon, FileTextIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";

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

const DOCUMENT_STATUS_CONFIG = {
  draft: { key: "document.statusDraft", variant: "outline" },
  active: { key: "document.statusActive", variant: "info" },
  evergreen: { key: "document.statusEvergreen", variant: "success" },
  archived: { key: "document.statusArchived", variant: "secondary" },
} as const;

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
  inlineSiblingEmpty,
  open,
  onOpenChange,
  onSelectIcon,
}: {
  readonly currentIcon: string | null | undefined;
  readonly isReadOnly: boolean;
  readonly inlineSiblingEmpty: boolean;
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
            className={cn(
              "h-6 gap-1 px-1.5 text-[11px] transition-opacity duration-[var(--duration-quick)]",
              hasIcon
                ? "text-foreground"
                : inlineSiblingEmpty
                  ? "pointer-events-none absolute bottom-full left-0 z-10 mb-0.5 text-muted-foreground hover:text-foreground group-hover/hero:pointer-events-auto group-hover/hero:opacity-100 group-focus-within/hero:pointer-events-auto group-focus-within/hero:opacity-100"
                  : "text-muted-foreground hover:text-foreground group-hover/hero:opacity-100 group-focus-within/hero:opacity-100",
              !hasIcon && !open && "opacity-0",
              !hasIcon && inlineSiblingEmpty && open && "pointer-events-auto",
              open && "opacity-100",
            )}
            data-testid="doc-hero-icon-trigger"
            size="xs"
            type="button"
            variant="ghost"
          />
        }
      >
        {hasIcon ? (
          <SpaceIcon icon={currentIcon} size="xs" tone="mono" />
        ) : (
          <>
            <SparklesIcon className="size-3" />
            <span>{t("document.addIconBtn")}</span>
          </>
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
  inlineSiblingEmpty,
  open,
  onOpenChange,
  onSelectStatus,
}: {
  readonly currentStatus: DocumentStatus | null | undefined;
  readonly isReadOnly: boolean;
  readonly inlineSiblingEmpty: boolean;
  readonly open: boolean;
  readonly onOpenChange: (next: boolean) => void;
  readonly onSelectStatus?: ((next: DocumentStatus | null) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const statusMeta = currentStatus ? DOCUMENT_STATUS_CONFIG[currentStatus] : null;
  if (!statusMeta && (isReadOnly || !onSelectStatus)) return null;

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        disabled={isReadOnly || !onSelectStatus}
        render={
          <Button
            className={cn(
              "h-6 gap-1 px-1.5 text-[11px] text-muted-foreground transition-opacity duration-[var(--duration-quick)] hover:text-foreground",
              !statusMeta &&
                (inlineSiblingEmpty
                  ? "pointer-events-none absolute bottom-full left-0 z-10 mb-0.5 group-hover/hero:pointer-events-auto group-hover/hero:opacity-100 group-focus-within/hero:pointer-events-auto group-focus-within/hero:opacity-100"
                  : "group-hover/hero:opacity-100 group-focus-within/hero:opacity-100"),
              !statusMeta && !open && "opacity-0",
              !statusMeta && inlineSiblingEmpty && open && "pointer-events-auto",
              open && "opacity-100",
            )}
            data-testid="doc-hero-status-trigger"
            size="xs"
            type="button"
            variant="ghost"
          />
        }
      >
        {statusMeta ? (
          <Badge size="sm" variant={statusMeta.variant}>{t(statusMeta.key)}</Badge>
        ) : (
          <>
            <CheckCircleIcon className="size-3" />
            <span>{t("document.addStatusBtn")}</span>
          </>
        )}
      </PopoverTrigger>
      {!isReadOnly && onSelectStatus ? (
        <PopoverPopup align="start" className="w-44 p-1.5" collisionPadding={12} sideOffset={4}>
          <div className="flex flex-col gap-0.5">
            {DOCUMENT_STATUSES.values.map((status) => {
              const cfg = DOCUMENT_STATUS_CONFIG[status];
              const active = currentStatus === status;
              return (
                <button
                  className={cn("flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors", active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60")}
                  key={status}
                  onClick={() => { onSelectStatus(status); onOpenChange(false); }}
                  type="button"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <FileTextIcon className="size-3 text-muted-foreground" />
                    <span>{t(cfg.key)}</span>
                  </span>
                  {active ? <CheckCircleIcon className="size-3 text-primary" /> : null}
                </button>
              );
            })}
            {statusMeta ? (
              <div className="mt-1 border-t border-border/50 pt-1">
                <Button
                  className="w-full justify-start px-2 text-[11px] text-muted-foreground hover:text-foreground"
                  data-testid="doc-hero-clear-status-btn"
                  onClick={() => { onSelectStatus(null); onOpenChange(false); }}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <CloseIcon />
                  <span>{t("document.clearStatus")}</span>
                </Button>
              </div>
            ) : null}
          </div>
        </PopoverPopup>
      ) : null}
    </Popover>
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
  const isPopoverOpen = iconOpen || statusOpen;
  if (isEmpty && (isReadOnly || !onUpdateIdentity)) {
    return null;
  }

  return (
    <div
      className={cn(
        "flex items-center gap-1.5 text-xs transition-[opacity,transform] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
        isEmpty ? "absolute bottom-full left-0 z-10 flex-wrap pb-0.5" : "shrink-0",
        isEmpty &&
          !isPopoverOpen &&
          "pointer-events-none translate-y-0.5 opacity-0 group-hover/hero:pointer-events-auto group-hover/hero:translate-y-0 group-hover/hero:opacity-100 group-focus-within/hero:pointer-events-auto group-focus-within/hero:translate-y-0 group-focus-within/hero:opacity-100",
        isEmpty && isPopoverOpen && "pointer-events-auto translate-y-0 opacity-100",
      )}
      data-empty={isEmpty ? "true" : undefined}
      data-testid="doc-hero-identity-controls"
    >
      <DocumentIconPickerControl
        currentIcon={doc.icon}
        inlineSiblingEmpty={!isEmpty}
        isReadOnly={isReadOnly}
        onOpenChange={setIconOpen}
        onSelectIcon={onUpdateIdentity ? (icon) => onUpdateIdentity({ icon }) : undefined}
        open={iconOpen}
      />
      <DocumentStatusPickerControl
        currentStatus={doc.docStatus}
        inlineSiblingEmpty={!isEmpty}
        isReadOnly={isReadOnly}
        onOpenChange={setStatusOpen}
        onSelectStatus={onUpdateIdentity ? (docStatus) => onUpdateIdentity({ docStatus }) : undefined}
        open={statusOpen}
      />
    </div>
  );
}
