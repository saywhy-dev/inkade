"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  GlideHighlight,
  Kbd,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { AtSignIcon, SendIcon, SlashIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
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
      <PopoverPopup align="start" className="w-64" viewportClassName="p-1.5">
        <GlideHighlight
          className="flex flex-col gap-0.5"
          highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
          mode="highlighted"
        >
          {templates.map((tpl) => (
            <button
              className="relative z-10 flex cursor-pointer flex-col items-start rounded-[var(--radius-menu-item)] px-2.5 py-1.5 text-left transition-colors data-highlighted:bg-accent in-data-[glide-visible=true]:data-highlighted:bg-transparent"
              key={tpl.id}
              onClick={() => {
                onOpenChange(false);
                onSelectTemplate(tpl);
              }}
              type="button"
            >
              <span className="text-xs font-medium text-foreground">{tpl.label}</span>
              <span className="line-clamp-1 text-[11px] text-muted-foreground">
                {tpl.promptPrefix}
              </span>
            </button>
          ))}
        </GlideHighlight>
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
      <PopoverPopup align="start" className="w-72" viewportClassName="p-1.5">
        {filteredDocs.length === 0 ? (
          <p className="px-2.5 py-2 text-xs text-muted-foreground">
            {t("agentControl.noMatchingDocs")}
          </p>
        ) : (
          <div className="max-h-56 overflow-y-auto">
            <GlideHighlight
              className="flex flex-col gap-0.5"
              highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
              mode="highlighted"
            >
              {filteredDocs.map((doc) => (
                <button
                  className="relative z-10 flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2.5 py-1.5 text-left text-xs transition-colors data-highlighted:bg-accent in-data-[glide-visible=true]:data-highlighted:bg-transparent"
                  key={doc.id}
                  onClick={() => {
                    onOpenChange(false);
                    onSelectMention(doc);
                  }}
                  type="button"
                >
                  <span className="truncate font-medium text-foreground">{doc.title}</span>
                  <span className="shrink-0 font-mono text-[10px] uppercase text-muted-foreground">
                    {doc.kind}
                  </span>
                </button>
              ))}
            </GlideHighlight>
          </div>
        )}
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
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 rounded-full",
              suggestionMode ? "bg-success" : "bg-muted-foreground/50",
            )}
          />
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
        <Kbd>⌘⏎</Kbd>
      </Button>
    </div>
  );
}
