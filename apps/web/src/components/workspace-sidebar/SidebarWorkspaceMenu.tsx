import { ACCENT_PRESETS, type AccentPreset, type TokenPermission } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeWhoami } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Kbd,
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "@inkade/ui";
import {
  ChevronDownIcon,
  CloseIcon,
  DownloadIcon,
  LogoutIcon,
  MoonIcon,
  PaletteIcon,
  PanelLeftCloseIcon,
  PanelLeftIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  SunIcon,
  UsersIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useReadOnlyMode } from "../../features/shell/embed-host-bridge.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import type { NewDocumentNavigationOptions } from "../../features/shell/navigation.ts";
import { useAccentPreset } from "../../features/shell/preferences-store.ts";
import { getWorkspaceRoleLabel } from "../../features/shell/workspace-role-labels.ts";
import { getAccentLabels } from "../shell/domain-labels.ts";
import { getWorkspaceShortcutChord } from "../shell/route-meta-resolver.ts";

const ACCENT_DOT_CLASS: Readonly<Record<AccentPreset, string>> = {
  indigo: "bg-indigo-600 dark:bg-indigo-400",
  sage: "bg-emerald-700 dark:bg-emerald-400",
  terracotta: "bg-orange-700 dark:bg-orange-400",
  mono: "bg-neutral-800 dark:bg-neutral-200",
};

export interface SidebarWorkspaceMenuProps {
  readonly isPeek: boolean;
  readonly isDrawer?: boolean | undefined;
  readonly workspaceName: string;
  readonly workspaceInitial: string;
  readonly whoami: ReturnType<typeof useInkadeWhoami>["data"];
  readonly permissionLabels: Readonly<Record<TokenPermission, string>>;
  readonly effectiveTheme: "light" | "dark";
  readonly workspaceSwitcherSlot?: React.ReactNode | undefined;
  readonly onToggleTheme: () => void;
  readonly onOpenNewDoc: (options?: NewDocumentNavigationOptions) => void;
  readonly onOpenQuickCapture?: (() => void) | undefined;
  readonly onSetSidebarCollapsed: (collapsed: boolean) => void;
  readonly onOpenCommandPalette: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onOpenOnboarding?: (() => void) | undefined;
  readonly onOpenSettingsModal: () => void;
  /** Opens the personal preferences `Behavior` section (sidebar ordering / visibility / badge style). */
  readonly onCustomizeSidebar?: (() => void) | undefined;
  readonly onOpenWorkspaceSettings?: (() => void) | undefined;
  readonly onCloseDrawers: () => void;
  readonly onExportZip: () => Promise<void>;
  readonly onSignOut: () => Promise<void>;
}

function resolveWorkspaceAccountSummary(
  whoami: SidebarWorkspaceMenuProps["whoami"],
  workspaceName: string,
  permissionLabels: SidebarWorkspaceMenuProps["permissionLabels"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): { readonly title: string; readonly roleLabel: string } | null {
  if (!whoami) return null;
  if (whoami.principalKind === "user") {
    const hasWorkspaces = (whoami.workspaces?.length ?? 0) > 0;
    if (hasWorkspaces) return null;
    const rawName = whoami.tokenName?.trim() ?? "";
    const isInternalSession = /^(owner\s+session|session)$/i.test(rawName);
    const title = !rawName || isInternalSession ? workspaceName : rawName;
    const roleLabel = getWorkspaceRoleLabel(whoami.workspaceRole ?? "owner", t);
    return { title, roleLabel };
  }
  const title = whoami.tokenName?.trim() || workspaceName;
  const roleLabel = whoami.scope?.permission ? permissionLabels[whoami.scope.permission] : permissionLabels.read;
  return { title, roleLabel };
}

function WorkspaceAccountMenuPopup({
  isDrawer, workspaceName, whoami, permissionLabels, effectiveTheme, workspaceSwitcherSlot,
  onToggleTheme, onOpenSettingsModal, onOpenWorkspaceSettings, onCloseDrawers, onExportZip, onSignOut,
  onCustomizeSidebar,
}: Pick<
  SidebarWorkspaceMenuProps,
  | "isDrawer" | "workspaceName" | "whoami" | "permissionLabels" | "effectiveTheme"
  | "workspaceSwitcherSlot" | "onToggleTheme" | "onOpenSettingsModal"
  | "onOpenWorkspaceSettings" | "onCloseDrawers" | "onExportZip" | "onSignOut"
  | "onCustomizeSidebar"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { accent, setAccent } = useAccentPreset();
  const accentLabels = getAccentLabels(t, "short");
  const openSettingsModal = useWorkspaceShellStore((s) => s.openSettingsModal);
  const summary = resolveWorkspaceAccountSummary(whoami, workspaceName, permissionLabels, t);
  const handleCustomizeSidebar = (): void => {
    onCloseDrawers();
    if (onCustomizeSidebar) onCustomizeSidebar();
    else openSettingsModal("behavior");
  };

  return (
    <MenuPopup align="start" className="w-64">
      {summary ? (
        <>
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
            <span className="min-w-0 truncate text-xs font-medium text-foreground">{summary.title}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">{summary.roleLabel}</span>
          </div>
          <MenuSeparator />
        </>
      ) : null}
      {workspaceSwitcherSlot}
      <MenuItem onClick={() => { onCloseDrawers(); onOpenSettingsModal(); }}>
        <SlidersHorizontalIcon />
        <span>{t("nav.openPreferencesModal")}</span>
        {!isDrawer ? <MenuShortcut><Kbd>{getWorkspaceShortcutChord("open-settings")}</Kbd></MenuShortcut> : null}
      </MenuItem>
      {onOpenWorkspaceSettings ? (
        <MenuItem onClick={() => { onCloseDrawers(); onOpenWorkspaceSettings(); }}>
          <SettingsIcon />
          <span>{t("nav.openWorkspaceSettings")}</span>
        </MenuItem>
      ) : (
        <MenuItem onClick={() => { onCloseDrawers(); onOpenSettingsModal(); }}>
          <UsersIcon />
          <span>{t("nav.goToSettings")}</span>
        </MenuItem>
      )}
      <MenuItem data-testid="workspace-menu-customize-sidebar" onClick={handleCustomizeSidebar}>
        <PanelLeftIcon />
        <span>{t("sidebarAux.customize")}</span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={onToggleTheme}>
        {effectiveTheme === "dark" ? <SunIcon /> : <MoonIcon />}
        <span>{t("nav.switchTheme")}</span>
      </MenuItem>
      <MenuSub>
        <MenuSubTrigger><PaletteIcon /><span>{t("nav.switchAccent")}</span></MenuSubTrigger>
        <MenuSubPopup>
          <MenuRadioGroup onValueChange={(next) => setAccent(next as AccentPreset)} value={accent}>
            {ACCENT_PRESETS.map((preset) => (
              <MenuRadioItem key={preset} value={preset}>
                <span className="flex items-center gap-2">
                  <span className={`size-2.5 rounded-full ${ACCENT_DOT_CLASS[preset]}`} />
                  <span>{accentLabels[preset]}</span>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuSubPopup>
      </MenuSub>
      <MenuSeparator />
      <MenuItem onClick={() => void onExportZip()}><DownloadIcon /><span>{t("nav.exportWorkspaceZip")}</span></MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => void onSignOut()} variant="destructive"><LogoutIcon /><span>{t("nav.signOut")}</span></MenuItem>
    </MenuPopup>
  );
}

function SidebarQuickActionsBar({
  isDrawer,
  onOpenCommandPalette,
  onOpenQuickCapture,
  onOpenNewDoc,
  onCloseDrawers,
}: Pick<
  SidebarWorkspaceMenuProps,
  "isDrawer" | "onOpenCommandPalette" | "onOpenQuickCapture" | "onOpenNewDoc" | "onCloseDrawers"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isReadOnly = useReadOnlyMode();
  return (
    <div className="flex items-center gap-1.5 px-2.5 pt-2 pb-1">
      <button
        className="flex h-7 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md border border-border/75 bg-background/75 px-2 text-xs text-muted-foreground transition-colors hover:bg-background hover:text-foreground active:scale-[0.99]"
        onClick={onOpenCommandPalette}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-2">
          <SearchIcon className="size-3.5 shrink-0" />
          <span className="truncate">{t("nav.searchOrCommand")}</span>
        </span>
        {!isDrawer ? <Kbd>{getWorkspaceShortcutChord("cmd-k")}</Kbd> : null}
      </button>
      {!isReadOnly ? (
        <Button
          aria-label={t("nav.quickCaptureAria")}
          className="size-7 shrink-0 rounded-md border border-border/75 bg-background/75 text-muted-foreground hover:bg-background hover:text-foreground active:scale-[0.985]"
          data-testid="sidebar-unified-create-btn"
          onClick={() => {
            onCloseDrawers();
            if (onOpenQuickCapture) onOpenQuickCapture();
            else onOpenNewDoc();
          }}
          size="icon-sm"
          title={t("nav.quickCaptureAria")}
          variant="ghost"
        >
          <PlusIcon />
        </Button>
      ) : null}
    </div>
  );
}

export function SidebarWorkspaceMenu(props: SidebarWorkspaceMenuProps): React.ReactElement {
  const { isPeek, isDrawer = false, workspaceName, workspaceInitial, whoami, permissionLabels, onSetSidebarCollapsed, onCloseDrawers } = props;
  const { t } = useInkadeTranslation();

  return (
    <>
      <div className="flex h-[var(--inkade-header-h)] shrink-0 items-center justify-between gap-0.5 px-2.5">
        <Menu>
          <MenuTrigger
            render={
              <button
                aria-label={`${workspaceName}${whoami && whoami.scope.permission !== "admin" ? ` ${permissionLabels[whoami.scope.permission]}` : ""} — ${t("nav.workspaceSwitcherAria")}`}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-lg px-1 py-1 text-left transition-colors hover:bg-sidebar-accent active:scale-[0.985]"
                type="button"
              />
            }
          >
            <span
              aria-hidden="true"
              className="flex size-4.5 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-[11px] font-semibold text-foreground before:content-[attr(data-initial)]"
              data-initial={workspaceInitial}
            />
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold tracking-tight text-foreground">
              {workspaceName}
            </span>
            {whoami && whoami.scope.permission !== "admin" ? (
              <Badge className="shrink-0" size="sm" variant="outline">{permissionLabels[whoami.scope.permission]}</Badge>
            ) : null}
            <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
          </MenuTrigger>
          <WorkspaceAccountMenuPopup {...props} isDrawer={isDrawer} />
        </Menu>

        <div className="flex shrink-0 items-center gap-0.5">
          {isDrawer ? (
            <Button
              aria-label={t("common.close")}
              className="transition-[transform,color,background-color,border-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] active:scale-[0.985]"
              onClick={onCloseDrawers} size="icon-xs" title={t("common.close")} variant="ghost"
            >
              <CloseIcon />
            </Button>
          ) : null}
          {!isDrawer && isPeek ? (
            <Button
              aria-label={t("nav.pinSidebarOpen")}
              className="transition-[transform,color,background-color,border-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] active:scale-[0.985]"
              onClick={() => onSetSidebarCollapsed(false)} size="icon-xs" title={t("nav.pinSidebarOpen")} variant="ghost"
            >
              <PanelLeftOpenIcon />
            </Button>
          ) : (
            <Button
              aria-label={t("nav.collapseSidebar")} className="hidden lg:inline-flex"
              onClick={() => onSetSidebarCollapsed(true)} size="icon-xs" title={t("nav.collapseSidebar")} variant="ghost"
            >
              <PanelLeftCloseIcon />
            </Button>
          )}
        </div>
      </div>

      <SidebarQuickActionsBar
        isDrawer={isDrawer}
        onCloseDrawers={onCloseDrawers}
        onOpenCommandPalette={props.onOpenCommandPalette}
        onOpenNewDoc={props.onOpenNewDoc}
        onOpenQuickCapture={props.onOpenQuickCapture}
      />
    </>
  );
}
