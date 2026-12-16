import { useInkadeTranslation } from "@inkade/i18n";
import type { TagChipsInputHandle } from "@inkade/ui/composites";
import { Card } from "@inkade/ui/primitives";
import { useMemo, type RefObject } from "react";
import type { TabUiTriggerMessageType } from "../../shared/runtime-protocol.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { derivePopupClipViewModel } from "./derivePopupClipViewModel.ts";
import { PopupClipCoreFields } from "./PopupClipCoreFields.tsx";
import { PopupClipPreviewHeader } from "./PopupClipPreviewHeader.tsx";
import { PopupClipSubmitFooter } from "./PopupClipSubmitFooter.tsx";
import { PopupDetailsDisclosure } from "./PopupDetailsDisclosure.tsx";

export interface PopupClipFormProps {
  readonly isConfigured: boolean;
  readonly draftRestored: boolean;
  readonly tagsInputRef: RefObject<TagChipsInputHandle | null>;
  readonly onMarkEdited: () => void;
  readonly onTriggerTabUi: (messageType: TabUiTriggerMessageType) => void;
  readonly onSelectTemplate: (templateId: string) => void;
  readonly onRunAiEnrich: () => void;
  readonly onClipPage: (action: "create-new" | "update-body" | "update-meta") => void;
}

/**
 * 1-key clip surface: the popup opens on title + Space + the primary clip button, and every
 * other control (template, tags, AI enrichment, body tabs, advanced switches) lives inside
 * {@link PopupDetailsDisclosure}, one tap away with nothing removed.
 */
export function PopupClipForm({
  isConfigured,
  draftRestored,
  tagsInputRef,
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

  if (!extracted || !vm) return null;

  return (
    <Card className="gap-2.5 rounded-lg px-3 py-3">
      <PopupClipPreviewHeader
        adapterName={vm.adapterName}
        metaSummary={vm.metaSummary}
        onTriggerTabUi={onTriggerTabUi}
        pageUrl={extracted.url}
      />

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

      <PopupClipSubmitFooter
        existingFound={Boolean(existingLookup?.found)}
        isConfigured={isConfigured}
        onClipPage={onClipPage}
        submittingClip={submittingClip}
      />
    </Card>
  );
}
