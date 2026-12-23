import { defineLiteralSet } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { Link } from "@tanstack/react-router";
import type React from "react";
import type { SettingsSectionEntry } from "./registry.ts";
import { SETTINGS_SCOPE_LABEL_KEYS, type SettingsSectionId } from "./types.ts";

export const SETTINGS_NAV_VARIANTS = /*#__PURE__*/ defineLiteralSet(["desktop", "mobile"]);
type SettingsNavVariant = (typeof SETTINGS_NAV_VARIANTS.values)[number];

export interface SettingsNavActionProps {
  readonly entry: SettingsSectionEntry;
  readonly active: boolean;
  readonly isModal: boolean;
  readonly variant: SettingsNavVariant;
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
  const scopeLabel = t(SETTINGS_SCOPE_LABEL_KEYS[entry.scope]);

  const className =
    variant === SETTINGS_NAV_VARIANTS.byKey.Desktop
      ? cn(
          "relative z-10 flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] leading-snug transition-colors duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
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
    variant === SETTINGS_NAV_VARIANTS.byKey.Desktop
      ? cn("size-4 shrink-0", active ? "text-foreground" : "text-muted-foreground")
      : "size-4 shrink-0";

  const content = (
    <>
      <Icon className={iconClass} />
      <span className={variant === SETTINGS_NAV_VARIANTS.byKey.Desktop ? "min-w-0 flex-1 whitespace-normal" : "truncate"}>
        {t(entry.labelKey)}
      </span>
      {variant === SETTINGS_NAV_VARIANTS.byKey.Desktop ? (
        <span
          className="shrink-0 rounded bg-muted/70 px-1 py-0.5 text-[9px] font-medium text-muted-foreground"
          data-settings-scope-badge={entry.scope}
        >
          {scopeLabel}
        </span>
      ) : null}
    </>
  );

  if (isModal) {
    return (
      <button
        aria-current={active ? "page" : undefined}
        className={className}
        data-glide-item={variant === SETTINGS_NAV_VARIANTS.byKey.Desktop ? "" : undefined}
        data-settings-scope={entry.scope}
        onClick={() => onSelectSection?.(entry.id)}
        title={`${t(entry.labelKey)} · ${scopeLabel}`}
        type="button"
      >
        {content}
      </button>
    );
  }

  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={className}
      data-glide-item={variant === SETTINGS_NAV_VARIANTS.byKey.Desktop ? "" : undefined}
      data-settings-scope={entry.scope}
      params={{ section: entry.id }}
      replace
      title={`${t(entry.labelKey)} · ${scopeLabel}`}
      to="/settings/$section"
    >
      {content}
    </Link>
  );
}
