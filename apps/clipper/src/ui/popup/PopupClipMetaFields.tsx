import { useInkadeTranslation } from "@inkade/i18n";
import { TagChipsInput, type TagChipsInputHandle } from "@inkade/ui/composites";
import { SparklesIcon } from "@inkade/ui/icons";
import {
  Button,
  Field,
  FieldLabel,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  StatusDot,
  ThinkingIndicator,
} from "@inkade/ui/primitives";
import React, { type RefObject } from "react";
import { localizeBuiltinTemplateName } from "../shared/template-display.ts";
import { usePopupStore } from "../stores/popup-store.ts";

export interface PopupClipMetaFieldsProps {
  readonly aiReady: boolean;
  readonly selectedTemplateLabel: string;
  readonly isAutoMatchedTemplate: boolean;
  readonly tagsInputRef: RefObject<TagChipsInputHandle | null>;
  readonly onMarkEdited: () => void;
  readonly onSelectTemplate: (templateId: string) => void;
  readonly onRunAiEnrich: () => void;
}

/**
 * Template, tags and AI enrichment. The AI button is only enabled once a BYOK gateway is
 * configured, and says so inline instead of failing with a runtime error after a click.
 */
export function PopupClipMetaFields({
  aiReady,
  selectedTemplateLabel,
  isAutoMatchedTemplate,
  tagsInputRef,
  onMarkEdited,
  onSelectTemplate,
  onRunAiEnrich,
}: PopupClipMetaFieldsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    templates,
    selectedTemplateId,
    autoMatchedTemplateId,
    clipMode,
    tagsList,
    tagSuggestions,
    aiEnriching,
    setField,
  } = usePopupStore();
  const isServerIngest = clipMode === "server-ingest";

  return (
    <>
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
                {isAutoMatchedTemplate ? <StatusDot size="xs" tone="success" /> : null}
                <span className="truncate">{selectedTemplateLabel}</span>
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {templates.map((tpl) => {
              const localizedName = localizeBuiltinTemplateName(tpl.name, t);
              return (
                <SelectItem key={tpl.id} value={tpl.id}>
                  {autoMatchedTemplateId === tpl.id
                    ? t("clipper.templateAutoMatched", { name: localizedName })
                    : localizedName}
                </SelectItem>
              );
            })}
          </SelectPopup>
        </Select>
      </Field>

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
            id="clip-ai-enrich-btn"
            disabled={!aiReady || aiEnriching || isServerIngest}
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
        {!aiReady ? (
          <span
            className="text-[10.5px] leading-snug text-muted-foreground"
            data-testid="clip-ai-not-configured-hint"
          >
            {t("clipper.aiNotConfiguredHint")}
          </span>
        ) : null}
      </Field>
    </>
  );
}
