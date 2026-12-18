import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { Link } from "@tanstack/react-router";
import type React from "react";
import type { SettingsSectionEntry } from "./registry.ts";
import type { SettingsSectionId } from "./types.ts";

export interface SettingsNavActionProps {
  readonly entry: SettingsSectionEntry;
  readonly active: boolean;
  readonly isModal: boolean;
  readonly variant: "desktop" | "mobile";
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
}

export function SettingsNavAction({
  entry,
  active,
  isModal,
  variant,
  onSelectSection,
}: SettingsNavActionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { Icon } = entry;

  const className =
    variant === "desktop"
      ? cn(
          "relative z-10 flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm transition-colors duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
          active
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground hover:bg-sidebar-accent in-data-[glide-visible=true]:hover:bg-transparent hover:text-sidebar-accent-foreground",
        )
      : cn(
          "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors",
          active
            ? "border-border bg-sidebar-accent text-sidebar-accent-foreground"
            : "border-border bg-background text-muted-foreground hover:text-foreground",
        );

  const iconClass =
    variant === "desktop"
      ? cn("size-4 shrink-0", active ? "text-foreground" : "text-muted-foreground")
      : "size-4 shrink-0";

  const content = (
    <>
      <Icon className={iconClass} />
      <span className="truncate">{t(entry.labelKey)}</span>
    </>
  );

  if (isModal) {
    return (
      <button
        aria-current={active ? "page" : undefined}
        className={className}
        data-glide-item={variant === "desktop" ? "" : undefined}
        onClick={() => onSelectSection?.(entry.id)}
        type="button"
      >
        {content}
      </button>
    );
  }

  return (
    <Link
      className={className}
      data-glide-item={variant === "desktop" ? "" : undefined}
      params={{ section: entry.id }}
      replace
      to="/settings/$section"
    >
      {content}
    </Link>
  );
}
