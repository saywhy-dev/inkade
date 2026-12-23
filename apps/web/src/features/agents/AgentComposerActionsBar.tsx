"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Kbd,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SelectPopoverList,
  StatusDot,
} from "@inkade/ui";
import { AtSignIcon, SendIcon, SlashIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { getDocumentKindLabel } from "../shell/document-kind-ui-registry.ts";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import type { ComposerDocumentOption, ComposerTemplateOption } from "./AgentComposerPanel.tsx";

export function buildDefaultComposerTemplates(
  t: SharedI18nTranslateFn,
): readonly ComposerTemplateOption[] {
  return [
    { id: "review", label: t("agentControl.templateReviewLabel"), promptPrefix: t("agentControl.templateReviewPrefix") },
    { id: "draft_outline", label: t("agentControl.templateOutlineLabel"), promptPrefix: t("agentControl.templateOutlinePrefix") },
    { id: "extract_tasks", label: t("agentControl.templateTasksLabel"), promptPrefix: t("agentControl.templateTasksPrefix") },
    { id: "refactor", label: t("agentControl.templateRefactorLabel"), promptPrefix: t("agentControl.templateRefactorPrefix") },
  ];
}

export interface AgentComposerActionsBarProps {
  readonly templates: readonly ComposerTemplateOption[];
  readonly filteredDocs: readonly ComposerDocumentOption[];
  readonly suggestionMode: boolean;
  readonly canSubmit: boolean;
  readonly submitting: boolean;
  readonly onSelectTemplate: (tpl: ComposerTemplateOption) => void;
  readonly onSelectMention: (doc: ComposerDocumentOption) => void;
  readonly onToggleSuggestionMode: () => void;
  readonly onSubmit: () => void;
}

function ComposerTemplatesPopover({
  open,
  onOpenChange,
  templates,
  onSelectTemplate,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly templates: readonly ComposerTemplateOption[];
  readonly onSelectTemplate: (tpl: ComposerTemplateOption) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button size="xs" type="button" variant="ghost">
            <SlashIcon className="size-3.5" />
            <span>{t("agentControl.templatesTrigger")}</span>
          </Button>
        }
      />
      <PopoverPopup align="start" className="w-64 p-1.5" density="flush">
        <SelectPopoverList
          onSelect={(opt) => {
            const tpl = templates.find((item) => item.id === opt.value);
            if (!tpl) return;
            onOpenChange(false);
            onSelectTemplate(tpl);
          }}
          options={templates.map((tpl) => ({
            value: tpl.id,
            label: tpl.label,
            description: tpl.promptPrefix,
          }))}
          scrollable={false}
          showCheckIcon={false}
        />
      </PopoverPopup>
    </Popover>
  );
}

function ComposerMentionsPopover({
  open,
  onOpenChange,
  filteredDocs,
  onSelectMention,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly filteredDocs: readonly ComposerDocumentOption[];
  readonly onSelectMention: (doc: ComposerDocumentOption) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button size="xs" type="button" variant="ghost">
            <AtSignIcon className="size-3.5" />
            <span>{t("agentControl.mentionsTrigger")}</span>
          </Button>
        }
      />
      <PopoverPopup align="start" className="w-72 p-1.5" density="flush">
        <SelectPopoverList
          emptyLabel={t("agentControl.noMatchingDocs")}
          maxHeightClassName="max-h-56"
          onSelect={(opt) => {
            const doc = filteredDocs.find((item) => item.id === opt.value);
            if (!doc) return;
            onOpenChange(false);
            onSelectMention(doc);
          }}
          options={filteredDocs.map((doc) => ({
            value: doc.id,
            label: doc.title,
            trailing: (
              <span className="text-[11px] text-muted-foreground">
                {getDocumentKindLabel(doc.kind, t)}
              </span>
            ),
          }))}
          showCheckIcon={false}
        />
      </PopoverPopup>
    </Popover>
  );
}

export function AgentComposerActionsBar({
  templates,
  filteredDocs,
  suggestionMode,
  canSubmit,
  submitting,
  onSelectTemplate,
  onSelectMention,
  onToggleSuggestionMode,
  onSubmit,
}: AgentComposerActionsBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const formatShortcut = useShortcutDisplayFormatter();
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [mentionMenuOpen, setMentionMenuOpen] = useState(false);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-3 py-2">
      <div className="flex flex-wrap items-center gap-1">
        <ComposerTemplatesPopover
          onOpenChange={setTemplateMenuOpen}
          onSelectTemplate={onSelectTemplate}
          open={templateMenuOpen}
          templates={templates}
        />
        <ComposerMentionsPopover
          filteredDocs={filteredDocs}
          onOpenChange={setMentionMenuOpen}
          onSelectMention={onSelectMention}
          open={mentionMenuOpen}
        />
        <Button
          aria-pressed={suggestionMode}
          onClick={onToggleSuggestionMode}
          size="xs"
          type="button"
          variant={suggestionMode ? "secondary" : "ghost"}
        >
          <StatusDot size="xs" tone={suggestionMode ? "success" : "neutral"} />
          <SparklesIcon className="size-3" />
          <span>
            {suggestionMode
              ? t("agentControl.suggestionModeActive")
              : t("agentControl.suggestionModeLabel")}
          </span>
        </Button>
      </div>

      <Button
        className="enabled:border-foreground enabled:bg-foreground enabled:text-background enabled:hover:bg-foreground/90"
        disabled={!canSubmit}
        loading={submitting}
        onClick={onSubmit}
        size="xs"
        type="button"
        variant="default"
      >
        <SendIcon className="size-3.5" />
        <span>{t("agentControl.dispatchThreadCta")}</span>
        <Kbd>{formatShortcut("Mod+Enter")}</Kbd>
      </Button>
    </div>
  );
}
