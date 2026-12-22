import { useInkadeTranslation } from "@inkade/i18n";
import type { TagChipsInputHandle } from "@inkade/ui/composites";
import { Badge, Button, Card } from "@inkade/ui/primitives";
import { RefreshIcon } from "@inkade/ui/icons";
import { useMemo, type RefObject } from "react";
import type { TabUiTriggerMessageType } from "../../shared/runtime-protocol.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { derivePopupClipViewModel } from "./derivePopupClipViewModel.ts";
import { PopupClipCoreFields } from "./PopupClipCoreFields.tsx";
import { PopupClipPreviewHeader } from "./PopupClipPreviewHeader.tsx";
import {
  PopupClipSubmitFooter,
  type ExistingClipCompareInfo,
} from "./PopupClipSubmitFooter.tsx";
import { PopupDetailsDisclosure } from "./PopupDetailsDisclosure.tsx";

export interface PopupClipFormProps {
  readonly isConfigured: boolean;
  readonly draftRestored: boolean;
  readonly tagsInputRef: RefObject<TagChipsInputHandle | null>;
  readonly pendingReplaceKind?: "template" | "reextract" | null | undefined;
  readonly onKeepEdits?: (() => void) | undefined;
  readonly onConfirmReplace?: (() => void) | undefined;
  readonly onRequestReextract?: (() => void) | undefined;
  readonly onMarkEdited: () => void;
  readonly onTriggerTabUi: (messageType: TabUiTriggerMessageType) => void;
  readonly onSelectTemplate: (templateId: string) => void;
  readonly onRunAiEnrich: () => void;
  readonly onClipPage: (action: "create-new" | "update-body" | "update-meta") => void;
}

/**
 * 1-key clip surface: the popup opens on title + domain + Space + quick note + primary button,
 * while template, tags, AI enrichment, body tabs, and advanced switches stay inside
 * {@link PopupDetailsDisclosure}.
 */
export function PopupClipForm({
  isConfigured,
  draftRestored,
  tagsInputRef,
  pendingReplaceKind = null,
  onKeepEdits,
  onConfirmReplace,
  onRequestReextract,
  onMarkEdited,
  onTriggerTabUi,
  onSelectTemplate,
  onRunAiEnrich,
  onClipPage,
}: PopupClipFormProps) {
  const { t } = useInkadeTranslation();
  const {
    extraction,
    existingLookup,
    title,
    tagsList,
    bodyOverride,
    bodyEditedManually,
    clipMode,
    mirrorImages,
    saveSnapshot,
    appendToDaily,
    templates,
    selectedTemplateId,
    autoMatchedTemplateId,
    showAdvanced,
    submittingClip,
    setField,
  } = usePopupStore();

  const extracted = extraction.status === "ready" ? extraction.article : null;
  const vm = useMemo(
    () =>
      extracted
        ? derivePopupClipViewModel(
            {
              clipMode,
              extracted,
              templates,
              selectedTemplateId,
              autoMatchedTemplateId,
              mirrorImages,
              saveSnapshot,
              appendToDaily,
            },
            t,
          )
        : null,
    [
      appendToDaily,
      autoMatchedTemplateId,
      clipMode,
      extracted,
      mirrorImages,
      saveSnapshot,
      selectedTemplateId,
      t,
      templates,
    ],
  );

  const compareInfo: ExistingClipCompareInfo | null = useMemo(() => {
    const existingDoc = existingLookup?.found ? existingLookup.document : null;
    if (!existingDoc || !extracted) return null;
    const newBody = bodyEditedManually && bodyOverride.trim() ? bodyOverride : extracted.markdown;
    const oldBodyLen =
      typeof (existingDoc as { readonly contentMarkdown?: unknown }).contentMarkdown === "string"
        ? (existingDoc as { readonly contentMarkdown: string }).contentMarkdown.length
        : 0;
    return {
      oldTitle: existingDoc.title,
      oldTagsCount: existingDoc.tags.length,
      oldBodyLength: oldBodyLen,
      newTitle: title.trim() || extracted.title,
      newTagsCount: tagsList.length,
      newBodyLength: newBody.length,
    };
  }, [bodyEditedManually, bodyOverride, existingLookup, extracted, tagsList.length, title]);

  if (!extracted || !vm) return null;

  return (
    <Card className="gap-2.5 rounded-lg px-3 py-3">
      <PopupClipPreviewHeader
        adapterName={vm.adapterName}
        metaSummary={vm.metaSummary}
        onTriggerTabUi={onTriggerTabUi}
        pageUrl={extracted.url}
      />

      {draftRestored ? (
        <div className="flex items-center justify-between gap-2">
          <Badge size="sm" variant="secondary">
            {t("clipper.receiptDraftLocal")}
          </Badge>
          {onRequestReextract ? (
            <Button onClick={onRequestReextract} size="xs" type="button" variant="ghost">
              <RefreshIcon className="size-3" />
              <span>{t("clipper.popupReextractBtn")}</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {pendingReplaceKind ? (
        <div
          className="flex flex-col gap-1.5 rounded-md border border-warning/40 bg-warning/10 p-2 text-[11px]"
          data-testid="popup-replace-conflict-bar"
        >
          <strong className="font-semibold text-foreground">
            {t("clipper.popupReplaceConflictTitle")}
          </strong>
          <span className="text-muted-foreground">{t("clipper.popupReplaceConflictDesc")}</span>
          <div className="flex items-center justify-end gap-1.5">
            <Button onClick={onKeepEdits} size="xs" type="button" variant="outline">
              {t("clipper.popupReplaceKeepEditsBtn")}
            </Button>
            <Button onClick={onConfirmReplace} size="xs" type="button" variant="default">
              {t("clipper.popupReplaceApplyNewBtn")}
            </Button>
          </div>
        </div>
      ) : null}

      <PopupClipCoreFields onMarkEdited={onMarkEdited} />

      <PopupDetailsDisclosure
        vm={vm}
        extracted={extracted}
        showDetails={showAdvanced}
        onToggleDetails={() => setField("showAdvanced", !showAdvanced)}
        draftRestored={draftRestored}
        tagsInputRef={tagsInputRef}
        onMarkEdited={onMarkEdited}
        onSelectTemplate={onSelectTemplate}
        onRunAiEnrich={onRunAiEnrich}
        onClipPage={onClipPage}
      />

      {clipMode === "server-ingest" ? (
        <p className="m-0 text-[10.5px] leading-snug text-muted-foreground">
          {t("clipper.popupServerIngestBoundaryNote")}
        </p>
      ) : null}

      <PopupClipSubmitFooter
        compareInfo={compareInfo}
        existingFound={Boolean(existingLookup?.found)}
        isConfigured={isConfigured}
        onClipPage={onClipPage}
        submittingClip={submittingClip}
      />
    </Card>
  );
}
