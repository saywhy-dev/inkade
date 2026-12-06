import { useInkadeTranslation } from "@inkade/i18n";
import { TagChipsInput } from "@inkade/ui/composites";
import {
  Button,
  Card,
  Field,
  FieldLabel,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
  ThinkingIndicator,
} from "@inkade/ui/primitives";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { isAiInterpreterReady } from "../../core/interpreter.ts";
import type { TabUiTriggerMessageType } from "../../shared/runtime-protocol.ts";
import { SpaceSelectField } from "../shared/SpaceSelectField.tsx";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { derivePopupClipViewModel } from "./derivePopupClipViewModel.ts";
import { PopupAdvancedDisclosure } from "./PopupAdvancedDisclosure.tsx";
import { PopupClipPreviewHeader } from "./PopupClipPreviewHeader.tsx";
import { PopupClipSubmitFooter } from "./PopupClipSubmitFooter.tsx";

export interface PopupClipFormProps {
  readonly isConfigured: boolean;
  readonly draftRestored: boolean;
  readonly onMarkEdited: () => void;
  readonly onTriggerTabUi: (messageType: TabUiTriggerMessageType) => void;
  readonly onSelectTemplate: (templateId: string) => void;
  readonly onRunAiEnrich: () => void;
  readonly onClipPage: (action: "create-new" | "update-body" | "update-meta") => void;
}

export function PopupClipForm({
  isConfigured,
  draftRestored,
  onMarkEdited,
  onTriggerTabUi,
  onSelectTemplate,
  onRunAiEnrich,
  onClipPage,
}: PopupClipFormProps) {
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const aiReady = isAiInterpreterReady(
    settings.aiProvider,
    settings.serverUrl.trim() && settings.token.trim()
      ? { serverUrl: settings.serverUrl.trim(), token: settings.token.trim() }
      : undefined,
  );
  const {
    extraction,
    spaces,
    tagSuggestions,
    existingLookup,
    showMarkdownPreview,
    showAdvanced,
    title,
    spaceId,
    tagsList,
    clipMode,
    mirrorImages,
    saveSnapshot,
    appendToDaily,
    templates,
    selectedTemplateId,
    autoMatchedTemplateId,
    aiEnriching,
    aiSummaryText,
    submittingClip,
    setField,
  } = usePopupStore();

  if (extraction.status !== "ready") return null;
  const extracted = extraction.article;

  const vm = derivePopupClipViewModel(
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
  );

  return (
    <Card className="gap-2.5 rounded-lg px-3 py-3">
      <PopupClipPreviewHeader
        markdownSnippet={extracted.markdown.slice(0, 1200)}
        metaSummary={vm.metaSummary}
        onTogglePreview={() => setField("showMarkdownPreview", !showMarkdownPreview)}
        onTriggerTabUi={onTriggerTabUi}
        showMarkdownPreview={showMarkdownPreview}
      />

      <Field className="w-full min-w-0">
        <FieldLabel className="text-[11.5px] text-muted-foreground" htmlFor="clip-title">
          {t("clipper.titleLabel")}
        </FieldLabel>
        <Input
          className="w-full"
          id="clip-title"
          onChange={(e) => {
            onMarkEdited();
            setField("title", e.target.value);
          }}
          placeholder={t("clipper.titlePlaceholder")}
          size="sm"
          type="text"
          value={title}
        />
      </Field>

      <div className="grid grid-cols-2 gap-2">
        <SpaceSelectField
          id="clip-space"
          label={t("clipper.spaceLabel")}
          onChange={(nextSpaceId) => {
            onMarkEdited();
            setField("spaceId", nextSpaceId);
          }}
          spaces={spaces}
          value={spaceId}
        />

        <Field className="w-full min-w-0">
          <FieldLabel className="text-[11.5px] text-muted-foreground" htmlFor="clip-template">
            {t("clipper.templateLabel")}
          </FieldLabel>
          <Select
            onValueChange={(value) => {
              if (value !== null) onSelectTemplate(value);
            }}
            value={selectedTemplateId}
          >
            <SelectTrigger className="w-full min-w-0" id="clip-template" size="sm">
              <SelectValue className="min-w-0 truncate">{vm.selectedTemplateLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {templates.map((tpl) => (
                <SelectItem key={tpl.id} value={tpl.id}>
                  {autoMatchedTemplateId === tpl.id
                    ? t("clipper.templateAutoMatched", { name: tpl.name })
                    : tpl.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
      </div>

      <Field className="w-full min-w-0">
        <div className="flex w-full items-center justify-between gap-2">
          <FieldLabel className="text-[11.5px] text-muted-foreground" htmlFor="clip-tags">
            {t("clipper.tagsLabel")}
          </FieldLabel>
          <Button
            disabled={aiEnriching}
            onClick={onRunAiEnrich}
            size="xs"
            title={aiReady ? t("clipper.aiEnrichBtn") : t("clipper.aiNotConfiguredHint")}
            variant="outline"
          >
            {aiEnriching ? <ThinkingIndicator size="sm" /> : <SparklesIcon className="size-3" />}
            <span>{aiEnriching ? t("clipper.aiEnriching") : t("clipper.aiEnrichBtn")}</span>
          </Button>
        </div>
        <TagChipsInput
          id="clip-tags"
          onChange={(next) => {
            onMarkEdited();
            setField("tagsList", next);
          }}
          placeholder={t("clipper.tagsPlaceholder")}
          suggestions={tagSuggestions}
          tags={tagsList}
        />
      </Field>

      {aiSummaryText ? (
        <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/35 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("clipper.aiSummaryPreviewLabel")}
            </span>
            <button
              aria-label={t("common.remove")}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => setField("aiSummaryText", "")}
              type="button"
            >
              <CloseIcon className="size-3" />
            </button>
          </div>
          <Textarea
            className="min-h-14 text-xs"
            onChange={(e) => setField("aiSummaryText", e.target.value)}
            size="sm"
            value={aiSummaryText}
          />
        </div>
      ) : null}

      <PopupAdvancedDisclosure
        advancedSummary={vm.advancedSummary}
        appendToDaily={appendToDaily}
        clipMode={clipMode}
        draftRestored={draftRestored}
        extractorName={extracted.extractor}
        mirrorImages={mirrorImages}
        onChangeAppendToDaily={(val) => setField("appendToDaily", val)}
        onChangeClipMode={(val) => setField("clipMode", val)}
        onChangeMirrorImages={(val) => setField("mirrorImages", val)}
        onChangeSaveSnapshot={(val) => setField("saveSnapshot", val)}
        onToggleOpen={() => setField("showAdvanced", !showAdvanced)}
        saveSnapshot={saveSnapshot}
        showAdvanced={showAdvanced}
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
