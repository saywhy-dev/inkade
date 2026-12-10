import { useInkadeTranslation } from "@inkade/i18n";
import {
  Drawer,
  DrawerDescription,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  Input,
  KbdChordGroup,
} from "@inkade/ui";
import { SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import {
  type ShortcutSurfaceGroup,
  WORKSPACE_SHORTCUT_SPECS,
  type WorkspaceShortcutSpec,
} from "../features/shell/workspace-commands.ts";

export interface GlobalShortcutsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

type DrawerShortcutGroupId = ShortcutSurfaceGroup | "editor" | "review";

const DRAWER_GROUP_ORDER: readonly DrawerShortcutGroupId[] = [
  "global",
  "tabs-split",
  "daily",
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
  | "nav.shortcutsGroupEditor"
  | "nav.shortcutsGroupInbox"
  | "nav.shortcutsGroupReview"
  | "nav.shortcutsGroupTasks"
  | "nav.shortcutsGroupLibrary";

const DRAWER_GROUP_TITLE_KEYS: Readonly<Record<DrawerShortcutGroupId, GroupTitleKey>> = {
  global: "nav.shortcutsGroupGlobal",
  "tabs-split": "tabs.shortcutsGroupTitle",
  daily: "nav.shortcutsGroupDaily",
  editor: "nav.shortcutsGroupEditor",
  inbox: "nav.shortcutsGroupInbox",
  review: "nav.shortcutsGroupReview",
  tasks: "nav.shortcutsGroupTasks",
  library: "nav.shortcutsGroupLibrary",
};

function resolveDrawerGroup(spec: WorkspaceShortcutSpec): DrawerShortcutGroupId {
  if (spec.settingsCategory === "editor" || spec.settingsCategory === "outliner") return "editor";
  if (spec.settingsCategory === "review") return "review";
  return spec.surfaceGroup;
}

function buildShortcutGroups(
  t: ReturnType<typeof useInkadeTranslation>["t"],
): ReadonlyArray<{
  readonly id: DrawerShortcutGroupId;
  readonly title: string;
  readonly items: readonly { readonly id: string; readonly label: string; readonly chord: string }[];
}> {
  const byGroup = new Map<DrawerShortcutGroupId, WorkspaceShortcutSpec[]>();
  for (const group of DRAWER_GROUP_ORDER) {
    byGroup.set(group, []);
  }
  for (const spec of WORKSPACE_SHORTCUT_SPECS) {
    byGroup.get(resolveDrawerGroup(spec))?.push(spec);
  }
  return DRAWER_GROUP_ORDER.map((groupId) => ({
    id: groupId,
    title: t(DRAWER_GROUP_TITLE_KEYS[groupId]),
    items: (byGroup.get(groupId) ?? []).map((spec) => ({
      id: spec.id,
      label: t(spec.settingsLabelKey ?? spec.labelKey),
      chord: spec.chord,
    })),
  })).filter((group) => group.items.length > 0);
}

/**
 * Right-docked searchable keyboard shortcuts drawer (`?` / `⌘/`), consolidating all global,
 * editor, outliner, and review shortcuts in a single surface without occupying a Settings tab.
 */
export function GlobalShortcutsDrawer({
  open,
  onOpenChange,
}: GlobalShortcutsDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [query, setQuery] = useState("");

  const groups = useMemo(() => buildShortcutGroups(t), [t]);
  const normalizedQuery = query.trim().toLowerCase();

  const filteredGroups = useMemo(() => {
    if (!normalizedQuery) return groups;
    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            item.label.toLowerCase().includes(normalizedQuery) ||
            item.chord.toLowerCase().includes(normalizedQuery) ||
            group.title.toLowerCase().includes(normalizedQuery),
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, normalizedQuery]);

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) setQuery("");
    onOpenChange(nextOpen);
  };

  return (
    <Drawer onOpenChange={handleOpenChange} open={open} side="right">
      <DrawerPopup className="sm:max-w-[360px]" data-testid="global-shortcuts-drawer" showCloseButton side="right">
        <DrawerHeader>
          <DrawerTitle>{t("nav.shortcutsTitle")}</DrawerTitle>
          <DrawerDescription>{t("nav.shortcutsDesc")}</DrawerDescription>
        </DrawerHeader>
        <DrawerPanel className="flex flex-col gap-3 pt-2">
          <div className="shrink-0">
            <Input
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("nav.shortcutsSearchPlaceholder")}
              size="sm"
              startAddon={<SearchIcon />}
              type="text"
              value={query}
            />
          </div>
          {filteredGroups.length === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              {t("nav.shortcutsEmpty")}
            </p>
          ) : (
            <div className="flex flex-col gap-4 pb-4">
              {filteredGroups.map((group) => (
                <section className="flex flex-col gap-1.5" key={group.id}>
                  <h3 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                    {group.title}
                  </h3>
                  <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/80 bg-background">
                    {group.items.map((item) => (
                      <div
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                        key={item.id}
                      >
                        <span className="min-w-0 flex-1 truncate text-foreground">
                          {item.label}
                        </span>
                        <KbdChordGroup className="shrink-0" chord={item.chord} />
                      </div>
                    ))}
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

export const GlobalShortcutsDialog = GlobalShortcutsDrawer;
