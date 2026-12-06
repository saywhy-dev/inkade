import {
  type ContextPack,
  type DocumentSummary,
  type Space,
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
import { Button } from "@inkade/ui";
import { LayersIcon, PlusSquareIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { ContextPackEditorForm } from "./ContextPackEditorForm.tsx";
import {
  buildSavePackPayload,
  buildUpdatedPackRules,
  ContextPackList,
  draftFromContextPack,
  EMPTY_CONTEXT_PACK_DRAFT,
  type ContextPackDraft,
} from "./ContextPackList.tsx";
import { ContextPackPreviewPanel } from "./ContextPackPreviewPanel.tsx";

export interface ContextPackSectionProps {
  readonly spaces: readonly Space[];
  readonly docs: readonly DocumentSummary[];
  readonly isAdmin: boolean;
}

interface ContextPackEditorState {
  readonly open: boolean;
  readonly editingPack: ContextPack | null;
  readonly draft: ContextPackDraft;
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
  const [editorState, setEditorState] = useState<ContextPackEditorState>({
    open: false,
    editingPack: null,
    draft: EMPTY_CONTEXT_PACK_DRAFT,
  });

  useEffect(() => {
    if (packs.length === 0) return;
    if (!selectedPackSlug || !packs.some((p) => p.slug === selectedPackSlug)) {
      setSelectedPackSlug(packs[0]?.slug);
    }
  }, [packs, selectedPackSlug]);

  const renderedPackQuery = useInkadeContextPack(selectedPackSlug);

  const createPackMutation = useCreateContextPackMutation({
    onSuccess: (created) => {
      setEditorState((prev) => ({ ...prev, open: false }));
      setSelectedPackSlug(created.slug);
      inkadeNotifier.success(t("connect.packSavedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("connect.packSaveFailedToast"), err),
  });
  const updatePackMutation = useUpdateContextPackMutation({
    onSuccess: (updated) => {
      setEditorState((prev) => ({ ...prev, open: false }));
      setSelectedPackSlug(updated.slug);
      inkadeNotifier.success(t("connect.packSavedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("connect.packSaveFailedToast"), err),
  });
  const deletePackMutation = useDeleteContextPackMutation({
    onSuccess: () => inkadeNotifier.success(t("connect.packDeletedToast")),
    onError: (err) => inkadeNotifier.error(t("connect.packDeleteFailedToast"), err),
  });

  const patchDraft = (patch: Partial<ContextPackDraft>): void => {
    setEditorState((prev) => ({ ...prev, draft: { ...prev.draft, ...patch } }));
  };

  const handleSavePack = (e: React.FormEvent): void => {
    e.preventDefault();
    const input = buildSavePackPayload(editorState.editingPack, editorState.draft);
    if (editorState.editingPack) {
      updatePackMutation.mutate({ packId: editorState.editingPack.id, input });
    } else {
      createPackMutation.mutate(input);
    }
  };

  const { draft } = editorState;
  return (
    <section className="flex flex-col gap-5 rounded-2xl border bg-card p-5 shadow-[var(--shadow-card)] sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap sm:items-center">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <LayersIcon className="size-4 shrink-0 text-muted-foreground" />
            <span>{t("connect.packsTitle")}</span>
          </h2>
          <p className="text-xs text-muted-foreground">{t("connect.packsDesc")}</p>
        </div>
        {isAdmin ? (
          <Button
            className="shrink-0"
            onClick={() =>
              setEditorState({ open: true, editingPack: null, draft: EMPTY_CONTEXT_PACK_DRAFT })
            }
            size="sm"
            variant="outline"
          >
            <PlusSquareIcon className="size-3.5" />
            <span>{t("connect.newPackBtn")}</span>
          </Button>
        ) : null}
      </div>

      {editorState.open ? (
        <ContextPackEditorForm
          docs={docs}
          onCancel={() => setEditorState((prev) => ({ ...prev, open: false }))}
          onChangeDesc={(desc) => patchDraft({ desc })}
          onChangeMaxTokens={(maxTokens) => patchDraft({ maxTokens })}
          onChangeName={(name) =>
            patchDraft({
              name,
              slug: !editorState.editingPack && !draft.slug ? slugifyContextPackName(name) : draft.slug,
            })
          }
          onChangeRecentDays={(recentDays) => patchDraft({ recentDays })}
          onChangeSlug={(slug) => patchDraft({ slug })}
          onChangeTagsText={(tagsText) => patchDraft({ tagsText })}
          onSubmit={handleSavePack}
          onTogglePinnedDoc={(docId) =>
            patchDraft({
              pinnedDocIds: draft.pinnedDocIds.includes(docId)
                ? draft.pinnedDocIds.filter((id) => id !== docId)
                : [...draft.pinnedDocIds, docId],
            })
          }
          onToggleSpace={(spaceId) =>
            patchDraft({
              spaceIds: draft.spaceIds.includes(spaceId)
                ? draft.spaceIds.filter((id) => id !== spaceId)
                : [...draft.spaceIds, spaceId],
            })
          }
          packDesc={draft.desc}
          packMaxTokens={draft.maxTokens}
          packName={draft.name}
          packPinnedDocIds={draft.pinnedDocIds}
          packRecentDays={draft.recentDays}
          packSlug={draft.slug}
          packSpaceIds={draft.spaceIds}
          packTagsText={draft.tagsText}
          saving={createPackMutation.isPending || updatePackMutation.isPending}
          spaces={spaces}
        />
      ) : null}

      {packs.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("connect.packEmptyList")}</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-5">
          <ContextPackList
            isAdmin={isAdmin}
            onDeletePack={(packId) => deletePackMutation.mutate(packId)}
            onEditPack={(pack) =>
              setEditorState({ open: true, editingPack: pack, draft: draftFromContextPack(pack) })
            }
            onSelectPack={setSelectedPackSlug}
            packs={packs}
            selectedPackSlug={selectedPackSlug}
          />
          <ContextPackPreviewPanel
            data={renderedPackQuery.data}
            isAdmin={isAdmin}
            isFetching={renderedPackQuery.isFetching}
            onToggleDocMode={(pack, docId, action) =>
              updatePackMutation.mutate({
                packId: pack.id,
                input: { rules: buildUpdatedPackRules(pack, docId, action) },
              })
            }
          />
        </div>
      )}
    </section>
  );
}
