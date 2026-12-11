import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, Kbd, SidebarHoverPeek as CompositeSidebarHoverPeek } from "@inkade/ui";
import { useHoverPeekPreference } from "../../features/shell/preferences-store.ts";
import { Link } from "@tanstack/react-router";
import type React from "react";

export interface SidebarNavLinkProps {
  readonly to:
    | "/daily"
    | "/inbox"
    | "/tasks"
    | "/projects"
    | "/library"
    | "/graph"
    | "/threads"
    | "/ask"
    | "/connect"
    | "/trash"
    | "/settings";
  readonly label: string;
  readonly icon: React.ReactNode;
  readonly active: boolean;
  readonly badge?: string | undefined;
  readonly badgeDot?: boolean | undefined;
  readonly badgeVariant?: "secondary" | "warning" | undefined;
  readonly shortcut?: string | undefined;
  readonly onNavigate?: (() => void) | undefined;
}

export function SidebarNavLink({
  to,
  label,
  icon,
  active,
  badge,
  badgeDot = false,
  badgeVariant = "secondary",
  shortcut,
  onNavigate,
}: SidebarNavLinkProps): React.ReactElement {
  return (
    <Link
      className={cn(
        "group/nav relative z-10 flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm transition-colors duration-[var(--duration-micro)]",
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-accent/70 in-data-[glide-visible=true]:hover:bg-transparent hover:text-sidebar-accent-foreground",
      )}
      data-active={active ? "true" : undefined}
      data-glide-item
      onClick={onNavigate}
      to={to}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        {icon}
        <span className="truncate">{label}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        {shortcut ? (
          <Kbd className="hidden bg-transparent px-1 text-[10px] text-muted-foreground/70 opacity-0 shadow-none ring-0 transition-opacity duration-[var(--duration-quick)] group-hover/nav:opacity-100 group-hover/nav:delay-200 group-focus-visible/nav:opacity-100 lg:inline-flex">
            {shortcut}
          </Kbd>
        ) : null}
        {badge ? (
          <Badge size="sm" variant={badgeVariant}>
            {badge}
          </Badge>
        ) : null}
        {!badge && badgeDot ? (
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              badgeVariant === "warning" ? "bg-warning" : "bg-primary",
            )}
          />
        ) : null}
      </span>
    </Link>
  );
}

export interface SidebarHoverPeekProps {
  readonly enabled: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: React.ReactNode;
}

/** Reads the hover-peek preference and delegates to the pure UI composite. */
export function SidebarHoverPeek({
  enabled,
  open,
  onOpenChange,
  children,
}: SidebarHoverPeekProps): React.ReactElement | null {
  const { hoverPeek: hoverPeekEnabled } = useHoverPeekPreference();
  return (
    <CompositeSidebarHoverPeek
      enabled={enabled && hoverPeekEnabled}
      onOpenChange={onOpenChange}
      open={open}
    >
      {children}
    </CompositeSidebarHoverPeek>
  );
}

export function useWorkspacePermissionLabels(): Readonly<
  Record<"read" | "append" | "write" | "admin", string>
> {
  const { t } = useInkadeTranslation();
  return {
    read: t("common.permissionRead"),
    append: t("common.permissionAppend"),
    write: t("common.permissionWrite"),
    admin: t("common.permissionAdmin"),
  };
}
