import {
  CORE_ENTITY_TYPES,
  resolveCancelAckTimeoutMs,
  truncateText,
  WAKE_REASONS,
  type AdeKind,
  type DocumentKind,
  type DocumentRecord,
  type EntityCommentId,
  type EntityRef,
  type EntityType,
  type MatchedProjectScopeRule,
  type OutlineNode,
  type OutlineNodeId,
  type ProjectRecord,
  type ProjectScopeRule,
  type ProjectScopeRuleCandidate,
  type SelectionAnchor,
  type Space,
  type SpaceId,
  type TaskRecord,
  type TokenScope,
  type WakeEnvelope,
} from "@inkade/core";

export interface DispatchReferenceContext {
  readonly id: string;
  readonly entityType?: EntityType | undefined;
  readonly kind?: DocumentKind | EntityType | "node" | "thread" | undefined;
  readonly title: string;
  readonly snippet?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly nodeId?: OutlineNodeId | null | undefined;
}

export interface DispatchPromptInput {
  readonly adeKind?: AdeKind | undefined;
  readonly target?: EntityRef | undefined;
  readonly targetTitle?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly commentId?: EntityCommentId | null | undefined;
  readonly wake?: Pick<
    WakeEnvelope,
    "id" | "reason" | "summary" | "commentId" | "rootWakeId" | "hop" | "target" | "targetTitle"
  > | null | undefined;
  readonly document?: (Pick<DocumentRecord, "id" | "title"> & {
    readonly spaceId?: SpaceId | undefined;
    readonly kind?: DocumentKind | undefined;
    readonly dailyDate?: string | null | undefined;
  }) | null | undefined;
  readonly task?: Pick<
    TaskRecord,
    | "id" | "spaceId" | "projectId" | "taskKey" | "title"
    | "descriptionMarkdown" | "assigneeId" | "delegatedBindingId" | "dueDate" | "scheduledDate"
  > | null | undefined;
  readonly project?: Pick<
    ProjectRecord,
    "id" | "spaceId" | "slug" | "keyPrefix" | "name" | "summary" | "status"
  > | null | undefined;
  readonly node?: Pick<OutlineNode, "id" | "contentMarkdown" | "checked"> | null | undefined;
  readonly ancestors?: readonly Pick<OutlineNode, "id" | "contentMarkdown">[] | undefined;
  readonly children?: readonly Pick<OutlineNode, "id" | "contentMarkdown">[] | undefined;
  readonly selectionAnchor?: SelectionAnchor | null | undefined;
  readonly excerpt?: string | undefined;
  readonly references?: readonly DispatchReferenceContext[] | undefined;
  readonly projectRule?: (Pick<ProjectScopeRule, "id"> & {
    readonly defaultInboxSpaceId?: SpaceId | undefined;
    readonly defaultResearchSpaceId?: SpaceId | undefined;
    readonly extraInstructions?: string | undefined;
  }) | null | undefined;
  readonly extraInstructions?: string | undefined;
}

/**
 * Formats an entity reference as its canonical on-demand MCP resource URI.
 */
export function formatEntityResourceUri(target: EntityRef): string {
  return `inkade://entity/${target.entityType}/${target.entityId}`;
}

/**
 * Formats structured `@` mention reference objects into a prompt context section.
 */
export function formatReferenceContextBlock(
  references: readonly DispatchReferenceContext[],
): string {
  if (references.length === 0) return "";
  const lines: string[] = ["## Referenced Context (@mentions)"];
  for (const ref of references) {
    const kindLabel = ref.kind ?? ref.entityType ?? "entity";
    const metaParts = [kindLabel, `id=${ref.id}`];
    if (ref.spaceId) metaParts.push(`spaceId=${ref.spaceId}`);
    if (ref.nodeId) metaParts.push(`nodeId=${ref.nodeId}`);
    lines.push(`- @${ref.title} (${metaParts.join(", ")})`);
    if (ref.snippet && ref.snippet.trim().length > 0) {
      const compactSnippet = truncateText(ref.snippet.replace(/\s+/g, " ").trim(), 320, "");
      lines.push(`  > ${compactSnippet}`);
    }
  }
  return lines.join("\n");
}

/**
 * Generates concise, high-signal system instructions describing allowed spaces, entity types,
 * progressive schema discovery, and dual-track task accountability rules.
 */
export function buildAgentContextPrompt(
  scope: TokenScope,
  visibleSpaces: readonly Pick<Space, "id" | "name" | "slug">[],
  extraInstructions?: string,
  matchedRule?: MatchedProjectScopeRule<ProjectScopeRuleCandidate> | null,
): string {
  const writableSet = new Set(matchedRule?.writableSpaceIds ?? []);
  const readonlySet = new Set(matchedRule?.readonlySpaceIds ?? []);

  const spaceSummary =
    visibleSpaces.length === 0
      ? "none"
      : visibleSpaces
          .map((s) => {
            const access = writableSet.has(s.id)
              ? " [writable]"
              : readonlySet.has(s.id)
                ? " [read-only]"
                : "";
            return `${s.name} (${s.slug}, id=${s.id})${access}`;
          })
          .join(", ");

  const lines = [
    "Inkade Enterprise Kernel V2 workspace is connected.",
    `- Permission level: ${scope.permission} (hard delete: ${scope.denyHardDelete ? "blocked" : "allowed"})`,
    `- Visible spaces: ${spaceSummary}`,
    scope.allowedEntityTypes
      ? `- Allowed entity types: ${
          scope.allowedEntityTypes.length > 0
            ? scope.allowedEntityTypes.join(", ")
            : "(none - fail-closed)"
        }`
      : null,
    scope.tagAllowlist && scope.tagAllowlist.length > 0
      ? `- Required tag allowlist: ${scope.tagAllowlist.join(", ")}`
      : null,
    matchedRule?.rule.defaultInboxSpaceId
      ? `- Default inbox spaceId: ${matchedRule.rule.defaultInboxSpaceId}`
      : null,
    matchedRule?.rule.defaultResearchSpaceId
      ? `- Default research spaceId: ${matchedRule.rule.defaultResearchSpaceId}`
      : null,
    "- Call `discover_schema` first to inspect active workflow states, tags, projects, and custom entity property schemas before querying or mutating records.",
    "- Read entities on demand via `inkade://entity/{type}/{id}` or `query_entities` rather than loading full workspace dumps into context.",
    "- Respect dual-track task accountability: `assigneeId` tracks human ownership while `delegatedBindingId` tracks delegated agent execution.",
    "- Mutate outlines via node-level tools, tasks/projects via `manage_task` / `manage_project`, and long-form findings as `article` documents.",
    matchedRule?.rule.extraInstructions
      ? `- Matched project rule (${matchedRule.rule.id}): ${matchedRule.rule.extraInstructions}`
      : null,
    extraInstructions ? `- Additional instructions: ${extraInstructions}` : null,
  ].filter((line): line is string => line !== null);

  return lines.join("\n");
}

function resolveDispatchTarget(input: DispatchPromptInput): EntityRef {
  if (input.target) return input.target;
  if (input.wake?.target) return input.wake.target;
  if (input.task) return { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: input.task.id };
  if (input.project) return { entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: input.project.id };
  if (input.node && input.document) {
    return { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: input.node.id };
  }
  if (input.document) return { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: input.document.id };
  throw new Error(
    "buildDispatchPrompt requires a target EntityRef, wake envelope, task, project, or document.",
  );
}

function resolveDispatchTitle(input: DispatchPromptInput, target: EntityRef): string {
  return (
    input.targetTitle?.trim() ||
    input.wake?.targetTitle?.trim() ||
    input.task?.title?.trim() ||
    input.project?.name?.trim() ||
    input.document?.title?.trim() ||
    `${target.entityType}:${target.entityId}`
  );
}

function resolveTaskSummary(input: DispatchPromptInput, title: string): string {
  if (input.wake?.summary?.trim()) return input.wake.summary.trim();
  if (input.node?.contentMarkdown.trim()) return input.node.contentMarkdown.trim();
  if (input.task?.descriptionMarkdown?.trim()) return input.task.descriptionMarkdown.trim();
  if (input.project?.summary?.trim()) return input.project.summary.trim();
  if (input.excerpt?.trim()) return input.excerpt.trim();
  if (input.selectionAnchor?.quote.trim()) return input.selectionAnchor.quote.trim();
  return title;
}

function resolveEffectiveSpaceId(input: DispatchPromptInput): SpaceId | undefined {
  return input.spaceId ?? input.task?.spaceId ?? input.project?.spaceId ?? input.document?.spaceId;
}

function appendPromptContextSections(lines: string[], input: DispatchPromptInput): void {
  if (input.ancestors && input.ancestors.length > 0) {
    lines.push("", "## Outline Context (Ancestors)");
    for (const ancestor of input.ancestors) {
      lines.push(`- ${ancestor.contentMarkdown.trim()} (nodeId: ${ancestor.id})`);
    }
  }
  if (input.children && input.children.length > 0) {
    lines.push("", "## Existing Sub-items");
    for (const child of input.children) {
      lines.push(`- ${child.contentMarkdown.trim()} (nodeId: ${child.id})`);
    }
  }
  if (input.selectionAnchor) {
    lines.push("", "## Selection Anchor", `- Quote: ${JSON.stringify(input.selectionAnchor.quote)}`);
    if (input.selectionAnchor.headingSlug) {
      lines.push(`- Heading slug: ${input.selectionAnchor.headingSlug}`);
    }
  }
  if (input.references && input.references.length > 0) {
    const refBlock = formatReferenceContextBlock(input.references);
    if (refBlock) lines.push("", refBlock);
  }
}

function appendTaskProjectCoordinateLines(lines: string[], input: DispatchPromptInput): void {
  if (input.task) {
    lines.push(`- taskId: ${input.task.id}`);
    if (input.task.taskKey) lines.push(`- taskKey: ${input.task.taskKey}`);
    if (input.task.projectId) lines.push(`- projectId: ${input.task.projectId}`);
    if (input.task.assigneeId) lines.push(`- assigneeId: ${input.task.assigneeId}`);
    if (input.task.delegatedBindingId) lines.push(`- delegatedBindingId: ${input.task.delegatedBindingId}`);
  }
  if (input.project) {
    lines.push(`- projectId: ${input.project.id}`, `- projectKeyPrefix: ${input.project.keyPrefix}`);
  }
}

function appendCallbackCoordinateLines(
  lines: string[],
  input: DispatchPromptInput,
  target: EntityRef,
  resourceUri: string,
  effectiveCommentId: EntityCommentId | null,
): void {
  const effectiveSpaceId = resolveEffectiveSpaceId(input);
  lines.push(
    "",
    "## Inkade Callback Coordinates",
    `- targetEntityType: ${target.entityType}`,
    `- targetEntityId: ${target.entityId}`,
    `- resourceUri: ${resourceUri}`,
  );
  if (effectiveSpaceId) lines.push(`- spaceId: ${effectiveSpaceId}`);
  if (input.document) {
    lines.push(`- documentId: ${input.document.id}`);
    if (input.document.kind) lines.push(`- kind: ${input.document.kind}`);
    if (input.document.dailyDate) lines.push(`- dailyDate: ${input.document.dailyDate}`);
  }
  if (input.node) lines.push(`- nodeId: ${input.node.id}`);
  appendTaskProjectCoordinateLines(lines, input);
  if (effectiveCommentId) lines.push(`- commentId: ${effectiveCommentId}`);
  if (input.wake) {
    lines.push(`- wakeId: ${input.wake.id}`, `- wakeReason: ${input.wake.reason}`, `- wakeHop: ${input.wake.hop}`);
    if (input.wake.rootWakeId) lines.push(`- rootWakeId: ${input.wake.rootWakeId}`);
  }
  if (input.adeKind) lines.push(`- adeKind: ${input.adeKind}`);
  if (input.projectRule?.defaultResearchSpaceId) {
    lines.push(`- defaultResearchSpaceId: ${input.projectRule.defaultResearchSpaceId}`);
  }
  if (input.projectRule?.defaultInboxSpaceId) {
    lines.push(`- defaultInboxSpaceId: ${input.projectRule.defaultInboxSpaceId}`);
  }
}

function appendDiscoveryAndGuidanceLines(
  lines: string[],
  input: DispatchPromptInput,
  target: EntityRef,
  resourceUri: string,
  effectiveCommentId: EntityCommentId | null,
): void {
  lines.push(
    "",
    "## Discovery & Reporting Back",
    "- Call `discover_schema` first if you need workspace workflow state IDs, tags, or custom property keys.",
    `- Read the latest target payload on demand from resource URI \`${resourceUri}\`.`,
  );
  if (input.wake?.reason === WAKE_REASONS.byKey.CancelRequested) {
    const cancelTimeoutMs = resolveCancelAckTimeoutMs(input.adeKind);
    lines.push(
      `- Cancellation requested: stop active work safely, summarize partial state, and confirm cancellation via \`manage_thread_binding\` within ${Math.round(cancelTimeoutMs / 1000)}s.`,
    );
  }
  if (effectiveCommentId) {
    lines.push(`- Reply directly in the discussion thread via \`reply_comment_thread\` (commentId="${effectiveCommentId}").`);
  }
  if (input.node && input.document) {
    lines.push(
      `- Append concise conclusions as child nodes under parentNodeId="${input.node.id}" on documentId="${input.document.id}".`,
    );
  } else if (target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    lines.push(
      `- Update progress or completion on task "${target.entityId}" using \`manage_task\`; keep human \`assigneeId\` intact alongside \`delegatedBindingId\`.`,
    );
  } else if (target.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    lines.push(
      `- Update project status or milestones on project "${target.entityId}" using \`manage_project\` or \`manage_task\`.`,
    );
  } else if (input.document) {
    lines.push(
      `- Write findings back to documentId="${input.document.id}" via section patch or create a linked article.`,
    );
  }
  lines.push("- For long-form research reports, create an `article` document and link it via `manage_entity_link`.");
  if (input.projectRule?.extraInstructions) {
    lines.push(`- Project rule guidance: ${input.projectRule.extraInstructions}`);
  }
  if (input.extraInstructions) {
    lines.push(`- Additional instructions: ${input.extraInstructions}`);
  }
}

/**
 * Builds an agent dispatch prompt with entity-agnostic Inkade V2 callback coordinates,
 * schema-discovery instructions, and target-appropriate callback guidance.
 */
export function buildDispatchPrompt(input: DispatchPromptInput): string {
  const target = resolveDispatchTarget(input);
  const title = resolveDispatchTitle(input, target);
  const taskSummary = resolveTaskSummary(input, title);
  const effectiveCommentId = input.commentId ?? input.wake?.commentId ?? null;
  const resourceUri = formatEntityResourceUri(target);
  const targetLabel = input.document?.kind ?? target.entityType;

  const lines: string[] = [
    `Work on this request dispatched from Inkade (${targetLabel}: "${title}"):`,
    "",
    `> ${taskSummary || "(empty item)"}`,
  ];

  appendPromptContextSections(lines, input);
  appendCallbackCoordinateLines(lines, input, target, resourceUri, effectiveCommentId);
  appendDiscoveryAndGuidanceLines(lines, input, target, resourceUri, effectiveCommentId);

  return lines.join("\n");
}

/**
 * Formats an `inkade.wake.v2` envelope into a concise ADE prompt carrying target coordinates,
 * wake lineage (`rootWakeId`, `hop`), and comment/task/cancel semantics.
 */
export function buildWakeDispatchPrompt(
  wake: Pick<
    WakeEnvelope,
    | "id"
    | "reason"
    | "senderKind"
    | "senderName"
    | "summary"
    | "target"
    | "targetTitle"
    | "commentId"
    | "bindingId"
    | "rootWakeId"
    | "hop"
    | "targetAdeKind"
  >,
  extraInstructions?: string,
): string {
  return buildDispatchPrompt({
    adeKind: wake.targetAdeKind ?? undefined,
    target: wake.target,
    targetTitle: wake.targetTitle,
    commentId: wake.commentId ?? null,
    wake: {
      id: wake.id,
      reason: wake.reason,
      summary: `[${wake.senderKind}:${wake.senderName}] ${wake.summary}`,
      commentId: wake.commentId ?? null,
      rootWakeId: wake.rootWakeId ?? null,
      hop: wake.hop,
      target: wake.target,
      targetTitle: wake.targetTitle,
    },
    extraInstructions,
  });
}
