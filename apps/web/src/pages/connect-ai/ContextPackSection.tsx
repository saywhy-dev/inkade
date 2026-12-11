import {
  formatContextPackEntityKey,
  type ContextPack,
  type DocumentSummary,
  type EntityRef,
  type ProjectRecord,
  type Space,
  type TaskRecord,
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
import {
  Button,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  SettingsGroup,
} from "@inkade/ui";
import { PlusSquareIcon } from "@inkade/ui/icons";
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
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly tasks?: readonly TaskRecord[] | undefined;
  readonly docs: readonly DocumentSummary[];
  readonly isAdmin: boolean;
}

interface ContextPackEditorState {
  readonly open: boolean;
  readonly editingPack: ContextPack | null;
  readonly draft: ContextPackDraft;
}

function useContextPackMutations(onSaved: (slug: string) => void) {
  const { t } = useInkadeTranslation();
  const createPackMutation = useCreateContextPackMutation({
    onSuccess: (created) => {
      onSaved(created.slug);
      inkadeNotifier.success(t("connect.packSavedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("connect.packSaveFailedToast"), err),
  });
  const updatePackMutation = useUpdateContextPackMutation({
    onSuccess: (updated) => {
      onSaved(updated.slug);
      inkadeNotifier.success(t("connect.packSavedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("connect.packSaveFailedToast"), err),
  });
  const deletePackMutation = useDeleteContextPackMutation({
    onSuccess: () => inkadeNotifier.success(t("connect.packDeletedToast")),
    onError: (err) => inkadeNotifier.error(t("connect.packDeleteFailedToast"), err),
  });
  return { createPackMutation, updatePackMutation, deletePackMutation };
}

function toggleListId<T>(list: readonly T[], value: T): readonly T[] {
  return list.includes(value) ? list.filter((id) => id !== value) : [...list, value];
}

function toggleEntityRefList(
  list: readonly EntityRef[],
  target: EntityRef,
): readonly EntityRef[] {
  const key = formatContextPackEntityKey(target);
  const exists = list.some((item) => formatContextPackEntityKey(item) === key);
  return exists
    ? list.filter((item) => formatContextPackEntityKey(item) !== key)
    : [...list, target];
}

function ContextPackDialog({
  editorState,
  docs,
  spaces,
  projects,
  tasks,
  saving,
  onOpenChange,
  onPatchDraft,
  onSubmit,
}: {
  readonly editorState: ContextPackEditorState;
  readonly docs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectRecord[];
  readonly tasks: readonly TaskRecord[];
  readonly saving: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPatchDraft: (patch: Partial<ContextPackDraft>) => void;
  readonly onSubmit: (e: React.FormEvent) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { draft } = editorState;
  return (
    <Dialog onOpenChange={onOpenChange} open={editorState.open}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {editorState.editingPack ? t("connect.editPackBtn") : t("connect.newPackBtn")}
          </DialogTitle>
          <DialogDescription>{t("connect.packsDesc")}</DialogDescription>
        </DialogHeader>
        <ContextPackEditorForm
          docs={docs}
          onCancel={() => onOpenChange(false)}
          onChangeDesc={(desc) => onPatchDraft({ desc })}
          onChangeMaxTokens={(maxTokens) => onPatchDraft({ maxTokens })}
          onChangeName={(name) =>
            onPatchDraft({
              name,
              slug:
                !editorState.editingPack && !draft.slug ? slugifyContextPackName(name) : draft.slug,
            })
          }
          onChangeRecentDays={(recentDays) => onPatchDraft({ recentDays })}
          onChangeSlug={(slug) => onPatchDraft({ slug })}
          onChangeTagsText={(tagsText) => onPatchDraft({ tagsText })}
          onSubmit={onSubmit}
          onToggleEntityType={(entityType) =>
            onPatchDraft({ entityTypes: toggleListId(draft.entityTypes, entityType) })
          }
          onToggleLinkHops={(includeLinkHops) => onPatchDraft({ includeLinkHops })}
          onToggleOpenTasks={(includeOpenTasks) => onPatchDraft({ includeOpenTasks })}
          onTogglePinnedEntity={(target) =>
            onPatchDraft({ pinnedEntities: toggleEntityRefList(draft.pinnedEntities, target) })
          }
          onToggleProject={(projectId) =>
            onPatchDraft({ projectIds: toggleListId(draft.projectIds, projectId) })
          }
          onToggleRecentComments={(includeRecentComments) =>
            onPatchDraft({ includeRecentComments })
          }
          onToggleSpace={(spaceId) =>
            onPatchDraft({ spaceIds: toggleListId(draft.spaceIds, spaceId) })
          }
          onToggleTrustTier={(tier) =>
            onPatchDraft({ allowedTrustTiers: toggleListId(draft.allowedTrustTiers, tier) })
          }
          packAllowedTrustTiers={draft.allowedTrustTiers}
          packDesc={draft.desc}
          packEntityTypes={draft.entityTypes}
          packIncludeLinkHops={draft.includeLinkHops}
          packIncludeOpenTasks={draft.includeOpenTasks}
          packIncludeRecentComments={draft.includeRecentComments}
          packMaxTokens={draft.maxTokens}
          packName={draft.name}
          packPinnedEntities={draft.pinnedEntities}
          packProjectIds={draft.projectIds}
          packRecentDays={draft.recentDays}
          packSlug={draft.slug}
          packSpaceIds={draft.spaceIds}
          packTagsText={draft.tagsText}
          projects={projects}
          saving={saving}
          spaces={spaces}
          tasks={tasks}
        />
      </DialogPopup>
    </Dialog>
  );
}

export function ContextPackSection({
  spaces,
  projects = [],
  tasks = [],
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
  const { createPackMutation, updatePackMutation, deletePackMutation } = useContextPackMutations(
    (slug) => {
      setEditorState((prev) => ({ ...prev, open: false }));
      setSelectedPackSlug(slug);
    },
  );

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

  return (
    <>
      <SettingsGroup
        action={
          isAdmin ? (
            <Button
              onClick={() =>
                setEditorState({ open: true, editingPack: null, draft: EMPTY_CONTEXT_PACK_DRAFT })
              }
              size="sm"
              variant="outline"
            >
              <PlusSquareIcon className="size-3.5" />
              <span>{t("connect.newPackBtn")}</span>
            </Button>
          ) : null
        }
        description={t("connect.packsDesc")}
        title={t("connect.tabs.contextPacks")}
      >
        {packs.length === 0 ? (
          <div className="px-4 py-3.5 text-xs text-muted-foreground sm:px-5">
            {t("connect.packEmptyList")}
          </div>
        ) : (
          <>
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
            <div className="px-4 py-3.5 sm:px-5">
              <ContextPackPreviewPanel
                data={renderedPackQuery.data}
                isAdmin={isAdmin}
                isFetching={renderedPackQuery.isFetching}
                onToggleEntityMode={(pack, target, action) =>
                  updatePackMutation.mutate({
                    packId: pack.id,
                    input: { rules: buildUpdatedPackRules(pack, target, action) },
                  })
                }
              />
            </div>
          </>
        )}
      </SettingsGroup>

      <ContextPackDialog
        docs={docs}
        editorState={editorState}
        onOpenChange={(open) => setEditorState((prev) => ({ ...prev, open }))}
        onPatchDraft={patchDraft}
        onSubmit={handleSavePack}
        projects={projects}
        saving={createPackMutation.isPending || updatePackMutation.isPending}
        spaces={spaces}
        tasks={tasks}
      />
    </>
  );
}
