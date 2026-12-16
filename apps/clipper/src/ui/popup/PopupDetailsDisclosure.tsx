import { useInkadeTranslation } from "@inkade/i18n";
import { ChevronDownIcon } from "@inkade/ui/icons";
import { Button, cn, GridDisclosure } from "@inkade/ui/primitives";
import React, { type RefObject } from "react";
import type { TagChipsInputHandle } from "@inkade/ui/composites";
import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import { isAiInterpreterReady } from "../../core/interpreter.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import type { PopupClipViewModel } from "./derivePopupClipViewModel.ts";
import { PopupAdvancedOptions } from "./PopupAdvancedOptions.tsx";
import { PopupAiSummarySection } from "./PopupAiSummarySection.tsx";
import { PopupClipBodyTabs } from "./PopupClipBodyTabs.tsx";
import { PopupClipMetaFields } from "./PopupClipMetaFields.tsx";

export interface PopupDetailsDisclosureProps {
  readonly vm: PopupClipViewModel;
  readonly extracted: ExtractedArticle;
  readonly showDetails: boolean;
  readonly onToggleDetails: () => void;
  readonly draftRestored: boolean;
  readonly tagsInputRef: RefObject<TagChipsInputHandle | null>;
  readonly onMarkEdited: () => void;
  readonly onSelectTemplate: (templateId: string) => void;
  readonly onRunAiEnrich: () => void;
  readonly onClipPage: (action: "create-new" | "update-body" | "update-meta") => void;
}

/**
 * One disclosure owning every non-essential control: template, tags, AI enrichment, the body
 * tabs and the advanced extraction switches. Collapsed by default so the popup opens straight
 * onto title + Space + the primary clip button, with zero capability removed.
 */
export function PopupDetailsDisclosure({
  vm,
  extracted,
  showDetails,
  onToggleDetails,
  draftRestored,
  tagsInputRef,
  onMarkEdited,
  onSelectTemplate,
  onRunAiEnrich,
  onClipPage,
}: PopupDetailsDisclosureProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const aiReady = isAiInterpreterReady(
    settings.aiProvider,
    settings.serverUrl.trim() && settings.token.trim()
      ? { serverUrl: settings.serverUrl.trim(), token: settings.token.trim() }
      : undefined,
  );
  const {
    clipMode,
    mirrorImages,
    saveSnapshot,
    appendToDaily,
    setField,
  } = usePopupStore();
  const isServerIngest = clipMode === "server-ingest";

  return (
    <>
      <Button
        aria-expanded={showDetails}
        className="h-auto w-full justify-between px-2.5 py-1.5 text-left text-[11px] font-normal text-muted-foreground hover:bg-muted/55 hover:text-foreground"
        data-testid="clip-details-toggle"
        onClick={onToggleDetails}
        size="sm"
        type="button"
        variant="outline"
      >
        <span className="truncate">{t("clipper.popupDetailsToggle")}</span>
        <ChevronDownIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
            showDetails && "rotate-180",
          )}
        />
      </Button>

      <GridDisclosure open={showDetails}>
        <div className="flex flex-col gap-2.5" data-testid="clip-details-panel">
          <PopupClipMetaFields
            aiReady={aiReady}
            selectedTemplateLabel={vm.selectedTemplateLabel}
            isAutoMatchedTemplate={vm.isAutoMatchedTemplate}
            tagsInputRef={tagsInputRef}
            onMarkEdited={onMarkEdited}
            onRunAiEnrich={onRunAiEnrich}
            onSelectTemplate={onSelectTemplate}
          />
          {/* Heavy editor surfaces mount only once expanded so the popup boots on the 1-key path. */}
          {showDetails && !isServerIngest ? (
            <PopupClipBodyTabs
              vm={vm}
              extracted={extracted}
              onMarkEdited={onMarkEdited}
              onClipPage={onClipPage}
            />
          ) : null}
          {showDetails ? <PopupAiSummarySection /> : null}
          <PopupAdvancedOptions
            advancedSummary={vm.advancedSummary}
            extractorName={extracted.extractor}
            draftRestored={draftRestored}
            clipMode={clipMode}
            mirrorImages={mirrorImages}
            saveSnapshot={saveSnapshot}
            appendToDaily={appendToDaily}
            onChangeClipMode={(val) => setField("clipMode", val)}
            onChangeMirrorImages={(val) => setField("mirrorImages", val)}
            onChangeSaveSnapshot={(val) => setField("saveSnapshot", val)}
            onChangeAppendToDaily={(val) => setField("appendToDaily", val)}
          />
        </div>
      </GridDisclosure>
    </>
  );
}
