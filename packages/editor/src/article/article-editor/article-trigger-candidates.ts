import type { AdeThreadBinding, extractToc } from "@inkade/core";
import { buildAgentMentionCandidates } from "../../core/agent-mention.ts";
import { buildMentionDateTriggerItems } from "../../core/triggers/trigger-date-items.ts";
import type {
  MentionDocumentCandidate,
  SlashCommandItem,
  TriggerCandidate,
  TriggerMatch,
} from "../../core/triggers/types.ts";
import type { InkadeTranslate } from "../../core/editor-formatters.ts";
import {
  filterAndSortCommands,
  scoreObjectSearchMatch,
} from "../../core/triggers/command-match.ts";
import { TRIGGER_KINDS } from "@inkade/core/pure";

function rankDocumentCandidates(
  candidates: readonly MentionDocumentCandidate[],
  docId: string,
  rawQuery: string,
  limit: number,
): readonly MentionDocumentCandidate[] {
  const eligible = candidates.filter((d) => d.id !== docId);
  if (!rawQuery) return eligible.slice(0, limit);
  return eligible
    .map((doc, idx) => ({ doc, idx, score: scoreObjectSearchMatch(doc, rawQuery) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, limit)
    .map((entry) => entry.doc);
}

function computeMentionTriggerItems({
  rawQuery,
  q,
  mentionCandidates,
  bindings,
  docId,
  t,
}: {
  readonly rawQuery: string;
  readonly q: string;
  readonly mentionCandidates: readonly MentionDocumentCandidate[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly docId: string;
  readonly t: InkadeTranslate;
}): readonly TriggerCandidate[] {
  const effectiveTitle = rawQuery || t("common.untitled");
  const docItems: TriggerCandidate[] = rankDocumentCandidates(
    mentionCandidates,
    docId,
    rawQuery,
    8,
  ).map((d) => ({
    triggerKind: "mention-doc",
    id: d.id,
    title: d.title,
    docKind: d.kind,
  }));

  const dateItems: TriggerCandidate[] = buildMentionDateTriggerItems(t).filter(
    (item) =>
      !q ||
      item.label.toLowerCase().includes(q) ||
      item.keywords.toLowerCase().includes(q),
  );

  const agentItems: TriggerCandidate[] = buildAgentMentionCandidates(bindings, rawQuery)
    .slice(0, 6)
    .map((candidate) => ({
      triggerKind: "mention-agent",
      id: `agent:${candidate.bindingId}`,
      bindingId: candidate.bindingId,
      label: candidate.label,
      adeKind: candidate.adeKind,
      status: candidate.status,
    }));

  const quickActions: TriggerCandidate[] = [
    {
      triggerKind: "mention-create-doc",
      id: "create-article",
      docKind: "article",
      title: effectiveTitle,
    },
    {
      triggerKind: "mention-create-doc",
      id: "create-outline",
      docKind: "outline",
      title: effectiveTitle,
    },
    {
      triggerKind: "mention-bind-ade",
      id: "bind-ade",
      query: rawQuery,
    },
  ];

  return [...agentItems, ...docItems, ...dateItems, ...quickActions];
}

export function computeArticleTriggerItems({
  triggerMatch,
  slashCommands,
  mentionCandidates,
  bindings = [],
  docId,
  docTitle,
  docTocEntries,
  t,
}: {
  readonly triggerMatch: TriggerMatch | null;
  readonly slashCommands: readonly SlashCommandItem[];
  readonly mentionCandidates: readonly MentionDocumentCandidate[];
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly docId: string;
  readonly docTitle: string;
  readonly docTocEntries: ReturnType<typeof extractToc>;
  readonly t: InkadeTranslate;
}): readonly TriggerCandidate[] {
  if (!triggerMatch) return [];
  const rawQuery = triggerMatch.query.trim();
  const q = rawQuery.toLowerCase();

  switch (triggerMatch.kind) {
    case TRIGGER_KINDS.byKey.Slash: {
      const matchedCommands = filterAndSortCommands(slashCommands, rawQuery);
      return matchedCommands.map((cmd) => ({ triggerKind: "slash", ...cmd }));
    }

    case TRIGGER_KINDS.byKey.Wikilink:
      return rankDocumentCandidates(mentionCandidates, docId, rawQuery, 12).map((d) => ({
        triggerKind: "wikilink",
        id: d.id,
        title: d.title,
        kind: d.kind,
      }));

    case TRIGGER_KINDS.byKey.Mention:
      return computeMentionTriggerItems({ rawQuery, q, mentionCandidates, bindings, docId, t });

    case TRIGGER_KINDS.byKey.Blockref: {
      const headingItems: TriggerCandidate[] = docTocEntries
        .filter((entry) => !q || entry.text.toLowerCase().includes(q))
        .slice(0, 6)
        .map((entry) => ({
          triggerKind: "blockref",
          id: `heading:${entry.slug}`,
          label: `${docTitle}#${entry.slug}`,
          display: entry.text,
        }));

      const docItems: TriggerCandidate[] = mentionCandidates
        .filter((d) => d.id !== docId && (!q || d.title.toLowerCase().includes(q)))
        .slice(0, 6)
        .map((d) => ({
          triggerKind: "blockref",
          id: `doc:${d.id}`,
          label: d.title,
          display: d.title,
        }));

      return [...headingItems, ...docItems];
    }
  }
}
