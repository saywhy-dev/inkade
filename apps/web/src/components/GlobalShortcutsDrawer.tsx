import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Drawer,
  DrawerDescription,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  Input,
} from "@inkade/ui";
import { SearchIcon } from "@inkade/ui/icons";
import {
  resolvePlatformHotkey,
  useAppHotkeyList,
  useCustomHotkeys,
  useDefaultHotkeysOptions,
  type AppHotkey,
  type AppHotkeyStatus,
  type Hotkey,
} from "@tanstack/react-hotkeys";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  EDITOR_AND_NATIVE_SHORTCUT_HINTS,
  formatAppHotkeyChord,
  formatShortcutHintDisplay,
  isAppHotkeyId,
  type AppHotkeyId,
  type ShortcutSettingsCategory,
  type ShortcutSurfaceGroup,
} from "../features/shell/app-hotkeys.ts";
import { HotkeyChordDisplay } from "../lib/hotkey-display.tsx";
import { ShortcutBindingRow } from "./shell/ShortcutBindingRow.tsx";

export interface GlobalShortcutsDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

type DrawerShortcutGroupId = ShortcutSurfaceGroup | "editor" | "review";

const DRAWER_GROUP_ORDER: readonly DrawerShortcutGroupId[] = [
  "global",
  "tabs-split",
  "daily",
  "agenda",
  "editor",
  "tasks",
  "library",
  "inbox",
  "review",
];

type GroupTitleKey =
  | "nav.shortcutsGroupGlobal"
  | "tabs.shortcutsGroupTitle"
  | "nav.shortcutsGroupDaily"
  | "nav.shortcutsGroupAgenda"
  | "nav.shortcutsGroupEditor"
  | "nav.shortcutsGroupInbox"
  | "nav.shortcutsGroupReview"
  | "nav.shortcutsGroupTasks"
  | "nav.shortcutsGroupLibrary";

const DRAWER_GROUP_TITLE_KEYS: Readonly<Record<DrawerShortcutGroupId, GroupTitleKey>> = {
  global: "nav.shortcutsGroupGlobal",
  "tabs-split": "tabs.shortcutsGroupTitle",
  daily: "nav.shortcutsGroupDaily",
  agenda: "nav.shortcutsGroupAgenda",
  editor: "nav.shortcutsGroupEditor",
  inbox: "nav.shortcutsGroupInbox",
  review: "nav.shortcutsGroupReview",
  tasks: "nav.shortcutsGroupTasks",
  library: "nav.shortcutsGroupLibrary",
};

interface DrawerShortcutItem {
  readonly id: string;
  readonly label: string;
  readonly searchText: string;
  readonly hotkey?: Hotkey | null | undefined;
  readonly literal?: string | undefined;
  readonly status?: AppHotkeyStatus | undefined;
  readonly appHotkeyId?: AppHotkeyId | undefined;
  readonly appHotkey?: AppHotkey | undefined;
}

function resolveDrawerGroup(
  surfaceGroup: ShortcutSurfaceGroup,
  settingsCategory?: ShortcutSettingsCategory,
): DrawerShortcutGroupId {
  if (settingsCategory === "editor" || settingsCategory === "outliner") return "editor";
  if (settingsCategory === "review") return "review";
  return surfaceGroup;
}

function buildShortcutGroups(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  registeredItems: ReturnType<typeof useAppHotkeyList>,
  platform: ReturnType<typeof useDefaultHotkeysOptions>["platform"],
): ReadonlyArray<{
  readonly id: DrawerShortcutGroupId;
  readonly title: string;
  readonly items: readonly DrawerShortcutItem[];
}> {
  const byGroup = new Map<DrawerShortcutGroupId, DrawerShortcutItem[]>();
  for (const group of DRAWER_GROUP_ORDER) {
    byGroup.set(group, []);
  }

  for (const { appHotkey, status } of registeredItems) {
    const meta = appHotkey.meta;
    if (!meta?.labelKey || !meta.surfaceGroup || !isAppHotkeyId(appHotkey.id)) continue;
    const groupId = resolveDrawerGroup(meta.surfaceGroup, meta.settingsCategory);
    const label = t(meta.settingsLabelKey ?? meta.labelKey);
    const resolvedHotkey = resolvePlatformHotkey(appHotkey.hotkey, platform);
    const searchChord = formatAppHotkeyChord(appHotkey.id, {
      platform,
      customHotkeys: { [appHotkey.id]: resolvedHotkey },
    });
    byGroup.get(groupId)?.push({
      id: appHotkey.id,
      label,
      searchText: searchChord,
      hotkey: resolvedHotkey,
      status,
      appHotkeyId: appHotkey.id,
      appHotkey,
    });
  }

  for (const hint of EDITOR_AND_NATIVE_SHORTCUT_HINTS) {
    const groupId = resolveDrawerGroup(hint.surfaceGroup, hint.settingsCategory);
    const isLiteral = hint.id === "inbox-approve" || hint.hotkey === "[ / ]" || hint.hotkey === "[[";
    const literal =
      hint.id === "inbox-approve"
        ? "1–N"
        : hint.hotkey === "[ / ]" || hint.hotkey === "[["
          ? hint.hotkey
          : undefined;
    const searchChord =
      hint.id === "inbox-approve" ? "1–N" : formatShortcutHintDisplay(hint.hotkey, platform);
    byGroup.get(groupId)?.push({
      id: hint.id,
      label: t(hint.labelKey),
      searchText: searchChord,
      ...(isLiteral ? { literal } : { hotkey: hint.hotkey }),
    });
  }

  return DRAWER_GROUP_ORDER.map((groupId) => ({
    id: groupId,
    title: t(DRAWER_GROUP_TITLE_KEYS[groupId]),
    items: byGroup.get(groupId) ?? [],
  })).filter((group) => group.items.length > 0);
}

/**
 * Right-docked searchable keyboard shortcuts drawer (`?` / `⌘/`), consolidating all editable
 * `APP_HOTKEYS` plus read-only editor/outliner/review hints in a single surface.
 */
export function GlobalShortcutsDrawer({
  open,
  onOpenChange,
}: GlobalShortcutsDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const registeredItems = useAppHotkeyList();
  const { customHotkeys, resetCustomHotkeys } = useCustomHotkeys();
  const { platform } = useDefaultHotkeysOptions();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");

  const groups = useMemo(
    () => buildShortcutGroups(t, registeredItems, platform),
    [platform, registeredItems, t],
  );
  const normalizedQuery = query.trim().toLowerCase();

  const filteredGroups = useMemo(() => {
    if (!normalizedQuery) return groups;
    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            item.label.toLowerCase().includes(normalizedQuery) ||
            item.searchText.toLowerCase().includes(normalizedQuery) ||
            group.title.toLowerCase().includes(normalizedQuery),
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, normalizedQuery]);

  const handleBeforeRecordStart = useCallback((): void => {
    searchInputRef.current?.blur();
  }, []);

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) setQuery("");
    onOpenChange(nextOpen);
  };

  const hasCustomHotkeys = Object.keys(customHotkeys).length > 0;
  const isCoarsePointer =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;

  return (
    <Drawer onOpenChange={handleOpenChange} open={open} side="right">
      <DrawerPopup className="sm:max-w-[420px]" data-testid="global-shortcuts-drawer" showCloseButton side="right">
        <DrawerHeader>
          <DrawerTitle>{t("nav.shortcutsTitle")}</DrawerTitle>
          <DrawerDescription>{t("nav.shortcutsDesc")}</DrawerDescription>
        </DrawerHeader>
        <DrawerPanel className="flex flex-col gap-3">
          <div className="shrink-0 space-y-1.5">
            <Input
              autoFocus={!isCoarsePointer}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("nav.shortcutsSearchPlaceholder")}
              ref={searchInputRef}
              size="sm"
              startAddon={<SearchIcon />}
              type="text"
              value={query}
            />
            <div className="flex items-center justify-between gap-2 px-0.5">
              <p className="text-[11px] text-muted-foreground">
                {t("nav.shortcutScopeHint")}
              </p>
              {hasCustomHotkeys ? (
                <Button
                  data-testid="shortcuts-reset-all"
                  onClick={resetCustomHotkeys}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t("nav.shortcutResetAll")}
                </Button>
              ) : null}
            </div>
          </div>
          {filteredGroups.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <p className="text-xs text-muted-foreground">
                {t("nav.shortcutsEmpty")}
              </p>
              {query.trim().length > 0 ? (
                <Button
                  data-testid="shortcuts-clear-search"
                  onClick={() => {
                    setQuery("");
                    if (!isCoarsePointer) searchInputRef.current?.focus();
                  }}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {t("common.clearSearch")}
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-5 pb-4">
              {filteredGroups.map((group) => (
                <section className="flex flex-col gap-1" key={group.id}>
                  <h3 className="px-2 pb-0.5 text-[11px] font-medium tracking-wide text-muted-foreground">
                    {group.title}
                  </h3>
                  <div className="flex flex-col">
                    {group.items.map((item) =>
                      item.appHotkeyId && item.appHotkey && item.status ? (
                        <ShortcutBindingRow
                          appHotkey={item.appHotkey}
                          drawerOpen={open}
                          id={item.appHotkeyId}
                          key={item.id}
                          label={item.label}
                          onBeforeRecordStart={handleBeforeRecordStart}
                          status={item.status}
                        />
                      ) : (
                        <div
                          className="flex h-7 items-center justify-between gap-2 rounded-md px-2 text-xs transition-colors hover:bg-muted/50"
                          key={item.id}
                        >
                          <span className="min-w-0 flex-1 truncate text-foreground/90">
                            {item.label}
                          </span>
                          <HotkeyChordDisplay
                            className="shrink-0 gap-0.5"
                            hotkey={item.hotkey}
                            literal={item.literal}
                            size="sm"
                          />
                        </div>
                      ),
                    )}
                  </div>
                </section>
              ))}
            </div>
          )}
        </DrawerPanel>
      </DrawerPopup>
    </Drawer>
  );
}
