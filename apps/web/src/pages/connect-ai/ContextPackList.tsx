import {
  type ContentTrustTier,
  type ContextPack,
  type ContextPackId,
  DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS,
  DEFAULT_CONTEXT_PACK_MAX_TOKENS,
  type EntityRef,
  type EntityType,
  formatContextPackEntityKey,
  parseTagListInput,
  type ProjectId,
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
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";

export interface ContextPackDraft {
  readonly name: string;
  readonly slug: string;
  readonly desc: string;
  readonly maxTokens: string;
  readonly recentDays: string;
  readonly tagsText: string;
  readonly spaceIds: readonly SpaceId[];
  readonly projectIds: readonly ProjectId[];
  readonly entityTypes: readonly EntityType[];
  readonly pinnedEntities: readonly EntityRef[];
  readonly includeLinkHops: 0 | 1;
  readonly allowedTrustTiers: readonly ContentTrustTier[];
  readonly includeOpenTasks: boolean;
  readonly includeRecentComments: boolean;
}

export const EMPTY_CONTEXT_PACK_DRAFT: ContextPackDraft = {
  name: "",
  slug: "",
  desc: "",
  maxTokens: String(DEFAULT_CONTEXT_PACK_MAX_TOKENS),
  recentDays: "14",
  tagsText: "",
  spaceIds: [],
  projectIds: [],
  entityTypes: [],
  pinnedEntities: [],
  includeLinkHops: 0,
  allowedTrustTiers: [...DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS],
  includeOpenTasks: false,
  includeRecentComments: false,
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
    projectIds: pack.rules.projectIds ?? [],
    entityTypes: pack.rules.entityTypes ?? [],
    pinnedEntities: pack.rules.pinnedEntities ?? [],
    includeLinkHops: pack.rules.includeLinkHops ?? 0,
    allowedTrustTiers:
      pack.rules.allowedTrustTiers ?? [...DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS],
    includeOpenTasks: pack.rules.includeOpenTasks ?? false,
    includeRecentComments: pack.rules.includeRecentComments ?? false,
  };
}

function toggleEntityRefMap(
  refs: readonly EntityRef[] | undefined,
): Map<string, EntityRef> {
  const map = new Map<string, EntityRef>();
  for (const ref of refs ?? []) {
    map.set(formatContextPackEntityKey(ref), ref);
  }
  return map;
}

export function buildUpdatedPackRules(
  pack: ContextPack,
  target: EntityRef,
  action: "pin" | "summary" | "exclude" | "restore",
) {
  const key = formatContextPackEntityKey(target);
  const pinned = toggleEntityRefMap(pack.rules.pinnedEntities);
  const summaryOnly = toggleEntityRefMap(pack.rules.summaryOnlyEntities);
  const excluded = toggleEntityRefMap(pack.rules.excludedEntities);
  if (action === "pin") {
    if (pinned.has(key)) pinned.delete(key);
    else {
      pinned.set(key, target);
      excluded.delete(key);
    }
  } else if (action === "summary") {
    if (summaryOnly.has(key)) summaryOnly.delete(key);
    else {
      summaryOnly.set(key, target);
      excluded.delete(key);
    }
  } else if (action === "exclude") {
    excluded.set(key, target);
    pinned.delete(key);
    summaryOnly.delete(key);
  } else {
    excluded.delete(key);
  }
  return {
    ...pack.rules,
    pinnedEntities: [...pinned.values()],
    summaryOnlyEntities: [...summaryOnly.values()],
    excludedEntities: [...excluded.values()],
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
    ...(draft.projectIds.length > 0 ? { projectIds: [...draft.projectIds] } : {}),
    ...(draft.entityTypes.length > 0 ? { entityTypes: [...draft.entityTypes] } : {}),
    pinnedEntities: [...draft.pinnedEntities],
    summaryOnlyEntities: [...(editingPack?.rules.summaryOnlyEntities ?? [])],
    excludedEntities: [...(editingPack?.rules.excludedEntities ?? [])],
    ...(parsedTags.length > 0 ? { tags: parsedTags } : {}),
    recentDays: Number.isFinite(recentNum) && recentNum > 0 ? recentNum : null,
    includeLinkHops: draft.includeLinkHops,
    allowedTrustTiers: [...draft.allowedTrustTiers],
    includeOpenTasks: draft.includeOpenTasks,
    includeRecentComments: draft.includeRecentComments,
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
  deletePending = false,
  onSelectPack,
  onEditPack,
  onDeletePack,
}: {
  readonly packs: readonly ContextPack[];
  readonly selectedPackSlug: string | undefined;
  readonly isAdmin: boolean;
  readonly deletePending?: boolean | undefined;
  readonly onSelectPack: (slug: string) => void;
  readonly onEditPack: (pack: ContextPack) => void;
  readonly onDeletePack: (packId: ContextPackId) => Promise<unknown> | void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const deleteConfirm = usePendingConfirm<ContextPack>((pack) => onDeletePack(pack.id), {
    externalPending: deletePending,
  });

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
                <Badge size="sm" variant={active ? "info" : "secondary"}>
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
                        disabled={deleteConfirm.pending}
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
                    <MenuItem
                      disabled={deleteConfirm.pending}
                      onClick={() => deleteConfirm.requestOpen(pack)}
                      variant="destructive"
                    >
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
          name: deleteConfirm.target?.name ?? "",
        })}
        destructive
        onConfirm={deleteConfirm.confirm}
        onOpenChange={deleteConfirm.handleOpenChange}
        open={deleteConfirm.open}
        pending={deleteConfirm.pending}
        testId="context-pack-delete-confirm"
        title={t("settings.contextPackDeleteConfirmTitle")}
      />
    </>
  );
}
