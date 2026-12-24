import type { WorkspaceId, WorkspaceMembershipSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { useInkadeWorkspaces, useOptionalSyncEngine } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  Badge,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@inkade/ui";
import { ChevronDownIcon, PlusIcon, UsersIcon } from "@inkade/ui/icons";
import type React from "react";
import { Suspense, useMemo, useState } from "react";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { getWorkspaceRoleLabel } from "../features/shell/workspace-role-labels.ts";
import { setActiveWorkspaceId } from "../lib/api.ts";
import { lazyNamed } from "../router/lazy-named.ts";
import { AUDIT_PRINCIPAL_KINDS } from "@inkade/core";

const LazyCreateWorkspaceDialog = lazyNamed(
  () => import("./CreateWorkspaceDialog.tsx"),
  "CreateWorkspaceDialog",
);

export interface WorkspaceSwitcherProps {
  readonly whoami?: WhoAmIScopeResponse | undefined;
  readonly workspaces?: readonly WorkspaceMembershipSummary[] | undefined;
  readonly mode?: "standalone" | "menu-section" | undefined;
  readonly onSwitchWorkspace?: ((workspace: WorkspaceMembershipSummary) => void) | undefined;
  readonly onRequestCreateWorkspace?: (() => void) | undefined;
  readonly onOpenWorkspaceSettings?: (() => void) | undefined;
  readonly onOpenSyncDiagnostics?: (() => void) | undefined;
  readonly onCloseDrawers?: (() => void) | undefined;
}

interface WorkspaceSwitcherMenuGroupProps {
  readonly workspaces: readonly WorkspaceMembershipSummary[];
  readonly activeWorkspaceId: WorkspaceId | undefined;
  readonly isUserPrincipal: boolean;
  readonly onSelectWorkspace: (workspace: WorkspaceMembershipSummary) => void;
  readonly onCreateClick: () => void;
  readonly onManageClick?: (() => void) | undefined;
}

function WorkspaceSwitcherMenuGroup({
  workspaces,
  activeWorkspaceId,
  isUserPrincipal,
  onSelectWorkspace,
  onCreateClick,
  onManageClick,
}: WorkspaceSwitcherMenuGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <MenuGroup>
      <MenuGroupLabel>{t("nav.switchWorkspaceGroup")}</MenuGroupLabel>
      <MenuRadioGroup
        onValueChange={(nextId) => {
          const found = workspaces.find((ws) => ws.workspaceId === nextId);
          if (found) onSelectWorkspace(found);
        }}
        value={activeWorkspaceId ?? ""}
      >
        {workspaces.map((ws) => {
          const initial = ws.name.trim().charAt(0).toUpperCase() || "W";
          return (
            <MenuRadioItem
              closeOnClick
              data-testid={`workspace-switcher-item-${ws.workspaceId}`}
              key={ws.workspaceId}
              value={ws.workspaceId}
            >
              <span
                aria-hidden="true"
                className="flex size-5 shrink-0 items-center justify-center rounded border border-border bg-muted text-[11px] font-semibold text-foreground"
              >
                {initial}
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-xs font-medium text-foreground">{ws.name}</span>
                <span className="truncate text-[11px] text-muted-foreground">
                  {getWorkspaceRoleLabel(ws.role, t)} ·{" "}
                  {t("nav.workspaceMemberCount", { count: ws.memberCount })}
                </span>
              </div>
            </MenuRadioItem>
          );
        })}
      </MenuRadioGroup>
      {isUserPrincipal ? (
        <MenuItem data-testid="workspace-switcher-create" inset onClick={onCreateClick}>
          <PlusIcon />
          <span>{t("nav.createWorkspaceAction")}</span>
        </MenuItem>
      ) : null}
      {onManageClick ? (
        <MenuItem data-testid="workspace-switcher-manage" inset onClick={onManageClick}>
          <UsersIcon />
          <span>{t("nav.manageWorkspaceAction")}</span>
        </MenuItem>
      ) : null}
    </MenuGroup>
  );
}

interface WorkspaceStandaloneMenuProps {
  readonly activeWorkspace: WorkspaceMembershipSummary | undefined;
  readonly menuGroup: React.ReactElement;
}

function WorkspaceStandaloneMenu({
  activeWorkspace,
  menuGroup,
}: WorkspaceStandaloneMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const displayName = activeWorkspace?.name ?? t("common.appName");
  const displayInitial = displayName.trim().charAt(0).toUpperCase() || "I";
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            aria-label={`${displayName} — ${t("nav.workspaceSwitcherAria")}`}
            className="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-left transition-colors hover:bg-sidebar-accent"
            data-testid="workspace-switcher-trigger"
            type="button"
          />
        }
      >
        <span
          aria-hidden="true"
          className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-[11px] font-semibold text-foreground"
        >
          {displayInitial}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          {displayName}
        </span>
        {activeWorkspace ? (
          <Badge className="shrink-0" size="sm" variant="outline">
            {getWorkspaceRoleLabel(activeWorkspace.role, t)}
          </Badge>
        ) : null}
        <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="start" className="w-64">
        {menuGroup}
      </MenuPopup>
    </Menu>
  );
}

export function WorkspaceSwitcher({
  whoami,
  workspaces: explicitWorkspaces,
  mode = "standalone",
  onSwitchWorkspace,
  onRequestCreateWorkspace,
  onOpenWorkspaceSettings,
  onOpenSyncDiagnostics,
  onCloseDrawers,
}: WorkspaceSwitcherProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const router = useRouter({ warn: false });
  const syncCtx = useOptionalSyncEngine();
  const [localCreateOpen, setLocalCreateOpen] = useState(false);

  const isUserPrincipal = whoami?.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User;
  const workspacesQuery = useInkadeWorkspaces({
    enabled: explicitWorkspaces === undefined && isUserPrincipal,
  });

  const workspaces = useMemo<readonly WorkspaceMembershipSummary[]>(() => {
    if (explicitWorkspaces) return explicitWorkspaces;
    if (workspacesQuery.data?.workspaces && workspacesQuery.data.workspaces.length > 0) {
      return workspacesQuery.data.workspaces;
    }
    return whoami?.workspaces ?? [];
  }, [explicitWorkspaces, whoami?.workspaces, workspacesQuery.data?.workspaces]);

  if (!isUserPrincipal && workspaces.length <= 1) {
    return null;
  }

  const activeWorkspaceId: WorkspaceId | undefined = whoami?.workspaceId;
  const activeWorkspace =
    workspaces.find((ws) => ws.workspaceId === activeWorkspaceId) ?? workspaces[0];

  const handleSelectWorkspace = (workspace: WorkspaceMembershipSummary): void => {
    onCloseDrawers?.();
    if (workspace.workspaceId === activeWorkspaceId) return;
    const syncSnapshot = syncCtx?.engine?.getState();
    if (
      syncSnapshot &&
      (syncSnapshot.pendingCount > 0 ||
        syncSnapshot.inFlightCount > 0 ||
        syncSnapshot.conflictCount > 0 ||
        syncSnapshot.deadLetterCount > 0)
    ) {
      const hasConflicts = syncSnapshot.conflictCount > 0;
      inkadeNotifier.withAction({
        type: "warning",
        title: t("nav.workspaceSwitchBlockedTitle"),
        description: t("nav.workspaceSwitchBlockedDesc"),
        actionLabel: hasConflicts
          ? t("desktop.workspaceSwitchOpenSyncConflictsAction")
          : t("desktop.workspaceSwitchOpenSyncDiagnosticsAction"),
        onAction: () => {
          if (onOpenSyncDiagnostics) {
            onOpenSyncDiagnostics();
            return;
          }
          if (router) {
            void router.navigate({ to: "/settings/$section", params: { section: "sync" } });
            return;
          }
          if (typeof window !== "undefined") {
            window.location.assign("/settings/sync");
          }
        },
      });
      return;
    }
    try {
      setActiveWorkspaceId(workspace.workspaceId, { forceReset: true });
      queryClient.clear();
      inkadeNotifier.success(t("nav.workspaceSwitchedToast", { name: workspace.name }));
      onSwitchWorkspace?.(workspace);
    } catch (error) {
      inkadeNotifier.error(t("nav.workspaceSwitchFailed"), error);
    }
  };

  const handleCreateClick = (): void => {
    onCloseDrawers?.();
    if (onRequestCreateWorkspace) {
      onRequestCreateWorkspace();
      return;
    }
    setLocalCreateOpen(true);
  };

  const handleManageClick = onOpenWorkspaceSettings
    ? (): void => {
        onCloseDrawers?.();
        onOpenWorkspaceSettings();
      }
    : undefined;

  const menuGroup = (
    <WorkspaceSwitcherMenuGroup
      activeWorkspaceId={activeWorkspaceId}
      isUserPrincipal={isUserPrincipal}
      onCreateClick={handleCreateClick}
      onManageClick={handleManageClick}
      onSelectWorkspace={handleSelectWorkspace}
      workspaces={workspaces}
    />
  );

  if (mode === "menu-section") {
    return (
      <>
        {menuGroup}
        <MenuSeparator />
      </>
    );
  }

  return (
    <>
      <WorkspaceStandaloneMenu activeWorkspace={activeWorkspace} menuGroup={menuGroup} />
      {!onRequestCreateWorkspace && localCreateOpen ? (
        <Suspense fallback={null}>
          <LazyCreateWorkspaceDialog onOpenChange={setLocalCreateOpen} open={localCreateOpen} />
        </Suspense>
      ) : null}
    </>
  );
}
