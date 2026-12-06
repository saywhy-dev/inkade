"use client";

import {
  asDocumentId,
  DEFAULT_HOST_KIND,
  type AdeKind,
  type ScopeEffectiveSummary,
  type Space,
  normalizeHostKind,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  RichMarkdownComposer,
  type RichMarkdownComposerHandle,
} from "@inkade/editor/composer";
import { cn } from "@inkade/ui";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import {
  AgentComposerActionsBar,
  buildDefaultComposerTemplates,
} from "./AgentComposerActionsBar.tsx";
import {
  AgentComposerMentionPills,
  type AgentComposerSubmitPayload,
  buildComposerHostOptions,
  type ComposerDocumentOption,
  type ComposerTemplateOption,
  formatScopeBadgeSummary,
  toEditorComposerDocs,
} from "./AgentComposerMentionPills.tsx";
import {
  AgentComposerCollapsedBanner,
  AgentComposerTopBar,
} from "./AgentComposerTopBar.tsx";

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
  readonly spaces?: readonly Pick<Space, "id" | "name">[] | undefined;
  readonly initialMentionedDocs?: readonly ComposerDocumentOption[] | undefined;
  readonly initialPrompt?: string | undefined;
  readonly templates?: readonly ComposerTemplateOption[] | undefined;
  readonly defaultSuggestionMode?: boolean | undefined;
  readonly collapsible?: boolean | undefined;
  readonly defaultCollapsed?: boolean | undefined;
  readonly submitting?: boolean | undefined;
  readonly placeholder?: string | undefined;
  readonly onSubmit: (payload: AgentComposerSubmitPayload) => void | Promise<void>;
  readonly className?: string | undefined;
}

/**
 * Reusable scoped composer for dispatching ADE threads with atomic @document pills,
 * `/` template presets, Track Changes suggestion toggle, and server-enforced scope visibility.
 */
export function AgentComposerPanel({
  documents,
  selectedAdeKind: controlledAdeKind,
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
  className,
}: AgentComposerPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [uncontrolledAdeKind, setUncontrolledAdeKind] = useState<AdeKind>(DEFAULT_HOST_KIND);
  const adeKind = controlledAdeKind ?? uncontrolledAdeKind;

  const [collapsed, setCollapsed] = useState(collapsible ? defaultCollapsed : false);
  const [draftPromptState, setDraftPromptState] = useState<{
    readonly base: string;
    readonly value: string;
  } | null>(null);
  const prompt = draftPromptState?.base === initialPrompt ? draftPromptState.value : initialPrompt;

  const initialMentionKey = initialMentionedDocs.map((doc) => doc.id).join("\u0000");
  const [mentionOverrides, setMentionOverrides] = useState<{
    readonly key: string;
    readonly docs: readonly ComposerDocumentOption[];
  } | null>(null);
  const mentionedDocs =
    mentionOverrides?.key === initialMentionKey ? mentionOverrides.docs : initialMentionedDocs;

  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(null);
  const [suggestionMode, setSuggestionMode] = useState(defaultSuggestionMode);
  const [inlineMentionIds, setInlineMentionIds] = useState<readonly string[]>([]);
  const [submitFailed, setSubmitFailed] = useState(false);
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);

  const setPromptValue = (next: string): void => {
    setDraftPromptState({ base: initialPrompt, value: next });
  };

  const updateMentionedDocs = (
    updater: (prev: readonly ComposerDocumentOption[]) => readonly ComposerDocumentOption[],
  ): void => {
    setMentionOverrides({ key: initialMentionKey, docs: updater(mentionedDocs) });
  };

  const templates = useMemo<readonly ComposerTemplateOption[]>(
    () => customTemplates ?? buildDefaultComposerTemplates(t),
    [customTemplates, t],
  );

  const hostOptions = useMemo(
    () => buildComposerHostOptions(adeKind, availableHosts),
    [adeKind, availableHosts],
  );

  const setAdeKind = (next: AdeKind): void => {
    const normalized = normalizeHostKind(next);
    if (controlledAdeKind === undefined) setUncontrolledAdeKind(normalized);
    onAdeKindChange?.(normalized);
  };

  const scopeText = formatScopeBadgeSummary(scopeSummary, spaces, {
    allSpaces: t("agentControl.scopeAllSpaces"),
    spacesCount: (count) => t("agentControl.scopeSpacesCount", { count }),
    noHardDelete: t("agentControl.scopeNoHardDelete"),
    fallback: t("agentControl.scopeUnavailable"),
  });

  const filteredDocs = useMemo(() => {
    const mentionedSet = new Set(mentionedDocs.map((d) => d.id));
    return documents.filter((doc) => !mentionedSet.has(doc.id)).slice(0, 8);
  }, [documents, mentionedDocs]);

  const composerPrompts = useMemo(
    () =>
      templates.map((tpl) => ({
        id: tpl.id,
        label: tpl.label,
        description: tpl.promptPrefix,
        contentMarkdown: tpl.promptPrefix,
      })),
    [templates],
  );

  const composerDocs = useMemo(() => toEditorComposerDocs(documents), [documents]);

  const handleSelectMention = (doc: ComposerDocumentOption): void => {
    updateMentionedDocs((prev) => (prev.some((d) => d.id === doc.id) ? prev : [...prev, doc]));
    composerRef.current?.focus();
  };

  const handleSelectTemplate = (tpl: ComposerTemplateOption): void => {
    setActiveTemplateId(tpl.id);
    const current = (composerRef.current ? composerRef.current.flushMarkdown() : prompt).trim();
    const next = current ? `${tpl.promptPrefix} ${current}` : `${tpl.promptPrefix} `;
    composerRef.current?.setContent(next);
    setPromptValue(next);
    composerRef.current?.focus();
  };

  const canSubmit = !submitting && prompt.trim().length > 0;

  const triggerSubmit = (): void => {
    const livePrompt = composerRef.current?.flushMarkdown() ?? prompt;
    if (submitting || !livePrompt.trim()) return;
    setSubmitFailed(false);
    const composerDocIds = (composerRef.current?.getMentionedDocIds() ?? inlineMentionIds).map((id) =>
      asDocumentId(id),
    );
    const allMentioned = [...new Set([...mentionedDocs.map((d) => d.id), ...composerDocIds])];

    void Promise.resolve(
      onSubmit({
        prompt: livePrompt.trim(),
        mentionedDocIds: allMentioned,
        templateId: activeTemplateId,
        suggestionMode,
        adeKind,
      }),
    )
      .then(() => {
        setPromptValue("");
        setInlineMentionIds([]);
        setActiveTemplateId(null);
        composerRef.current?.clear();
      })
      .catch((_err: unknown) => {
        setSubmitFailed(true);
      });
  };

  if (collapsible && collapsed) {
    return (
      <AgentComposerCollapsedBanner
        adeKind={adeKind}
        className={className}
        onExpand={() => setCollapsed(false)}
        scopeText={scopeText}
      />
    );
  }

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden rounded-lg border border-border bg-card shadow-[var(--shadow-card)] transition-[border-color,box-shadow] duration-[var(--duration-quick)] ease-[var(--ease-out-strong)] focus-within:border-foreground/35 focus-within:ring-2 focus-within:ring-ring/20",
        className,
      )}
      data-collapsed="false"
      data-slot="agent-composer-panel"
    >
      <AgentComposerTopBar
        adeKind={adeKind}
        collapsible={collapsible}
        hideHostPicker={hideHostPicker}
        hostOptions={hostOptions}
        onApplyCustomHost={(raw) => setAdeKind(normalizeHostKind(raw))}
        onCollapse={() => setCollapsed(true)}
        onSelectHost={setAdeKind}
        scopeText={scopeText}
      />

      <AgentComposerMentionPills
        docs={mentionedDocs}
        onRemove={(id) => updateMentionedDocs((prev) => prev.filter((item) => item.id !== id))}
      />

      <div className="px-3 py-2">
        <RichMarkdownComposer
          ariaLabel={placeholder ?? t("agentControl.composerPlaceholder")}
          minRows={2}
          onChange={(md) => {
            if (submitFailed) setSubmitFailed(false);
            setPromptValue(md);
          }}
          onMentionedDocsChange={setInlineMentionIds}
          onSubmit={triggerSubmit}
          placeholder={placeholder ?? t("agentControl.composerPlaceholder")}
          preset="composer"
          prompts={composerPrompts}
          ref={composerRef}
          showFooterHint={false}
          spaces={spaces}
          testId="agent-composer-rich-input"
          value={prompt}
          variant="borderless"
          workspaceDocs={composerDocs}
        />
        {submitFailed ? (
          <p className="mt-1 text-xs text-destructive-text" role="alert">
            {t("dialogs.dispatchFailed")}
          </p>
        ) : null}
      </div>

      <AgentComposerActionsBar
        canSubmit={canSubmit}
        filteredDocs={filteredDocs}
        onSelectMention={handleSelectMention}
        onSelectTemplate={handleSelectTemplate}
        onSubmit={triggerSubmit}
        onToggleSuggestionMode={() => setSuggestionMode((prev) => !prev)}
        submitting={submitting}
        suggestionMode={suggestionMode}
        templates={templates}
      />
    </div>
  );
}
