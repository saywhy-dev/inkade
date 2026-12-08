import { buildDispatchPrompt } from "@inkade/ade-kit";
import type { AdeKind, AdeThreadBinding, DocumentSummary } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import { z } from "zod";
import type {
  AgentComposerSubmitPayload,
  ComposerDocumentOption,
} from "../../agents/AgentComposerPanel.tsx";
import type { DispatchThreadTarget } from "../workspace-shell-store.ts";

export interface DispatchAdeFormValues {
  title: string;
  deepLink: string;
}

export function buildDispatchAdeSchema(messages: {
  readonly required: string;
  readonly urlInvalid: string;
}) {
  return z.object({
    title: z.string().trim().min(1, messages.required),
    deepLink: z
      .string()
      .trim()
      .refine((val) => !val || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+/.test(val), {
        message: messages.urlInvalid,
      }),
  });
}

export function buildDispatchComposerDocuments(
  docs: readonly DocumentSummary[] | undefined,
  target: DispatchThreadTarget | null,
): ComposerDocumentOption[] {
  const options: ComposerDocumentOption[] = (docs ?? [])
    .filter((doc) => doc.trashedAt === null)
    .map((doc) => ({
      id: doc.id,
      title: doc.title,
      kind: doc.kind,
      spaceId: doc.spaceId,
    }));
  if (target && !options.some((item) => item.id === target.documentId)) {
    options.unshift({
      id: target.documentId,
      title: target.documentTitle,
      kind: target.nodeId ? "outline" : "article",
    });
  }
  return options;
}

export function buildDispatchInitialMentionedDocs(
  composerDocuments: readonly ComposerDocumentOption[],
  target: DispatchThreadTarget | null,
): ComposerDocumentOption[] {
  if (!target) return [];
  const matched = composerDocuments.find((doc) => doc.id === target.documentId);
  return [
    matched ?? {
      id: target.documentId,
      title: target.documentTitle,
      kind: target.nodeId ? "outline" : "article",
    },
  ];
}

export function buildTargetDispatchPrompt(
  target: DispatchThreadTarget,
  adeKind: AdeKind,
  extraInstructions?: string,
): string {
  return buildDispatchPrompt({
    adeKind,
    document: {
      id: target.documentId,
      title: target.documentTitle,
      kind: target.nodeId ? "outline" : "article",
    },
    node: target.nodeId
      ? { id: target.nodeId, contentMarkdown: target.excerpt, checked: false }
      : null,
    selectionAnchor: target.selectionAnchor,
    excerpt: target.excerpt,
    ...(extraInstructions ? { extraInstructions } : {}),
  });
}

export function resolveDispatchTargetScopeKeys(target: DispatchThreadTarget | null): {
  readonly descriptionKey:
    | "dialogs.dispatchDescNode"
    | "dialogs.dispatchDescSelection"
    | "dialogs.dispatchDescDoc";
  readonly badgeKey: "dialogs.nodeBound" | "dialogs.selectionBound" | "dialogs.docBound";
} {
  if (target?.nodeId) {
    return { descriptionKey: "dialogs.dispatchDescNode", badgeKey: "dialogs.nodeBound" };
  }
  if (target?.selectionAnchor) {
    return {
      descriptionKey: "dialogs.dispatchDescSelection",
      badgeKey: "dialogs.selectionBound",
    };
  }
  return { descriptionKey: "dialogs.dispatchDescDoc", badgeKey: "dialogs.docBound" };
}

export async function upsertDispatchBinding(
  client: InkadeClient,
  args: {
    readonly target: DispatchThreadTarget;
    readonly formValues: DispatchAdeFormValues;
    readonly payload: AgentComposerSubmitPayload;
    readonly docsById: ReadonlyMap<string, ComposerDocumentOption>;
  },
): Promise<{ readonly binding: AdeThreadBinding; readonly fullPrompt: string }> {
  const { target, formValues, payload, docsById } = args;
  const externalThreadId = `thr_pending_${Date.now().toString(36)}`;
  const mentionSuffix =
    payload.mentionedDocIds.length > 0
      ? payload.mentionedDocIds
          .map((docId) => `[[${docsById.get(docId)?.title ?? docId}]]`)
          .join(" ")
      : "";
  const structuredPrompt = [
    payload.prompt.trim(),
    mentionSuffix ? `@${mentionSuffix}` : "",
    payload.suggestionMode ? "[Track Changes]" : "",
  ]
    .filter(Boolean)
    .join(" ")
    .trim();

  const binding = await client.threadBindings.upsert({
    documentId: target.documentId,
    nodeId: target.nodeId ?? null,
    selectionAnchor: target.selectionAnchor ?? null,
    adeKind: payload.adeKind,
    externalThreadId,
    deepLink: formValues.deepLink.trim() ? formValues.deepLink.trim() : null,
    title: formValues.title.trim() || target.documentTitle,
    status: "queued",
    lastSummary: structuredPrompt || target.excerpt.slice(0, 280) || null,
    unreadResult: false,
  });

  const extraInstructions = [payload.prompt.trim(), mentionSuffix].filter(Boolean).join("\n");
  const fullPrompt = buildTargetDispatchPrompt(
    target,
    payload.adeKind,
    extraInstructions || undefined,
  );
  return { binding, fullPrompt };
}
