import { useInkadeTranslation } from "@inkade/i18n";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  KbdChordGroup,
} from "@inkade/ui";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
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

const SURFACE_GROUP_ORDER: readonly ShortcutSurfaceGroup[] = [
  "global",
  "tabs-split",
  "daily",
  "inbox",
  "tasks",
  "library",
];

type GroupTitleKey =
  | "nav.shortcutsGroupGlobal"
  | "tabs.shortcutsGroupTitle"
  | "nav.shortcutsGroupDaily"
  | "nav.shortcutsGroupInbox"
  | "nav.shortcutsGroupTasks"
  | "nav.shortcutsGroupLibrary";

const SURFACE_GROUP_TITLE_KEYS: Readonly<Record<ShortcutSurfaceGroup, GroupTitleKey>> = {
  global: "nav.shortcutsGroupGlobal",
  "tabs-split": "tabs.shortcutsGroupTitle",
  daily: "nav.shortcutsGroupDaily",
  inbox: "nav.shortcutsGroupInbox",
  tasks: "nav.shortcutsGroupTasks",
  library: "nav.shortcutsGroupLibrary",
};

const HIDDEN_MODAL_SHORTCUT_IDS = new Set(["esc-settings", "outline-enter", "outline-tab", "outline-shift-tab", "outline-slash", "outline-wikilink", "editor-toggle", "editor-save", "review-next", "review-prev", "review-accept", "review-reject", "review-rollback"]);

function buildShortcutGroups(
  t: ReturnType<typeof useInkadeTranslation>["t"],
): ReadonlyArray<{
  readonly id: ShortcutSurfaceGroup;
  readonly title: string;
  readonly items: readonly { readonly id: string; readonly label: string; readonly chord: string }[];
}> {
  const byGroup = new Map<ShortcutSurfaceGroup, WorkspaceShortcutSpec[]>();
  for (const group of SURFACE_GROUP_ORDER) {
    byGroup.set(group, []);
  }
  for (const spec of WORKSPACE_SHORTCUT_SPECS) {
    if (HIDDEN_MODAL_SHORTCUT_IDS.has(spec.id)) continue;
    byGroup.get(spec.surfaceGroup)?.push(spec);
  }
  return SURFACE_GROUP_ORDER.map((groupId) => ({
    id: groupId,
    title: t(SURFACE_GROUP_TITLE_KEYS[groupId]),
    items: (byGroup.get(groupId) ?? []).map((spec) => ({
      id: spec.id,
      label: t(spec.labelKey),
      chord: spec.chord,
    })),
  })).filter((group) => group.items.length > 0);
}

export function GlobalShortcutsDialog({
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
    if (!nextOpen) {
      setQuery("");
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("nav.shortcutsTitle")}</DialogTitle>
          <DialogDescription>{t("nav.shortcutsDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          <Input
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("nav.shortcutsSearchPlaceholder")}
            size="sm"
            startAddon={<MagnifierIcon />}
            type="text"
            value={query}
          />
          {filteredGroups.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {t("nav.shortcutsEmpty")}
            </p>
          ) : (
            <div className="grid max-h-[60vh] grid-cols-1 gap-4 overflow-y-auto pr-1 [scrollbar-gutter:stable] sm:grid-cols-2">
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
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
