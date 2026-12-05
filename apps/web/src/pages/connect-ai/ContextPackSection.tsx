import {
  type ContextPack,
  DEFAULT_CONTEXT_PACK_MAX_TOKENS,
  type DocumentId,
  type DocumentSummary,
  type Space,
  type SpaceId,
  slugifyContextPackName,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateContextPackMutation,
  useDeleteContextPackMutation,
  useInkadeContextPack,
  useInkadeContextPacks,
  useUpdateContextPackMutation,
} from "@inkade/sdk/react";
import { Badge, Button, CopyButton, HoldConfirmButton, Textarea, cn } from "@inkade/ui";
import { AddSquareIcon } from "@solar-icons/react/linear/add-square";
import { LayersIcon } from "@solar-icons/react/linear/layers";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";
import { ContextPackEditorForm } from "./ContextPackEditorForm.tsx";

export interface ContextPackSectionProps {
  readonly spaces: readonly Space[];
  readonly docs: readonly DocumentSummary[];
  readonly isAdmin: boolean;
}

export function ContextPackSection({
  spaces,
  docs,
  isAdmin,
}: ContextPackSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const packsQuery = useInkadeContextPacks();
  const packs = useMemo(() => packsQuery.data ?? [], [packsQuery.data]);

  const [selectedPackSlug, setSelectedPackSlug] = useState<string | undefined>(undefined);
  const [packEditorOpen, setPackEditorOpen] = useState(false);
  const [editingPack, setEditingPack] = useState<ContextPack | null>(null);
  const [packName, setPackName] = useState("");
  const [packSlug, setPackSlug] = useState("");
  const [packDesc, setPackDesc] = useState("");
  const [packMaxTokens, setPackMaxTokens] = useState(String(DEFAULT_CONTEXT_PACK_MAX_TOKENS));
  const [packRecentDays, setPackRecentDays] = useState("14");
  const [packTagsText, setPackTagsText] = useState("");
  const [packSpaceIds, setPackSpaceIds] = useState<readonly SpaceId[]>([]);
  const [packPinnedDocIds, setPackPinnedDocIds] = useState<readonly DocumentId[]>([]);

  useEffect(() => {
    if (!selectedPackSlug && packs.length > 0) {
      setSelectedPackSlug(packs[0]?.slug);
    } else if (
      selectedPackSlug &&
      packs.length > 0 &&
      !packs.some((p) => p.slug === selectedPackSlug)
    ) {
      setSelectedPackSlug(packs[0]?.slug);
    }
  }, [packs, selectedPackSlug]);

  const renderedPackQuery = useInkadeContextPack(selectedPackSlug);

  const openCreatePack = () => {
    setEditingPack(null);
    setPackName("");
    setPackSlug("");
    setPackDesc("");
    setPackMaxTokens(String(DEFAULT_CONTEXT_PACK_MAX_TOKENS));
    setPackRecentDays("14");
    setPackTagsText("");
    setPackSpaceIds([]);
    setPackPinnedDocIds([]);
    setPackEditorOpen(true);
  };

  const openEditPack = (pack: ContextPack) => {
    setEditingPack(pack);
    setPackName(pack.name);
    setPackSlug(pack.slug);
    setPackDesc(pack.description);
    setPackMaxTokens(String(pack.maxTokens));
    setPackRecentDays(pack.rules.recentDays ? String(pack.rules.recentDays) : "");
    setPackTagsText((pack.rules.tags ?? []).join(", "));
    setPackSpaceIds(pack.rules.spaceIds ?? []);
    setPackPinnedDocIds(pack.rules.pinnedDocIds ?? []);
    setPackEditorOpen(true);
  };

  const createPackMutation = useCreateContextPackMutation({
    onSuccess: (created) => {
      setPackEditorOpen(false);
      setSelectedPackSlug(created.slug);
      showSuccessToast(t("connect.packSavedToast"));
    },
    onError: (err) => showErrorToast(t("connect.packSaveFailedToast"), err),
  });

  const updatePackMutation = useUpdateContextPackMutation({
    onSuccess: (updated) => {
      setPackEditorOpen(false);
      setSelectedPackSlug(updated.slug);
      showSuccessToast(t("connect.packSavedToast"));
    },
    onError: (err) => showErrorToast(t("connect.packSaveFailedToast"), err),
  });

  const deletePackMutation = useDeleteContextPackMutation({
    onSuccess: () => {
      showSuccessToast(t("connect.packDeletedToast"));
    },
    onError: (err) => showErrorToast(t("connect.packDeleteFailedToast"), err),
  });

  const handleSavePack = (e: React.FormEvent) => {
    e.preventDefault();
    const budget = Number.parseInt(packMaxTokens, 10);
    const safeBudget = Number.isFinite(budget)
      ? Math.max(500, Math.min(200_000, budget))
      : DEFAULT_CONTEXT_PACK_MAX_TOKENS;
    const recentNum = Number.parseInt(packRecentDays, 10);
    const parsedTags = packTagsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const slugVal = (packSlug.trim() || slugifyContextPackName(packName)).trim();

    const rules = {
      ...(packSpaceIds.length > 0 ? { spaceIds: [...packSpaceIds] } : {}),
      ...(packPinnedDocIds.length > 0 ? { pinnedDocIds: [...packPinnedDocIds] } : {}),
      ...(editingPack?.rules.summaryOnlyDocIds && editingPack.rules.summaryOnlyDocIds.length > 0
        ? { summaryOnlyDocIds: [...editingPack.rules.summaryOnlyDocIds] }
        : {}),
      ...(editingPack?.rules.excludedDocIds && editingPack.rules.excludedDocIds.length > 0
        ? { excludedDocIds: [...editingPack.rules.excludedDocIds] }
        : {}),
      ...(parsedTags.length > 0 ? { tags: parsedTags } : {}),
      recentDays: Number.isFinite(recentNum) && recentNum > 0 ? recentNum : null,
      excludeSystem: true,
    };

    if (editingPack) {
      updatePackMutation.mutate({
        packId: editingPack.id,
        input: {
          name: packName.trim(),
          slug: slugVal,
          description: packDesc.trim(),
          maxTokens: safeBudget,
          rules,
        },
      });
    } else {
      createPackMutation.mutate({
        name: packName.trim(),
        slug: slugVal,
        description: packDesc.trim(),
        maxTokens: safeBudget,
        rules,
      });
    }
  };

  const togglePackDocMode = (
    pack: ContextPack,
    docId: DocumentId,
    action: "pin" | "summary" | "exclude" | "restore",
  ): void => {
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
    updatePackMutation.mutate({
      packId: pack.id,
      input: {
        rules: {
          ...pack.rules,
          pinnedDocIds: [...pinned],
          summaryOnlyDocIds: [...summaryOnly],
          excludedDocIds: [...excluded],
        },
      },
    });
  };

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <LayersIcon className="size-4 text-primary" />
            <span>{t("connect.packsTitle")}</span>
          </h2>
          <p className="text-xs text-muted-foreground">{t("connect.packsDesc")}</p>
        </div>
        {isAdmin ? (
          <Button onClick={openCreatePack} size="sm" variant="outline">
            <AddSquareIcon className="size-3.5" />
            <span>{t("connect.newPackBtn")}</span>
          </Button>
        ) : null}
      </div>

      {packEditorOpen ? (
        <ContextPackEditorForm
          docs={docs}
          onCancel={() => setPackEditorOpen(false)}
          onChangeDesc={setPackDesc}
          onChangeMaxTokens={setPackMaxTokens}
          onChangeName={(val) => {
            setPackName(val);
            if (!editingPack && !packSlug) {
              setPackSlug(slugifyContextPackName(val));
            }
          }}
          onChangeRecentDays={setPackRecentDays}
          onChangeSlug={setPackSlug}
          onChangeTagsText={setPackTagsText}
          onSubmit={handleSavePack}
          onTogglePinnedDoc={(docId) =>
            setPackPinnedDocIds((prev) =>
              prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId],
            )
          }
          onToggleSpace={(spaceId) =>
            setPackSpaceIds((prev) =>
              prev.includes(spaceId) ? prev.filter((id) => id !== spaceId) : [...prev, spaceId],
            )
          }
          packDesc={packDesc}
          packMaxTokens={packMaxTokens}
          packName={packName}
          packPinnedDocIds={packPinnedDocIds}
          packRecentDays={packRecentDays}
          packSlug={packSlug}
          packSpaceIds={packSpaceIds}
          packTagsText={packTagsText}
          saving={createPackMutation.isPending || updatePackMutation.isPending}
          spaces={spaces}
        />
      ) : null}

      {packs.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("connect.packEmptyList")}</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-5">
          <div className="flex flex-col gap-2 lg:col-span-2">
            {packs.map((pack) => {
              const active = selectedPackSlug === pack.slug;
              const uri = `inkade://pack/${pack.slug}`;
              return (
                <div
                  className={cn(
                    "flex flex-col gap-2 rounded-lg border p-3 transition-colors duration-[var(--duration-micro)]",
                    active ? "border-primary bg-primary/5" : "border-border bg-background",
                  )}
                  key={pack.id}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      className="min-w-0 flex-1 cursor-pointer text-left"
                      onClick={() => setSelectedPackSlug(pack.slug)}
                      type="button"
                    >
                      <div className="truncate text-xs font-semibold text-foreground">
                        {pack.name}
                      </div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {uri}
                      </div>
                    </button>
                    <Badge size="sm" variant="secondary">
                      {String(pack.maxTokens)}
                    </Badge>
                  </div>
                  {pack.description ? (
                    <p className="text-[11px] text-muted-foreground">{pack.description}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CopyButton
                      copiedLabel={t("connect.copiedUriToast", { uri })}
                      label={t("connect.copyUriBtn")}
                      showLabel
                      size="xs"
                      value={uri}
                      variant="outline"
                    />
                    {isAdmin ? (
                      <>
                        <Button
                          onClick={() => openEditPack(pack)}
                          size="xs"
                          type="button"
                          variant="ghost"
                        >
                          {t("connect.editPackBtn")}
                        </Button>
                        <HoldConfirmButton
                          holdingLabel={t("connect.deletePackBtn")}
                          onConfirm={() => deletePackMutation.mutate(pack.id)}
                          size="sm"
                        >
                          {t("connect.deletePackBtn")}
                        </HoldConfirmButton>
                      </>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-col gap-3 rounded-lg border bg-background p-3.5 lg:col-span-3" data-testid="context-pack-preview">
            {renderedPackQuery.isFetching ? (
              <p className="text-xs text-muted-foreground">{t("connect.previewLoading")}</p>
            ) : renderedPackQuery.data ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-foreground tabular-nums">
                    {t("connect.previewHeading", {
                      tokens: renderedPackQuery.data.totalTokens,
                      budget: renderedPackQuery.data.budgetTokens,
                    })}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CopyButton
                      copiedLabel={t("connect.packCopiedMarkdownToast")}
                      data-testid="pack-copy-markdown-btn"
                      label={t("connect.packCopyMarkdownBtn")}
                      showLabel
                      size="xs"
                      value={renderedPackQuery.data.renderedMarkdown}
                      variant="outline"
                    />
                    <CopyButton
                      copiedLabel={t("connect.copiedUriToast", { uri: renderedPackQuery.data.uri })}
                      data-testid="pack-copy-mcp-btn"
                      label={t("connect.copyUriBtn")}
                      showLabel
                      size="xs"
                      value={renderedPackQuery.data.uri}
                      variant="ghost"
                    />
                  </div>
                </div>

                {(() => {
                  const pct = Math.min(
                    100,
                    Math.round(
                      (renderedPackQuery.data.totalTokens /
                        Math.max(1, renderedPackQuery.data.budgetTokens)) *
                        100,
                    ),
                  );
                  return (
                    <div className="flex flex-col gap-1" data-testid="context-pack-budget-meter">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn(
                            "h-full rounded-full transition-[width]",
                            pct >= 90 ? "bg-warning" : "bg-primary",
                          )}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span>{t("connect.packBudgetPercent", { percent: pct })}</span>
                        {renderedPackQuery.data.truncated ? (
                          <Badge size="sm" variant="warning">
                            {t("connect.previewTruncated", {
                              omitted: renderedPackQuery.data.omittedCount,
                            })}
                          </Badge>
                        ) : null}
                      </div>
                    </div>
                  );
                })()}

                {renderedPackQuery.data.breakdown.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("connect.previewEmptyDocs")}</p>
                ) : (
                  <>
                    <div className="flex max-h-44 flex-col divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/70 bg-muted/20 px-2.5" data-testid="context-pack-breakdown-list">
                      {(() => {
                        const activePack = renderedPackQuery.data.pack;
                        return renderedPackQuery.data.breakdown.map((entry) => {
                        const isPinned = (activePack.rules.pinnedDocIds ?? []).includes(entry.docId);
                        const isSummaryOnly = entry.status === "summary_only";
                        const isExcluded = entry.status === "excluded";
                        const isTruncated = entry.status === "truncated";
                        return (
                          <div
                            className={cn(
                              "flex flex-wrap items-center justify-between gap-2 py-1.5 text-[11px]",
                              (isExcluded || isTruncated) && "opacity-65",
                            )}
                            key={entry.docId}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              <span className="max-w-44 truncate font-medium text-foreground">
                                {entry.title}
                              </span>
                              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                                {t("connect.packTokensShort", { count: entry.tokens })}
                              </span>
                              {isPinned && (
                                <Badge size="sm" variant="default">
                                  {t("connect.previewPinnedBadge")}
                                </Badge>
                              )}
                              {isSummaryOnly && (
                                <Badge size="sm" variant="info">
                                  {t("connect.packStatusSummaryOnly")}
                                </Badge>
                              )}
                              {isTruncated && (
                                <Badge size="sm" variant="outline">
                                  {t("connect.previewTruncatedDocBadge")}
                                </Badge>
                              )}
                              {isExcluded && (
                                <Badge size="sm" variant="secondary">
                                  {t("connect.packStatusExcluded")}
                                </Badge>
                              )}
                            </div>
                            {isAdmin && (
                              <div className="flex shrink-0 items-center gap-1">
                                {!isExcluded ? (
                                  <>
                                    <button
                                      className="cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                                      onClick={() => togglePackDocMode(activePack, entry.docId, "pin")}
                                      type="button"
                                    >
                                      {isPinned ? t("connect.packUnpinDoc") : t("connect.packPinDoc")}
                                    </button>
                                    <button
                                      className="cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                                      onClick={() =>
                                        togglePackDocMode(activePack, entry.docId, "summary")
                                      }
                                      type="button"
                                    >
                                      {isSummaryOnly
                                        ? t("connect.packFullDoc")
                                        : t("connect.packSummaryOnlyDoc")}
                                    </button>
                                    <button
                                      className="cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-muted hover:text-destructive-text"
                                      onClick={() =>
                                        togglePackDocMode(activePack, entry.docId, "exclude")
                                      }
                                      type="button"
                                    >
                                      {t("connect.packExcludeDoc")}
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    className="cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-muted"
                                    onClick={() =>
                                      togglePackDocMode(activePack, entry.docId, "restore")
                                    }
                                    type="button"
                                  >
                                    {t("connect.packRestoreDoc")}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      });
                      })()}
                    </div>
                    <Textarea
                      aria-label={t("connect.packsTitle")}
                      className="min-h-56 font-mono text-xs"
                      readOnly
                      value={renderedPackQuery.data.renderedMarkdown}
                    />
                  </>
                )}
              </>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
