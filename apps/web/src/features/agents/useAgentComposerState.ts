import {
  asDocumentId,
  DEFAULT_HOST_KIND,
  normalizeHostKind,
  type AdeKind,
  type ScopeEffectiveSummary,
  type Space,
} from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildDefaultComposerTemplates } from "./AgentComposerActionsBar.tsx";
import {
  type AgentComposerSubmitPayload,
  buildComposerHostOptions,
  type ComposerDocumentOption,
  type ComposerTemplateOption,
  formatScopeBadgeSummary,
  toEditorComposerDocs,
} from "./AgentComposerMentionPills.tsx";

export interface UseAgentComposerStateInput {
  readonly documents: readonly ComposerDocumentOption[];
  readonly selectedAdeKind?: AdeKind | undefined;
  readonly onAdeKindChange?: ((kind: AdeKind) => void) | undefined;
  readonly availableHosts?: readonly AdeKind[] | undefined;
  readonly scopeSummary?: ScopeEffectiveSummary | null | undefined;
  readonly spaces: readonly Pick<Space, "id" | "name">[];
  readonly initialMentionedDocs: readonly ComposerDocumentOption[];
  readonly initialPrompt: string;
  readonly customTemplates?: readonly ComposerTemplateOption[] | undefined;
  readonly defaultSuggestionMode: boolean;
  readonly collapsible: boolean;
  readonly defaultCollapsed: boolean;
  readonly submitting: boolean;
  readonly onSubmit: (payload: AgentComposerSubmitPayload) => void | Promise<void>;
  readonly onDraftChange?: ((draft: AgentComposerSubmitPayload) => void) | undefined;
}

function useComposerDerivedData(params: {
  readonly adeKind: AdeKind;
  readonly availableHosts?: readonly AdeKind[] | undefined;
  readonly customTemplates?: readonly ComposerTemplateOption[] | undefined;
  readonly documents: readonly ComposerDocumentOption[];
  readonly mentionedDocs: readonly ComposerDocumentOption[];
  readonly scopeSummary?: ScopeEffectiveSummary | null | undefined;
  readonly spaces: readonly Pick<Space, "id" | "name">[];
}) {
  const { t } = useInkadeTranslation();
  const templates = useMemo<readonly ComposerTemplateOption[]>(
    () => params.customTemplates ?? buildDefaultComposerTemplates(t),
    [params.customTemplates, t],
  );
  const hostOptions = useMemo(
    () => buildComposerHostOptions(params.adeKind, params.availableHosts),
    [params.adeKind, params.availableHosts],
  );
  const scopeText = formatScopeBadgeSummary(params.scopeSummary, params.spaces, {
    allSpaces: t("agentControl.scopeAllSpaces"),
    spacesCount: (count) => t("agentControl.scopeSpacesCount", { count }),
    noHardDelete: t("agentControl.scopeNoHardDelete"),
    fallback: t("agentControl.scopeUnavailable"),
  });
  const filteredDocs = useMemo(() => {
    const mentionedSet = new Set(params.mentionedDocs.map((d) => d.id));
    return params.documents.filter((doc) => !mentionedSet.has(doc.id)).slice(0, 8);
  }, [params.documents, params.mentionedDocs]);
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
  const composerDocs = useMemo(() => toEditorComposerDocs(params.documents), [params.documents]);
  return { t, templates, hostOptions, scopeText, filteredDocs, composerPrompts, composerDocs };
}

export function useAgentComposerState(input: UseAgentComposerStateInput) {
  const [uncontrolledAdeKind, setUncontrolledAdeKind] = useState<AdeKind>(DEFAULT_HOST_KIND);
  const adeKind = input.selectedAdeKind ?? uncontrolledAdeKind;

  const [collapsed, setCollapsed] = useState(input.collapsible ? input.defaultCollapsed : false);
  const [draftPromptState, setDraftPromptState] = useState<{ readonly base: string; readonly value: string } | null>(null);
  const prompt = draftPromptState?.base === input.initialPrompt ? draftPromptState.value : input.initialPrompt;

  const initialMentionKey = input.initialMentionedDocs.map((doc) => doc.id).join("\u0000");
  const [mentionOverrides, setMentionOverrides] = useState<{
    readonly key: string;
    readonly docs: readonly ComposerDocumentOption[];
  } | null>(null);
  const mentionedDocs =
    mentionOverrides?.key === initialMentionKey ? mentionOverrides.docs : input.initialMentionedDocs;

  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(null);
  const [suggestionMode, setSuggestionMode] = useState(input.defaultSuggestionMode);
  const [inlineMentionIds, setInlineMentionIds] = useState<readonly string[]>([]);
  const [submitFailed, setSubmitFailed] = useState(false);
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);

  const allMentionedDocIds = useMemo(
    () => [
      ...new Set([
        ...mentionedDocs.map((d) => d.id),
        ...inlineMentionIds.map((id) => asDocumentId(id)),
      ]),
    ],
    [mentionedDocs, inlineMentionIds],
  );
  const onDraftChange = input.onDraftChange;
  useEffect(() => {
    onDraftChange?.({
      prompt: prompt.trim(),
      mentionedDocIds: allMentionedDocIds,
      templateId: activeTemplateId,
      suggestionMode,
      adeKind,
    });
  }, [onDraftChange, prompt, allMentionedDocIds, activeTemplateId, suggestionMode, adeKind]);

  const derived = useComposerDerivedData({
    adeKind,
    availableHosts: input.availableHosts,
    customTemplates: input.customTemplates,
    documents: input.documents,
    mentionedDocs,
    scopeSummary: input.scopeSummary,
    spaces: input.spaces,
  });

  const setPromptValue = (next: string): void => setDraftPromptState({ base: input.initialPrompt, value: next });
  const updateMentionedDocs = (
    updater: (prev: readonly ComposerDocumentOption[]) => readonly ComposerDocumentOption[],
  ): void => setMentionOverrides({ key: initialMentionKey, docs: updater(mentionedDocs) });

  const setAdeKind = (next: AdeKind): void => {
    const normalized = normalizeHostKind(next);
    if (input.selectedAdeKind === undefined) setUncontrolledAdeKind(normalized);
    input.onAdeKindChange?.(normalized);
  };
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
  const triggerSubmit = (): void => {
    const livePrompt = composerRef.current?.flushMarkdown() ?? prompt;
    if (input.submitting || !livePrompt.trim()) return;
    setSubmitFailed(false);
    const composerDocIds = (composerRef.current?.getMentionedDocIds() ?? inlineMentionIds).map((id) =>
      asDocumentId(id),
    );
    const allMentioned = [...new Set([...mentionedDocs.map((d) => d.id), ...composerDocIds])];
    void Promise.resolve(
      input.onSubmit({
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
      .catch((_err: unknown) => setSubmitFailed(true));
  };

  return {
    ...derived,
    adeKind,
    setAdeKind,
    collapsed,
    setCollapsed,
    prompt,
    setPromptValue,
    mentionedDocs,
    updateMentionedDocs,
    suggestionMode,
    setSuggestionMode,
    setInlineMentionIds,
    submitFailed,
    setSubmitFailed,
    composerRef,
    canSubmit: !input.submitting && prompt.trim().length > 0,
    handleSelectMention,
    handleSelectTemplate,
    triggerSubmit,
  };
}
