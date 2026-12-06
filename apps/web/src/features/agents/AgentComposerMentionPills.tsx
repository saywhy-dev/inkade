"use client";

import {
  DEFAULT_HOST_KIND,
  normalizeHostKind,
  type AdeKind,
  type DocumentId,
  type DocumentKind,
  type ScopeEffectiveSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AtSignIcon } from "@inkade/ui/icons";
import { CloseIcon } from "@solar-icons/react/linear/close";
import type React from "react";

export interface ComposerDocumentOption {
  readonly id: DocumentId;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly spaceId?: SpaceId | undefined;
  readonly slug?: string | undefined;
  readonly excerpt?: string | undefined;
}

export interface ComposerTemplateOption {
  readonly id: string;
  readonly label: string;
  readonly promptPrefix: string;
}

export interface AgentComposerSubmitPayload {
  readonly prompt: string;
  readonly mentionedDocIds: readonly DocumentId[];
  readonly templateId: string | null;
  readonly suggestionMode: boolean;
  readonly adeKind: AdeKind;
}

export function formatScopeBadgeSummary(
  scopeSummary: ScopeEffectiveSummary | null | undefined,
  spaces: readonly Pick<Space, "id" | "name">[],
  labels: {
    readonly allSpaces: string;
    readonly spacesCount: (count: number) => string;
    readonly noHardDelete: string;
    readonly fallback: string;
  },
): string {
  if (!scopeSummary) return labels.fallback;
  const spaceMap = new Map(spaces.map((s) => [s.id, s.name]));
  const spacePart =
    scopeSummary.allowedSpaceIds === "*"
      ? labels.allSpaces
      : scopeSummary.allowedSpaceIds.length === 1
        ? (spaceMap.get(scopeSummary.allowedSpaceIds[0]!) ?? labels.spacesCount(1))
        : labels.spacesCount(scopeSummary.allowedSpaceIds.length);
  const parts = [spacePart];
  if (scopeSummary.denyHardDelete) {
    parts.push(labels.noHardDelete);
  }
  return parts.join(" · ");
}

export function buildComposerHostOptions(
  adeKind: AdeKind,
  availableHosts?: readonly AdeKind[],
): readonly AdeKind[] {
  const unique = new Set<AdeKind>([DEFAULT_HOST_KIND]);
  for (const host of availableHosts ?? []) {
    const normalized = normalizeHostKind(host);
    if (normalized) unique.add(normalized);
  }
  if (adeKind) unique.add(normalizeHostKind(adeKind));
  return [...unique];
}

export function toEditorComposerDocs(documents: readonly ComposerDocumentOption[]) {
  return documents.map((d) => ({
    id: d.id,
    title: d.title,
    kind: d.kind,
    ...(d.spaceId ? { spaceId: d.spaceId } : {}),
    slug: d.slug ?? "",
    excerpt: d.excerpt ?? "",
  }));
}

export function AgentComposerMentionPills({
  docs,
  onRemove,
}: {
  readonly docs: readonly ComposerDocumentOption[];
  readonly onRemove: (id: ComposerDocumentOption["id"]) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (docs.length === 0) return null;

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-2"
      data-slot="composer-mention-pills"
    >
      {docs.map((doc) => (
        <span
          className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs font-medium text-foreground"
          data-mention-doc-id={doc.id}
          key={doc.id}
        >
          <AtSignIcon aria-hidden="true" className="size-3 text-muted-foreground" />
          <span className="max-w-44 truncate">{doc.title}</span>
          <button
            aria-label={t("agentControl.removeMentionAria", { title: doc.title })}
            className="ml-0.5 inline-flex size-3.5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => onRemove(doc.id)}
            type="button"
          >
            <CloseIcon className="size-2.5" />
          </button>
        </span>
      ))}
    </div>
  );
}
