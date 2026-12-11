import { parseArticleSnapshotDocument, renderClipTemplate } from "@inkade/clipper-core/templates";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { TagChipsInput, type TagChipsInputHandle } from "@inkade/ui/composites";
import { CloseIcon, SparklesIcon } from "@inkade/ui/icons";
import {
  Badge,
  Button,
  Card,
  Field,
  FieldLabel,
  ScrollArea,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Separator,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
  Textarea,
  ThinkingIndicator,
} from "@inkade/ui/primitives";
import { useMemo, type RefObject } from "react";
import { isAiInterpreterReady } from "../../core/interpreter.ts";
import { commentsToTemplateHighlights } from "../../shared/comment-helpers.ts";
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
  readonly tagsInputRef: RefObject<TagChipsInputHandle | null>;
  readonly onMarkEdited: () => void;
  readonly onTriggerTabUi: (messageType: TabUiTriggerMessageType) => void;
  readonly onSelectTemplate: (templateId: string) => void;
  readonly onRunAiEnrich: () => void;
  readonly onClipPage: (action: "create-new" | "update-body" | "update-meta") => void;
}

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
  const settings = useClipperSettingsStore((s) => s.settings);
  const aiReady = isAiInterpreterReady(
    settings.aiProvider,
    settings.serverUrl.trim() && settings.token.trim()
      ? { serverUrl: settings.serverUrl.trim(), token: settings.token.trim() }
      : undefined,
  );
  const {
    extraction,
    selection,
    selectionMarkdown,
    spaces,
    tagSuggestions,
    existingLookup,
    activeContentTab,
    showAdvanced,
    title,
    spaceId,
    tagsList,
    personalNote,
    bodyOverride,
    bodyEditedManually,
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
    patch,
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

  const liveTemplatePlan = useMemo(() => {
    if (!extracted || !vm?.selectedTemplate) return null;
    try {
      return renderClipTemplate(vm.selectedTemplate, {
        article: extracted,
        doc: parseArticleSnapshotDocument(extracted.htmlSnapshot),
        highlights: commentsToTemplateHighlights(existingLookup?.comments),
        selection: selection ?? undefined,
        selectionMarkdown,
      });
    } catch {
      return null;
    }
  }, [existingLookup?.comments, extracted, selection, selectionMarkdown, vm?.selectedTemplate]);

  if (!extracted || !vm) return null;

  const renderedPreviewMarkdown = liveTemplatePlan?.contentMarkdown ?? extracted.markdown;
  const effectiveBodyValue = bodyEditedManually ? bodyOverride : renderedPreviewMarkdown;
  const isServerIngest = clipMode === "server-ingest";
  const renderedPropsEntries = liveTemplatePlan?.properties ? Object.entries(liveTemplatePlan.properties) : [];
  const defaultSubmitAction = existingLookup?.found ? "update-body" : "create-new";

  return (
    <Card className="gap-2.5 rounded-lg px-3 py-3">
      <PopupClipPreviewHeader
        adapterName={vm.adapterName}
        metaSummary={vm.metaSummary}
        onTriggerTabUi={onTriggerTabUi}
        pageUrl={extracted.url}
      />

      <Textarea
        aria-label={t("clipper.titleLabel")}
        className="max-h-14 min-h-0 overflow-y-auto px-0 py-0.5 text-[14.5px] font-semibold leading-snug tracking-tight"
        id="clip-title"
        onChange={(e) => {
          onMarkEdited();
          setField("title", e.target.value.replace(/\r?\n/g, " "));
        }}
        placeholder={t("clipper.titlePlaceholder")}
        rows={1}
        unstyled
        value={title}
      />

      <Separator />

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
            disabled={isServerIngest}
            onValueChange={(value) => {
              if (value !== null) onSelectTemplate(value);
            }}
            value={selectedTemplateId}
          >
            <SelectTrigger className="w-full min-w-0" id="clip-template" size="sm">
              <SelectValue className="min-w-0 truncate">
                <span className="flex min-w-0 items-center gap-1.5">
                  {vm.isAutoMatchedTemplate ? (
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                  ) : null}
                  <span className="truncate">{vm.selectedTemplateLabel}</span>
                </span>
              </SelectValue>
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

      {isServerIngest ? (
        <div className="rounded-md border border-border/75 bg-muted/40 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
          {t("clipper.popupServerIngestNote")}
        </div>
      ) : null}

      <Field className="w-full min-w-0">
        <div className="flex w-full items-center justify-between gap-2">
          <FieldLabel className="text-[11.5px] text-muted-foreground" htmlFor="clip-tags">
            {t("clipper.tagsLabel")}
          </FieldLabel>
          <Button
            disabled={aiEnriching || isServerIngest}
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
          ref={tagsInputRef}
          suggestions={tagSuggestions}
          tags={tagsList}
        />
      </Field>

      {!isServerIngest ? (
        <Tabs
          className="gap-1.5"
          onValueChange={(val: unknown) => {
            if (val === "note" || val === "preview" || val === "edit") {
              setField("activeContentTab", val);
            }
          }}
          value={activeContentTab}
        >
          <TabsList className="w-full" size="sm" variant="default">
            <TabsTab className="flex-1 text-[11.5px]" value="note">
              {t("clipper.popupNoteTab")}
            </TabsTab>
            <TabsTab className="flex-1 text-[11.5px]" value="preview">
              {t("clipper.popupPreviewTab")}
            </TabsTab>
            <TabsTab className="flex-1 text-[11.5px]" value="edit">
              {t("clipper.popupBodyEditTab")}
            </TabsTab>
          </TabsList>

          <TabsPanel value="note">
            <RichMarkdownComposer
              ariaLabel={t("clipper.popupNoteTab")}
              maxHeightClassName="max-h-32"
              minRows={2}
              onChange={(md) => {
                onMarkEdited();
                setField("personalNote", md);
              }}
              onSubmit={() => onClipPage(defaultSubmitAction)}
              placeholder={t("clipper.popupPersonalNotePlaceholder")}
              preset="compact"
              value={personalNote}
            />
          </TabsPanel>

          <TabsPanel value="preview">
            <div className="flex flex-col gap-1.5 rounded-md border border-border/80 bg-muted/25 p-2">
              {vm.selectedTemplate ? (
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="truncate">
                    {t("clipper.popupInsertTemplatePreviewHint", {
                      name: vm.selectedTemplate.name,
                    })}
                  </span>
                </div>
              ) : null}
              {renderedPropsEntries.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10.5px] text-muted-foreground">
                    {t("clipper.templateTesterPropsLabel")}:
                  </span>
                  {renderedPropsEntries.slice(0, 6).map(([k, v]) => {
                    const displayVal =
                      typeof v === "string" || typeof v === "number" || typeof v === "boolean"
                        ? String(v)
                        : JSON.stringify(v ?? "");
                    return (
                      <Badge key={k} size="sm" variant="secondary">
                        {`${k}: ${displayVal}`}
                      </Badge>
                    );
                  })}
                </div>
              ) : null}
              <ScrollArea className="h-auto w-full" lockAxis="x" maxHeight="10rem" overscrollContain>
                <InkadeRichText compact markdown={renderedPreviewMarkdown.slice(0, 8000)} />
              </ScrollArea>
            </div>
          </TabsPanel>

          <TabsPanel value="edit">
            <RichMarkdownComposer
              ariaLabel={t("clipper.popupBodyEditTab")}
              maxHeightClassName="max-h-44"
              minRows={4}
              onChange={(md) => {
                onMarkEdited();
                patch({ bodyEditedManually: true, bodyOverride: md });
              }}
              onSubmit={() => onClipPage(defaultSubmitAction)}
              placeholder={t("clipper.popupBodyEditPlaceholder")}
              preset="compact"
              value={effectiveBodyValue}
            />
          </TabsPanel>
        </Tabs>
      ) : null}

      {aiSummaryText && !isServerIngest ? (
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
          <RichMarkdownComposer
            ariaLabel={t("clipper.aiSummaryPreviewLabel")}
            maxHeightClassName="max-h-28"
            minRows={2}
            onChange={(md) => setField("aiSummaryText", md)}
            preset="compact"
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
