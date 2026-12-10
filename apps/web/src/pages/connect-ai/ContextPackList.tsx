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
import { Button, cn, ConfirmActionDialog } from "@inkade/ui";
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
    <div className="flex flex-col gap-2.5 lg:col-span-2">
      {packs.map((pack) => {
        const active = selectedPackSlug === pack.slug;
        const uri = `inkade://pack/${pack.slug}`;
        return (
          <div
            className={cn(
              "flex flex-col gap-2.5 rounded-xl border p-3.5 transition-[border-color,background-color,box-shadow] duration-[var(--duration-micro)]",
              active
                ? "border-primary bg-primary/[0.06] ring-1 ring-primary/25"
                : "border-border/80 bg-background/70 hover:border-foreground/20 hover:bg-background",
            )}
            key={pack.id}
          >
            <div className="flex items-start justify-between gap-2">
              <button
                className="min-w-0 flex-1 cursor-pointer text-left"
                onClick={() => onSelectPack(pack.slug)}
                type="button"
              >
                <div className="truncate text-[13px] font-semibold text-foreground">{pack.name}</div>
                <div className="truncate font-mono text-[11px] text-muted-foreground">{uri}</div>
              </button>
              <span
                className={cn(
                  "shrink-0 font-mono text-[11px] tabular-nums",
                  active ? "font-medium text-primary" : "text-muted-foreground",
                )}
              >
                {t("connect.packTokensShort", { count: pack.maxTokens.toLocaleString() })}
              </span>
            </div>
            {pack.description ? (
              <p className="text-xs leading-relaxed text-muted-foreground">{pack.description}</p>
            ) : null}
            {isAdmin ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <Button onClick={() => onEditPack(pack)} size="xs" type="button" variant="outline">
                  {t("connect.editPackBtn")}
                </Button>
                <Button
                  onClick={() => setPendingDeletePack(pack)}
                  size="xs"
                  type="button"
                  variant="destructive-outline"
                >
                  {t("connect.deletePackBtn")}
                </Button>
              </div>
            ) : null}
          </div>
        );
      })}
      <ConfirmActionDialog
        confirmLabel={t("connect.deletePackBtn")}
        description={t("settings.contextPackDeleteConfirmDesc", { name: pendingDeletePack?.name ?? "" })}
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
    </div>
  );
}
