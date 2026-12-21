"use client";

import { normalizeHostKind, type AdeKind, type ScopeEffectiveSummary, type Space } from "@inkade/core";
import { RichMarkdownComposer } from "@inkade/editor/composer";
import { cn } from "@inkade/ui";
import type React from "react";
import { AgentComposerActionsBar } from "./AgentComposerActionsBar.tsx";
import {
  AgentComposerMentionPills,
  type AgentComposerSubmitPayload,
  type ComposerDocumentOption,
  type ComposerTemplateOption,
  formatScopeBadgeSummary,
} from "./AgentComposerMentionPills.tsx";
import { AgentComposerCollapsedBanner, AgentComposerTopBar } from "./AgentComposerTopBar.tsx";
import { useAgentComposerState } from "./useAgentComposerState.ts";

export {
  formatScopeBadgeSummary,
  type AgentComposerSubmitPayload,
  type ComposerDocumentOption,
  type ComposerTemplateOption,
};

export interface AgentComposerPanelProps {
  readonly documents: readonly ComposerDocumentOption[];
  readonly selectedAdeKind?: AdeKind | undefined;
  readonly onAdeKindChange?: ((kind: AdeKind) => void) | undefined;
  readonly availableHosts?: readonly AdeKind[] | undefined;
  readonly hideHostPicker?: boolean | undefined;
  readonly scopeSummary?: ScopeEffectiveSummary | null | undefined;
  readonly spaces?: readonly (Pick<Space, "id" | "name"> & Partial<Pick<Space, "icon" | "color">>)[] | undefined;
  readonly initialMentionedDocs?: readonly ComposerDocumentOption[] | undefined;
  readonly initialPrompt?: string | undefined;
  readonly templates?: readonly ComposerTemplateOption[] | undefined;
  readonly defaultSuggestionMode?: boolean | undefined;
  readonly collapsible?: boolean | undefined;
  readonly defaultCollapsed?: boolean | undefined;
  readonly submitting?: boolean | undefined;
  readonly placeholder?: string | undefined;
  readonly onSubmit: (payload: AgentComposerSubmitPayload) => void | Promise<void>;
  readonly onDraftChange?: ((draft: AgentComposerSubmitPayload) => void) | undefined;
  readonly className?: string | undefined;
}

/**
 * Reusable scoped composer for dispatching ADE threads with atomic @document pills,
 * `/` template presets, Track Changes suggestion toggle, and server-enforced scope visibility.
 */
export function AgentComposerPanel({
  documents,
  selectedAdeKind,
  onAdeKindChange,
  availableHosts,
  hideHostPicker = false,
  scopeSummary,
  spaces = [],
  initialMentionedDocs = [],
  initialPrompt = "",
  templates: customTemplates,
  defaultSuggestionMode = true,
  collapsible = false,
  defaultCollapsed = false,
  submitting = false,
  placeholder,
  onSubmit,
  onDraftChange,
  className,
}: AgentComposerPanelProps): React.ReactElement {
  const state = useAgentComposerState({
    documents,
    selectedAdeKind,
    onAdeKindChange,
    availableHosts,
    scopeSummary,
    spaces,
    initialMentionedDocs,
    initialPrompt,
    customTemplates,
    defaultSuggestionMode,
    collapsible,
    defaultCollapsed,
    submitting,
    onSubmit,
    onDraftChange,
  });

  if (collapsible && state.collapsed) {
    return (
      <AgentComposerCollapsedBanner
        adeKind={state.adeKind}
        className={className}
        onExpand={() => state.setCollapsed(false)}
        scopeText={state.scopeText}
      />
    );
  }

  return (
    <div
      className={cn("flex flex-col overflow-hidden rounded-lg shadow-[var(--shadow-card)]", className)}
      data-collapsed="false"
      data-inkade-field="surface"
      data-slot="agent-composer-panel"
    >
      <AgentComposerTopBar
        adeKind={state.adeKind}
        collapsible={collapsible}
        hideHostPicker={hideHostPicker}
        hostOptions={state.hostOptions}
        onApplyCustomHost={(raw) => state.setAdeKind(normalizeHostKind(raw))}
        onCollapse={() => state.setCollapsed(true)}
        onSelectHost={state.setAdeKind}
        scopeText={state.scopeText}
      />
      <AgentComposerMentionPills
        docs={state.mentionedDocs}
        onRemove={(id) => state.updateMentionedDocs((prev) => prev.filter((item) => item.id !== id))}
      />
      <div className="px-3 py-2">
        <RichMarkdownComposer
          ariaLabel={placeholder ?? state.t("agentControl.composerPlaceholder")}
          minRows={2}
          onChange={(md) => {
            if (state.submitFailed) state.setSubmitFailed(false);
            state.setPromptValue(md);
          }}
          onMentionedDocsChange={state.setInlineMentionIds}
          onSubmit={state.triggerSubmit}
          placeholder={placeholder ?? state.t("agentControl.composerPlaceholder")}
          preset="composer"
          prompts={state.composerPrompts}
          ref={state.composerRef}
          showFooterHint={false}
          spaces={spaces?.map((s) => ({ id: s.id, name: s.name, icon: s.icon ?? null, color: s.color ?? null }))}
          testId="agent-composer-rich-input"
          value={state.prompt}
          variant="borderless"
          workspaceDocs={state.composerDocs}
        />
        {state.submitFailed ? (
          <p className="mt-1 text-xs text-destructive-text" role="alert">
            {state.t("dialogs.dispatchFailed")}
          </p>
        ) : null}
      </div>
      <AgentComposerActionsBar
        canSubmit={state.canSubmit}
        filteredDocs={state.filteredDocs}
        onSelectMention={state.handleSelectMention}
        onSelectTemplate={state.handleSelectTemplate}
        onSubmit={state.triggerSubmit}
        onToggleSuggestionMode={() => state.setSuggestionMode((prev) => !prev)}
        submitting={submitting}
        suggestionMode={state.suggestionMode}
        templates={state.templates}
      />
    </div>
  );
}
