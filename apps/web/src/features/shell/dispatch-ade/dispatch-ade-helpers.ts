import { buildDispatchPrompt } from "@inkade/ade-kit";
import {
  asDocumentId,
  BRIDGE_SESSION_STATUSES,
  CORE_ENTITY_TYPES,
  truncateText,
  type AdeKind,
  type AdeThreadBinding,
  type BridgeSessionRecord,
  type DocumentSummary,
  type EntityRef,
  type SelectionAnchor,
  ADE_THREAD_STATUSES,
  AGENT_STEERING_MODES,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import { z } from "zod";
import type {
  AgentComposerSubmitPayload,
  ComposerDocumentOption,
} from "../../agents/AgentComposerPanel.tsx";
import type { DispatchThreadTarget } from "../workspace-shell-store.ts";

export const SUGGESTION_MODE_INSTRUCTION =
  "[Track Changes] Propose reviewable suggestions or change proposals only; do not directly overwrite or silently replace the document body.";

const MAX_BRIDGE_PROMPT_CHARS = 4000;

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
  if (
    target &&
    target.target.entityType === CORE_ENTITY_TYPES.byKey.Document &&
    !options.some((item) => item.id === target.target.entityId)
  ) {
    options.unshift({
      id: asDocumentId(target.target.entityId),
      title: target.title,
      kind: target.nodeId ? "outline" : "article",
      ...(target.spaceId ? { spaceId: target.spaceId } : {}),
    });
  }
  return options;
}

export function buildDispatchInitialMentionedDocs(
  composerDocuments: readonly ComposerDocumentOption[],
  target: DispatchThreadTarget | null,
): ComposerDocumentOption[] {
  if (!target || target.target.entityType !== CORE_ENTITY_TYPES.byKey.Document) return [];
  const docId = asDocumentId(target.target.entityId);
  const matched = composerDocuments.find((doc) => doc.id === docId);
  return [
    matched ?? {
      id: docId,
      title: target.title,
      kind: target.nodeId ? "outline" : "article",
      ...(target.spaceId ? { spaceId: target.spaceId } : {}),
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
    target: target.target,
    targetTitle: target.title,
    ...(target.spaceId ? { spaceId: target.spaceId } : {}),
    ...(target.target.entityType === CORE_ENTITY_TYPES.byKey.Document
      ? {
          document: {
            id: asDocumentId(target.target.entityId),
            title: target.title,
            kind: target.nodeId ? "outline" : "article",
            ...(target.spaceId ? { spaceId: target.spaceId } : {}),
          },
        }
      : {}),
    node: target.nodeId
      ? { id: target.nodeId, contentMarkdown: target.excerpt, checked: false }
      : null,
    selectionAnchor: target.selectionAnchor,
    excerpt: target.excerpt,
    ...(extraInstructions ? { extraInstructions } : {}),
  });
}

function buildDispatchAdeExtraInstructions(input: {
  readonly prompt: string;
  readonly mentionedDocIds: readonly string[];
  readonly docsById: ReadonlyMap<string, ComposerDocumentOption>;
  readonly suggestionMode: boolean;
}): string {
  const parts: string[] = [];
  const trimmedPrompt = input.prompt.trim();
  if (trimmedPrompt) parts.push(trimmedPrompt);
  if (input.mentionedDocIds.length > 0) {
    const mentionSuffix = input.mentionedDocIds
      .map((docId) => `[[${input.docsById.get(docId)?.title ?? docId}]]`)
      .join(" ");
    parts.push(`@${mentionSuffix}`);
  }
  if (input.suggestionMode) parts.push(SUGGESTION_MODE_INSTRUCTION);
  return parts.join("\n");
}

export function buildDispatchAdeFullPrompt(input: {
  readonly target: DispatchThreadTarget;
  readonly payload: AgentComposerSubmitPayload;
  readonly docsById: ReadonlyMap<string, ComposerDocumentOption>;
}): string {
  const extraInstructions = buildDispatchAdeExtraInstructions({
    prompt: input.payload.prompt,
    mentionedDocIds: input.payload.mentionedDocIds,
    docsById: input.docsById,
    suggestionMode: input.payload.suggestionMode,
  });
  return buildTargetDispatchPrompt(
    input.target,
    input.payload.adeKind,
    extraInstructions || undefined,
  );
}

export function resolveDispatchTargetScopeKeys(target: DispatchThreadTarget | null): {
  readonly descriptionKey:
    | "dialogs.dispatchDescNode"
    | "dialogs.dispatchDescSelection"
    | "dialogs.dispatchDescDoc";
  readonly badgeKey: "dialogs.nodeBound" | "dialogs.selectionBound" | "dialogs.docBound";
} {
  if (target?.nodeId || target?.target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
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

function selectOnlineBridgeSession(
  sessions: readonly BridgeSessionRecord[],
  adeKind: AdeKind,
): BridgeSessionRecord | null {
  const online = sessions.filter((session) => session.status === BRIDGE_SESSION_STATUSES.byKey.Online);
  if (online.length === 0) return null;
  const normalized = adeKind.trim().toLowerCase();
  if (normalized && normalized !== "any") {
    return online.find((session) => session.adeKind === normalized) ?? null;
  }
  return online[0] ?? null;
}

export interface DispatchAdeEmbedHost {
  readonly canSpawnThread: boolean;
  readonly requestSpawnThread: (payload: {
    readonly documentId?: string | undefined;
    readonly documentTitle?: string | undefined;
    readonly target?: EntityRef | undefined;
    readonly entityTitle?: string | undefined;
    readonly nodeId?: string | null | undefined;
    readonly selectionAnchor?: SelectionAnchor | null | undefined;
    readonly prompt: string;
    readonly title: string;
  }) => Promise<unknown>;
}

export type DispatchAdeRoute = "embed" | "bridge" | "copy";

export interface DispatchAdeExecutionResult {
  readonly route: DispatchAdeRoute;
  readonly fullPrompt: string;
  readonly copied: boolean;
  readonly binding?: AdeThreadBinding | undefined;
  readonly bridgeSession?: BridgeSessionRecord | undefined;
}

export interface ExecuteDispatchAdeInput {
  readonly target: DispatchThreadTarget;
  readonly payload: AgentComposerSubmitPayload;
  readonly docsById: ReadonlyMap<string, ComposerDocumentOption>;
  readonly title?: string | undefined;
  readonly deepLink?: string | null | undefined;
}

export interface ExecuteDispatchAdeDeps {
  readonly client?: InkadeClient | undefined;
  readonly embedHost?: DispatchAdeEmbedHost | null | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly copyText: (text: string) => Promise<boolean>;
}

function buildBindingAnchorPayload(target: DispatchThreadTarget): Record<string, unknown> | null {
  return target.nodeId || target.selectionAnchor
    ? {
        ...(target.nodeId ? { nodeId: target.nodeId } : {}),
        ...(target.selectionAnchor ? { selectionAnchor: target.selectionAnchor } : {}),
      }
    : null;
}

/**
 * Routes a dispatch honestly: live Embed host spawn, live online Bridge push, or structured
 * clipboard copy. It never fabricates an unclaimed `thr_pending_*` placeholder binding.
 */
export async function executeDispatchAde(
  input: ExecuteDispatchAdeInput,
  deps: ExecuteDispatchAdeDeps,
): Promise<DispatchAdeExecutionResult> {
  const fullPrompt = buildDispatchAdeFullPrompt(input);
  const title = input.title?.trim() || input.target.title;

  if (deps.embedHost?.canSpawnThread) {
    await deps.embedHost.requestSpawnThread({
      target: input.target.target,
      entityTitle: input.target.title,
      ...(input.target.target.entityType === CORE_ENTITY_TYPES.byKey.Document
        ? {
            documentId: input.target.target.entityId,
            documentTitle: input.target.title,
          }
        : {}),
      ...(input.target.nodeId !== undefined ? { nodeId: input.target.nodeId } : {}),
      ...(input.target.selectionAnchor !== undefined
        ? { selectionAnchor: input.target.selectionAnchor }
        : {}),
      prompt: fullPrompt,
      title,
    });
    return { route: "embed", fullPrompt, copied: false };
  }

  const bridgeSession = selectOnlineBridgeSession(
    deps.onlineBridgeSessions ?? [],
    input.payload.adeKind,
  );
  if (bridgeSession && deps.client) {
    const binding = await deps.client.threadBindings.upsert({
      target: input.target.target,
      ...(input.target.spaceId ? { spaceId: input.target.spaceId } : {}),
      anchor: buildBindingAnchorPayload(input.target),
      adeKind: bridgeSession.adeKind,
      externalWorkspaceId: bridgeSession.workspacePath,
      externalThreadId: bridgeSession.externalThreadId,
      deepLink: input.deepLink?.trim() ? input.deepLink.trim() : null,
      title,
      status: ADE_THREAD_STATUSES.byKey.Running,
      lastSummary: truncateText(fullPrompt, MAX_BRIDGE_PROMPT_CHARS, ""),
      unreadResult: false,
    });
    await deps.client.threadBindings.steer(binding.id, {
      text: truncateText(fullPrompt, MAX_BRIDGE_PROMPT_CHARS),
      mode: AGENT_STEERING_MODES.byKey.Queued,
    });
    return { route: "bridge", fullPrompt, copied: false, binding, bridgeSession };
  }

  const copied = await deps.copyText(fullPrompt);
  return { route: "copy", fullPrompt, copied };
}
