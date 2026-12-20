import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  truncateText,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type ClaimThreadBindingInput,
  type CreateOutlineNodeInput,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type EntityCommentId,
  type EntityRef,
  type MatchedProjectScopeRule,
  type OutlineNode,
  type OutlineNodeId,
  type ProjectId,
  type ProjectRecord,
  type ProjectScopeRule,
  type ProjectScopeRuleCandidate,
  type SelectionAnchor,
  type SpaceId,
  type TaskId,
  type TaskRecord,
  type ThreadBindingId,
} from "@inkade/core";
import { buildDispatchPrompt, type DispatchReferenceContext } from "./prompts.ts";
import { truncateAssistantSummary } from "./thread-sync-patch.ts";

const MAX_DERIVED_BINDING_TITLE_CHARS = 80;

export {
  appendThreadReplyToOutline,
  saveThreadReplyAsArticle,
  type AppendReplyToOutlineInput,
  type SaveReplyAsArticleInput,
} from "./dispatch-publish.ts";

export interface AdeKitEntityStore {
  readonly documents: {
    get(documentId: DocumentId): Promise<DocumentRecord>;
    create(input: {
      readonly spaceId: SpaceId;
      readonly kind: DocumentKind;
      readonly title: string;
      readonly contentMarkdown?: string | undefined;
      readonly tags?: readonly string[] | undefined;
      readonly pinned?: boolean | undefined;
    }): Promise<DocumentRecord>;
  };
  readonly outlineNodes: {
    list(documentId: DocumentId): Promise<readonly OutlineNode[]>;
    create(input: CreateOutlineNodeInput): Promise<OutlineNode>;
  };
  readonly tasks?: {
    get(taskId: TaskId): Promise<TaskRecord>;
  } | undefined;
  readonly projects?: {
    get(projectId: ProjectId): Promise<ProjectRecord>;
  } | undefined;
  readonly threadBindings: {
    claim(bindingId: ThreadBindingId, input: ClaimThreadBindingInput): Promise<AdeThreadBinding>;
  };
}

export interface OutlineNodeHierarchy {
  readonly node: OutlineNode | null;
  readonly ancestors: readonly OutlineNode[];
  readonly children: readonly OutlineNode[];
}

export interface ParsedBindingAnchor {
  readonly documentId: DocumentId | null;
  readonly nodeId: OutlineNodeId | null;
  readonly commentId: EntityCommentId | null;
  readonly selectionAnchor: SelectionAnchor | null;
}

/**
 * Safely extracts optional document/node/comment/selection anchor metadata from a binding's JSON anchor.
 */
export function parseBindingAnchor(
  anchor: Readonly<Record<string, unknown>> | null | undefined,
): ParsedBindingAnchor {
  if (!anchor || typeof anchor !== "object") {
    return { documentId: null, nodeId: null, commentId: null, selectionAnchor: null };
  }
  const documentId =
    typeof anchor.documentId === "string" && anchor.documentId.length > 0
      ? asDocumentId(anchor.documentId)
      : null;
  const nodeId =
    typeof anchor.nodeId === "string" && anchor.nodeId.length > 0
      ? asOutlineNodeId(anchor.nodeId)
      : null;
  const commentId =
    typeof anchor.commentId === "string" && anchor.commentId.length > 0
      ? (anchor.commentId as EntityCommentId)
      : null;

  const rawSelection =
    anchor.selectionAnchor && typeof anchor.selectionAnchor === "object"
      ? (anchor.selectionAnchor as Record<string, unknown>)
      : typeof anchor.quote === "string"
        ? anchor
        : null;
  const selectionAnchor: SelectionAnchor | null =
    rawSelection && typeof rawSelection.quote === "string" && rawSelection.quote.length > 0
      ? {
          quote: rawSelection.quote,
          ...(typeof rawSelection.headingSlug === "string" && rawSelection.headingSlug.length > 0
            ? { headingSlug: rawSelection.headingSlug }
            : {}),
          ...(typeof rawSelection.startOffset === "number"
            ? { startOffset: rawSelection.startOffset }
            : {}),
          ...(typeof rawSelection.endOffset === "number"
            ? { endOffset: rawSelection.endOffset }
            : {}),
        }
      : null;

  return { documentId, nodeId, commentId, selectionAnchor };
}

/**
 * Extracts the target node's ancestor chain and active direct children from an outline node list.
 */
export function buildOutlineHierarchy(
  nodes: readonly OutlineNode[],
  nodeId: OutlineNodeId | null | undefined,
): OutlineNodeHierarchy {
  if (!nodeId) {
    return { node: null, ancestors: [], children: [] };
  }
  const activeNodes = nodes.filter((n) => n.deletedAt === null);
  const byId = new Map(activeNodes.map((n) => [n.id, n] as const));
  const node = byId.get(nodeId) ?? null;
  if (!node) {
    return { node: null, ancestors: [], children: [] };
  }

  const ancestors: OutlineNode[] = [];
  const visited = new Set<OutlineNodeId>([node.id]);
  let cursor = node.parentNodeId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const parent = byId.get(cursor);
    if (!parent) break;
    ancestors.unshift(parent);
    cursor = parent.parentNodeId;
  }

  const children = activeNodes
    .filter((n) => n.parentNodeId === node.id)
    .sort((a, b) => (a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0));

  return { node, ancestors, children };
}

export interface QueuedClaimPromptInput {
  readonly binding: Pick<
    AdeThreadBinding,
    "id" | "spaceId" | "target" | "targetTitle" | "anchor" | "title" | "lastSummary"
  >;
  readonly document?: Pick<DocumentRecord, "id" | "spaceId" | "kind" | "title" | "dailyDate"> | null | undefined;
  readonly task?:
    | Pick<
        TaskRecord,
        | "id"
        | "spaceId"
        | "projectId"
        | "taskKey"
        | "title"
        | "descriptionMarkdown"
        | "assigneeId"
        | "delegatedBindingId"
        | "dueDate"
        | "scheduledDate"
      >
    | null
    | undefined;
  readonly project?:
    | Pick<ProjectRecord, "id" | "spaceId" | "slug" | "keyPrefix" | "name" | "summary" | "status">
    | null
    | undefined;
  readonly node?: Pick<OutlineNode, "id" | "contentMarkdown" | "checked"> | null | undefined;
  readonly ancestors?: readonly Pick<OutlineNode, "id" | "contentMarkdown">[] | undefined;
  readonly children?: readonly Pick<OutlineNode, "id" | "contentMarkdown">[] | undefined;
  readonly references?: readonly DispatchReferenceContext[] | undefined;
  readonly projectRule?:
    | (Pick<ProjectScopeRule, "id"> & {
        readonly defaultInboxSpaceId?: SpaceId | undefined;
        readonly defaultResearchSpaceId?: SpaceId | undefined;
        readonly extraInstructions?: string | undefined;
      })
    | null
    | undefined;
  readonly extraInstructions?: string | undefined;
}

/**
 * Builds the dispatch prompt used when an ADE claims a `queued` `AdeThreadBinding`.
 */
export function buildQueuedClaimPrompt(input: QueuedClaimPromptInput): string {
  const {
    binding,
    document,
    task,
    project,
    node,
    ancestors,
    children,
    references,
    projectRule,
    extraInstructions,
  } = input;
  const anchorMeta = parseBindingAnchor(binding.anchor);
  const combinedExtra = [
    binding.lastSummary && binding.lastSummary !== node?.contentMarkdown
      ? `Queued note: ${binding.lastSummary}`
      : null,
    extraInstructions ?? null,
  ]
    .filter((item): item is string => Boolean(item && item.trim()))
    .join(" | ");

  return buildDispatchPrompt({
    target: binding.target,
    targetTitle: binding.targetTitle ?? binding.title,
    spaceId: binding.spaceId,
    commentId: anchorMeta.commentId,
    document: document ?? null,
    task: task ?? null,
    project: project ?? null,
    node: node ?? null,
    ancestors,
    children,
    selectionAnchor: anchorMeta.selectionAnchor,
    references,
    projectRule: projectRule ?? null,
    ...(combinedExtra ? { extraInstructions: combinedExtra } : {}),
  });
}

export interface QueuedThreadSpawnResult {
  readonly externalThreadId: string;
  readonly externalWorkspaceId?: string | null | undefined;
  readonly deepLink?: string | null | undefined;
  readonly status?: AdeThreadStatus | undefined;
  readonly lastSummary?: string | null | undefined;
}

export interface ClaimQueuedBindingOptions<
  TRule extends ProjectScopeRuleCandidate = ProjectScopeRuleCandidate,
> {
  readonly matchedRule?: MatchedProjectScopeRule<TRule> | null | undefined;
  readonly promptOverride?: string | undefined;
  readonly extraInstructions?: string | undefined;
  readonly references?: readonly DispatchReferenceContext[] | undefined;
  readonly fallbackDocument?: DocumentRecord | undefined;
  readonly fallbackTask?: TaskRecord | undefined;
  readonly fallbackProject?: ProjectRecord | undefined;
}

export interface ClaimQueuedBindingContext<
  TRule extends ProjectScopeRuleCandidate = ProjectScopeRuleCandidate,
> {
  readonly binding: AdeThreadBinding;
  readonly target: EntityRef;
  readonly document: DocumentRecord | null;
  readonly task: TaskRecord | null;
  readonly project: ProjectRecord | null;
  readonly node: OutlineNode | null;
  readonly prompt: string;
  readonly title: string;
  readonly matchedRule: MatchedProjectScopeRule<TRule> | null;
}

async function resolveBindingTargetRecords(
  store: Pick<AdeKitEntityStore, "documents" | "outlineNodes" | "tasks" | "projects">,
  binding: AdeThreadBinding,
  options: ClaimQueuedBindingOptions<ProjectScopeRuleCandidate>,
): Promise<{
  document: DocumentRecord | null;
  task: TaskRecord | null;
  project: ProjectRecord | null;
  hierarchy: OutlineNodeHierarchy;
}> {
  const anchorMeta = parseBindingAnchor(binding.anchor);
  const { entityType, entityId } = binding.target;
  let document: DocumentRecord | null = options.fallbackDocument ?? null;
  let task: TaskRecord | null = options.fallbackTask ?? null;
  let project: ProjectRecord | null = options.fallbackProject ?? null;
  let hierarchy: OutlineNodeHierarchy = { node: null, ancestors: [], children: [] };

  if (entityType === CORE_ENTITY_TYPES.byKey.Task && !task && store.tasks) {
    task = await store.tasks.get(asTaskId(entityId));
  } else if (entityType === CORE_ENTITY_TYPES.byKey.Project && !project && store.projects) {
    project = await store.projects.get(asProjectId(entityId));
  } else if (entityType === CORE_ENTITY_TYPES.byKey.Document || entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    const docId =
      entityType === CORE_ENTITY_TYPES.byKey.Document ? asDocumentId(entityId) : anchorMeta.documentId;
    if (!document && docId) {
      document = await store.documents.get(docId);
    }
    const targetNodeId =
      entityType === CORE_ENTITY_TYPES.byKey.OutlineNode ? asOutlineNodeId(entityId) : anchorMeta.nodeId;
    if (document?.kind === DOCUMENT_KINDS.byKey.Outline && targetNodeId) {
      const nodes = await store.outlineNodes.list(document.id);
      hierarchy = buildOutlineHierarchy(nodes, targetNodeId);
    }
  }

  return { document, task, project, hierarchy };
}

/**
 * Resolves entity context for a `queued` `AdeThreadBinding`, spawns a live host
 * thread via `spawner`, and atomically claims the binding on the Inkade server.
 */
export async function claimQueuedBindingWithSpawner<
  TRule extends ProjectScopeRuleCandidate = ProjectScopeRuleCandidate,
>(
  store: Pick<AdeKitEntityStore, "documents" | "outlineNodes" | "tasks" | "projects" | "threadBindings">,
  binding: AdeThreadBinding,
  spawner: (ctx: ClaimQueuedBindingContext<TRule>) => Promise<QueuedThreadSpawnResult>,
  options: ClaimQueuedBindingOptions<TRule> = {},
): Promise<{
  readonly binding: AdeThreadBinding;
  readonly threadId: string;
  readonly prompt: string;
}> {
  const { document, task, project, hierarchy } = await resolveBindingTargetRecords(
    store,
    binding,
    options,
  );

  const matchedRule = options.matchedRule ?? null;
  const prompt =
    options.promptOverride?.trim() ||
    buildQueuedClaimPrompt({
      binding,
      document,
      task,
      project,
      node: hierarchy.node,
      ancestors: hierarchy.ancestors,
      children: hierarchy.children,
      references: options.references,
      projectRule: matchedRule?.rule ?? null,
      extraInstructions: options.extraInstructions,
    });

  const derivedTitle =
    binding.title.trim() ||
    truncateText(hierarchy.node?.contentText.trim() ?? "", MAX_DERIVED_BINDING_TITLE_CHARS, "") ||
    truncateText(hierarchy.node?.contentMarkdown.trim() ?? "", MAX_DERIVED_BINDING_TITLE_CHARS, "") ||
    task?.title ||
    project?.name ||
    document?.title ||
    binding.targetTitle ||
    binding.target.entityId;

  const spawned = await spawner({
    binding,
    target: binding.target,
    document,
    task,
    project,
    node: hierarchy.node,
    prompt,
    title: derivedTitle,
    matchedRule,
  });

  const claimed = await store.threadBindings.claim(binding.id, {
    externalThreadId: spawned.externalThreadId,
    ...(spawned.externalWorkspaceId !== undefined
      ? { externalWorkspaceId: spawned.externalWorkspaceId }
      : {}),
    ...(spawned.deepLink !== undefined ? { deepLink: spawned.deepLink } : {}),
    status: spawned.status ?? "running",
    ...(spawned.lastSummary !== undefined
      ? { lastSummary: truncateAssistantSummary(spawned.lastSummary) }
      : {}),
  });

  return {
    binding: claimed,
    threadId: spawned.externalThreadId,
    prompt,
  };
}
