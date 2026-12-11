import {
  type ContextPack,
  type ContextPackId,
  DEFAULT_CONTEXT_PACK_MAX_TOKENS,
  type DocumentId,
  parseTagListInput,
  type SpaceId,
  slugifyContextPackName,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  CopyButton,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  cn,
} from "@inkade/ui";
import { MoreHorizontalIcon, PencilIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";

export interface ContextPackDraft {
  readonly name: string;
  readonly slug: string;
  readonly desc: string;
  readonly maxTokens: string;
  readonly recentDays: string;
  readonly tagsText: string;
  readonly spaceIds: readonly SpaceId[];
  readonly pinnedDocIds: readonly DocumentId[];
}

export const EMPTY_CONTEXT_PACK_DRAFT: ContextPackDraft = {
  name: "",
  slug: "",
  desc: "",
  maxTokens: String(DEFAULT_CONTEXT_PACK_MAX_TOKENS),
  recentDays: "14",
  tagsText: "",
  spaceIds: [],
  pinnedDocIds: [],
};

export function draftFromContextPack(pack: ContextPack | null): ContextPackDraft {
  if (!pack) return EMPTY_CONTEXT_PACK_DRAFT;
  return {
    name: pack.name,
    slug: pack.slug,
    desc: pack.description,
    maxTokens: String(pack.maxTokens),
    recentDays: pack.rules.recentDays ? String(pack.rules.recentDays) : "",
    tagsText: (pack.rules.tags ?? []).join(", "),
    spaceIds: pack.rules.spaceIds ?? [],
    pinnedDocIds: pack.rules.pinnedDocIds ?? [],
  };
}

export function buildUpdatedPackRules(
  pack: ContextPack,
  docId: DocumentId,
  action: "pin" | "summary" | "exclude" | "restore",
) {
  const pinned = new Set(pack.rules.pinnedDocIds ?? []);
  const summaryOnly = new Set(pack.rules.summaryOnlyDocIds ?? []);
  const excluded = new Set(pack.rules.excludedDocIds ?? []);
  if (action === "pin") {
    if (pinned.has(docId)) pinned.delete(docId);
    else {
      pinned.add(docId);
      excluded.delete(docId);
    }
  } else if (action === "summary") {
    if (summaryOnly.has(docId)) summaryOnly.delete(docId);
    else {
      summaryOnly.add(docId);
      excluded.delete(docId);
    }
  } else if (action === "exclude") {
    excluded.add(docId);
    pinned.delete(docId);
    summaryOnly.delete(docId);
  } else {
    excluded.delete(docId);
  }
  return {
    ...pack.rules,
    pinnedDocIds: [...pinned],
    summaryOnlyDocIds: [...summaryOnly],
    excludedDocIds: [...excluded],
  };
}

export function buildSavePackPayload(editingPack: ContextPack | null, draft: ContextPackDraft) {
  const budget = Number.parseInt(draft.maxTokens, 10);
  const safeBudget = Number.isFinite(budget)
    ? Math.max(500, Math.min(200_000, budget))
    : DEFAULT_CONTEXT_PACK_MAX_TOKENS;
  const recentNum = Number.parseInt(draft.recentDays, 10);
  const parsedTags = parseTagListInput(draft.tagsText);
  const slugVal = (draft.slug.trim() || slugifyContextPackName(draft.name)).trim();
  const rules = {
    ...(draft.spaceIds.length > 0 ? { spaceIds: [...draft.spaceIds] } : {}),
    ...(draft.pinnedDocIds.length > 0 ? { pinnedDocIds: [...draft.pinnedDocIds] } : {}),
    ...(editingPack?.rules.summaryOnlyDocIds?.length
      ? { summaryOnlyDocIds: [...editingPack.rules.summaryOnlyDocIds] }
      : {}),
    ...(editingPack?.rules.excludedDocIds?.length
      ? { excludedDocIds: [...editingPack.rules.excludedDocIds] }
      : {}),
    ...(parsedTags.length > 0 ? { tags: parsedTags } : {}),
    recentDays: Number.isFinite(recentNum) && recentNum > 0 ? recentNum : null,
    excludeSystem: true,
  };
  return {
    name: draft.name.trim(),
    slug: slugVal,
    description: draft.desc.trim(),
    maxTokens: safeBudget,
    rules,
  };
}

export function ContextPackList({
  packs,
  selectedPackSlug,
  isAdmin,
  onSelectPack,
  onEditPack,
  onDeletePack,
}: {
  readonly packs: readonly ContextPack[];
  readonly selectedPackSlug: string | undefined;
  readonly isAdmin: boolean;
  readonly onSelectPack: (slug: string) => void;
  readonly onEditPack: (pack: ContextPack) => void;
  readonly onDeletePack: (packId: ContextPackId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [pendingDeletePack, setPendingDeletePack] = useState<ContextPack | null>(null);

  return (
    <>
      {packs.map((pack) => {
        const active = selectedPackSlug === pack.slug;
        const uri = `inkade://pack/${pack.slug}`;
        return (
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors sm:px-5",
              active ? "bg-primary/[0.04]" : "hover:bg-accent/25",
            )}
            key={pack.id}
          >
            <button
              aria-pressed={active}
              className="min-w-0 flex-1 cursor-pointer text-left"
              onClick={() => onSelectPack(pack.slug)}
              type="button"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-medium text-foreground">{pack.name}</span>
                <code className="truncate font-mono text-[11px] text-muted-foreground">{uri}</code>
                <Badge size="sm" variant={active ? "default" : "secondary"}>
                  {t("connect.packTokensShort", { count: pack.maxTokens.toLocaleString() })}
                </Badge>
              </div>
              {pack.description ? (
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{pack.description}</p>
              ) : null}
            </button>

            <div className="flex shrink-0 items-center gap-1.5">
              <CopyButton
                copiedLabel={t("connect.copiedUriToast", { uri })}
                label={t("connect.copyUriBtn")}
                size="xs"
                value={uri}
                variant="outline"
              />
              {isAdmin ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        aria-label={t("common.moreActions")}
                        size="icon-xs"
                        title={t("common.moreActions")}
                        variant="ghost"
                      />
                    }
                  >
                    <MoreHorizontalIcon />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuItem onClick={() => onEditPack(pack)}>
                      <PencilIcon />
                      <span>{t("connect.editPackBtn")}</span>
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem onClick={() => setPendingDeletePack(pack)} variant="destructive">
                      <TrashIcon />
                      <span>{t("connect.deletePackBtn")}</span>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          </div>
        );
      })}
      <ConfirmActionDialog
        confirmLabel={t("connect.deletePackBtn")}
        description={t("settings.contextPackDeleteConfirmDesc", {
          name: pendingDeletePack?.name ?? "",
        })}
        destructive
        onConfirm={() => {
          if (!pendingDeletePack) return;
          onDeletePack(pendingDeletePack.id);
          setPendingDeletePack(null);
        }}
        onOpenChange={(open) => {
          if (!open) setPendingDeletePack(null);
        }}
        open={pendingDeletePack !== null}
        testId="context-pack-delete-confirm"
        title={t("settings.contextPackDeleteConfirmTitle")}
      />
    </>
  );
}
