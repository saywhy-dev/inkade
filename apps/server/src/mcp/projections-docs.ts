import { MCP_RESPONSE_FORMATS } from "@inkade/core";
import type {
  OpenEntityType,
  AdeThreadBinding,
  ArtifactHtmlValidationResult,
  AuditLogRecord,
  ContextPack,
  DocumentArtifact,
  DocumentArtifactSummary,
  DocumentRevision,
  DocumentRevisionSummary,
  DocumentTemplate,
  GetViewerContextResult,
  McpResponseFormat,
  PropertySchemaValidationResult,
  RenderedContextPack,
  RevisionDiffResult,
  SemanticSearchMode,
  WakeEnvelope,
} from "@inkade/core";
import { redactSensitiveSecrets } from "../lib/redact-secrets.ts";
import { buildSpacePathIndex } from "../lib/space-tree-utils.ts";
import type { AttachmentUploadSpec } from "../services/attachment-service.ts";
import type { WhoAmIScopeResult } from "../services/token-service.ts";
import {
  type McpFieldProjectionPolicy,
  isNonNull,
  isTruthy,
  projectEntityByPolicy,
  projectSpaceForMcp,
} from "./projections.ts";
import { projectThreadBindingForMcp } from "./projections-entities.ts";

export const DOCUMENT_ARTIFACT_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  documentId: "concise",
  title: "concise",
  htmlSource: "omitted:large_html_payload_not_echoed_in_receipts",
  capabilities: "concise",
  sources: "omitted:summarized_as_sourcesCount",
  fallbackMarkdown: "omitted:large_markdown_fallback_not_echoed_in_receipts",
  heightPx: "concise",
  sha256: "concise",
  version: "concise",
  createdAt: "omitted:compact_receipt_uses_updatedAt",
  updatedAt: "concise",
  deletedAt: "omitted:deleted_artifacts_not_returned",
} satisfies Record<keyof DocumentArtifact, McpFieldProjectionPolicy>;

export function projectArtifactForMcp(
  artifact: DocumentArtifact | DocumentArtifactSummary,
): Record<string, unknown> {
  const fullArtifact: DocumentArtifact = {
    ...artifact,
    htmlSource: "htmlSource" in artifact ? artifact.htmlSource : "",
    deletedAt: "deletedAt" in artifact ? artifact.deletedAt : null,
  };
  return projectEntityByPolicy(fullArtifact, DOCUMENT_ARTIFACT_MCP_FIELD_POLICY, "concise", {
    extras: { sourcesCount: artifact.sources.length },
  });
}

export function projectDocumentRevisionForMcp(
  rev: DocumentRevision | DocumentRevisionSummary,
): Record<string, unknown> {
  return {
    id: rev.id,
    version: rev.version,
    ...("contentChars" in rev ? { contentChars: rev.contentChars } : {}),
    changeSummary: rev.changeSummary,
    actorType: rev.actorType,
    actorId: rev.actorId,
    batchId: rev.batchId,
    createdAt: rev.createdAt,
  };
}

export function projectRevisionDiffForMcp(diff: RevisionDiffResult): Record<string, unknown> {
  return {
    additions: diff.additions,
    deletions: diff.deletions,
    hunks: diff.hunks.map((hunk) => ({
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines: [...hunk.lines],
    })),
    unifiedPatch: diff.unifiedPatch,
  };
}

export function projectContextPackSummaryForMcp(pack: ContextPack): Record<string, unknown> {
  return {
    id: pack.id,
    slug: pack.slug,
    name: pack.name,
    description: pack.description,
    maxTokens: pack.maxTokens,
    uri: `inkade://pack/${pack.slug}`,
  };
}

export function projectRenderedContextPackForMcp(
  rendered: RenderedContextPack,
): Record<string, unknown> {
  const { workspaceId: _omitWorkspaceId, ...safePack } = rendered.pack;
  return {
    pack: safePack,
    uri: rendered.uri,
    slug: rendered.pack.slug,
    name: rendered.pack.name,
    renderedMarkdown: rendered.renderedMarkdown,
    totalTokens: rendered.totalTokens,
    budgetTokens: rendered.budgetTokens,
    truncated: rendered.truncated,
    omittedCount: rendered.omittedCount,
    truncatedCount: rendered.truncatedCount,
    breakdown: rendered.breakdown.map((entry) => ({ ...entry })),
    items: rendered.items.map((item) => ({ ...item })),
  };
}

export function projectTemplateSummaryForMcp(tpl: DocumentTemplate): Record<string, unknown> {
  return {
    id: tpl.id,
    name: tpl.name,
    kind: tpl.kind,
    description: tpl.description,
    isDefaultDaily: tpl.isDefaultDaily,
    updatedAt: tpl.updatedAt,
  };
}

export function projectUploadSpecForMcp(
  spec: AttachmentUploadSpec,
  documentId?: string | null,
) {
  return {
    uploadUrl: spec.uploadUrl,
    method: spec.method,
    maxBytes: spec.maxBytes,
    ...(documentId !== undefined ? { documentId } : {}),
    filename: spec.filename,
    mimeType: spec.mimeType,
  };
}

export function projectSchemaValidationForMcp(
  validation: PropertySchemaValidationResult,
): Record<string, unknown> {
  return {
    valid: validation.valid,
    errors: validation.errors.map((issue) => ({ ...issue })),
    warnings: validation.warnings.map((issue) => ({ ...issue })),
    missingRequired: [...validation.missingRequired],
    normalizedProperties: { ...validation.normalizedProperties },
  };
}

export function projectWhoAmIScopeForMcp(
  info: WhoAmIScopeResult,
  activeToolsets: readonly string[],
) {
  const pathById = buildSpacePathIndex(info.visibleSpaces);
  return {
    principalKind: info.principalKind,
    tokenId: info.tokenId,
    tokenName: info.tokenName,
    userId: info.userId,
    scope: { ...info.scope } as Record<string, unknown>,
    visibleSpaceIds: info.visibleSpaces.map((s) => s.id as string),
    visibleSpaces: info.visibleSpaces.map((space) =>
      projectSpaceForMcp(space, pathById, "concise"),
    ),
    effectiveSummary: info.effectiveSummary,
    activeToolsets: [...activeToolsets],
  };
}

export function projectViewerContextForMcp(
  res: GetViewerContextResult,
):
  | { readonly visible: true; readonly context: Record<string, unknown> }
  | { readonly visible: false; readonly reason: string } {
  if (res.visible) {
    return { visible: true, context: { ...res.context } };
  }
  return { visible: false, reason: res.reason };
}

export interface ProjectableSearchHit {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly entitySubtype?: string | null | undefined;
  readonly documentId: string | null;
  readonly nodeId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly spaceId: string;
  readonly kind?: string | null | undefined;
  readonly title: string;
  readonly snippet: string;
  readonly tags?: readonly string[] | undefined;
  readonly score?: number | undefined;
  readonly keywordScore?: number | undefined;
  readonly semanticScore?: number | undefined;
  readonly matchSource?: SemanticSearchMode | undefined;
  readonly headingPath?: string | null | undefined;
  readonly chunkId?: string | null | undefined;
  readonly updatedAt?: string | undefined;
  readonly trustTier: string;
  readonly untrustedDataNotice?: string | undefined;
}

const SEARCH_HIT_MCP_FIELD_POLICY: Record<
  keyof ProjectableSearchHit,
  McpFieldProjectionPolicy
> = {
  entityType: "concise",
  entityId: "concise",
  entitySubtype: "detailed",
  documentId: "concise",
  nodeId: "concise",
  projectId: "concise",
  spaceId: "concise",
  kind: "concise",
  title: "concise",
  snippet: "concise",
  tags: "detailed",
  score: "detailed",
  keywordScore: "detailed",
  semanticScore: "detailed",
  matchSource: "detailed",
  headingPath: "detailed",
  chunkId: "detailed",
  updatedAt: "detailed",
  trustTier: "concise",
  untrustedDataNotice: "concise",
};

export function projectSearchHitForMcp(
  hit: ProjectableSearchHit,
  format: McpResponseFormat = "concise",
  options?: { readonly includeScoreInConcise?: boolean | undefined },
): Record<string, unknown> {
  const uri = hit.documentId
    ? `inkade://doc/${hit.documentId}`
    : hit.entityType && hit.entityId
      ? `inkade://entity/${hit.entityType}/${hit.entityId}`
      : undefined;
  const projected = projectEntityByPolicy(hit, SEARCH_HIT_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      documentId: isNonNull,
      projectId: isNonNull,
      kind: isNonNull,
      nodeId: (value, _e, activeFormat) =>
        activeFormat === MCP_RESPONSE_FORMATS.byKey.Detailed ? value !== undefined : isTruthy(value),
      untrustedDataNotice: isTruthy,
    },
    extras: uri ? { uri } : undefined,
  });
  if (format === MCP_RESPONSE_FORMATS.byKey.Concise && options?.includeScoreInConcise) {
    if (hit.score !== undefined) projected.score = hit.score;
    if (hit.matchSource !== undefined) projected.matchSource = hit.matchSource;
  }
  return projected;
}

export function projectRequestHumanDecisionResultForMcp(res: {
  readonly binding: AdeThreadBinding;
  readonly questionId: string;
}): Record<string, unknown> {
  return {
    binding: projectThreadBindingForMcp(res.binding, "detailed"),
    decision: { questionId: res.questionId },
    targetType: res.binding.target.entityType,
    targetId: res.binding.target.entityId,
  };
}

const MAX_MCP_DIAGNOSTIC_CHARS = 800;

const MCP_SENSITIVE_SQL_OR_PATH_PATTERNS: readonly RegExp[] = [
  /\b(token|secret|password|cookie)\s*[:=]\s*["']?[^\s"'`,;}\]]+/i,
  /\bSQLITE_[A-Z_]+\b/,
  /\b(?:UNIQUE|PRIMARY KEY|FOREIGN KEY|CHECK|NOT NULL)\s+constraint failed/i,
  /\b(?:SELECT|INSERT|UPDATE|DELETE)\s+[^;\n]*\b(?:FROM|INTO|SET)\b/i,
  /^\s*at\s+.*(?::\d+:\d+|\([^)]+\))\s*$/m,
  /\bat\s+[^\s(]+\s*\([^)]*:\d+:\d+\)/,
  /\/(?:Users|home|var|tmp|opt|etc)\/[^\s):"',;]+/,
  /[A-Za-z]:\\[^\s):"',;]+/,
];

const LEADING_ERROR_CODE_RE = /^([A-Za-z][A-Za-z0-9_.-]{1,47})\b/;
const DISALLOWED_LEADING_CODES = new Set(["SELECT", "INSERT", "UPDATE", "DELETE", "Bearer", "Authorization"]);

function hasSensitiveDiagnosticContent(raw: string, afterSecretRedaction: string): boolean {
  if (afterSecretRedaction !== raw) return true;
  return MCP_SENSITIVE_SQL_OR_PATH_PATTERNS.some((pattern) => pattern.test(raw));
}

function redactMcpDiagnosticText(raw: string): string {
  const afterSecrets = redactSensitiveSecrets(raw);
  if (hasSensitiveDiagnosticContent(raw, afterSecrets)) {
    const match = LEADING_ERROR_CODE_RE.exec(raw.trim());
    const candidate = match?.[1];
    const isSafeCode =
      candidate !== undefined &&
      !candidate.startsWith("SQLITE_") &&
      !DISALLOWED_LEADING_CODES.has(candidate) &&
      !candidate.includes("sk-") &&
      !candidate.includes("ink_");
    return isSafeCode ? `${candidate} [REDACTED]` : "[REDACTED]";
  }
  return afterSecrets.length > MAX_MCP_DIAGNOSTIC_CHARS
    ? `${afterSecrets.slice(0, MAX_MCP_DIAGNOSTIC_CHARS)}...`
    : afterSecrets;
}

export function projectWakeEventForMcp(wake: WakeEnvelope): Record<string, unknown> {
  return {
    id: wake.id,
    bindingId: wake.bindingId,
    target: wake.target,
    targetTitle: wake.targetTitle,
    ...(wake.commentId !== undefined ? { commentId: wake.commentId } : {}),
    ...(wake.rootWakeId !== undefined ? { rootWakeId: wake.rootWakeId } : {}),
    hop: wake.hop,
    targetAdeKind: wake.targetAdeKind,
    targetExternalThreadId: wake.targetExternalThreadId,
    targetWorkspacePath: wake.targetWorkspacePath,
    ...(wake.targetTokenId !== undefined ? { targetTokenId: wake.targetTokenId } : {}),
    senderKind: wake.senderKind,
    senderName: wake.senderName,
    reason: wake.reason,
    summary: wake.summary,
    formattedPromptText: wake.formattedPromptText,
    sourcePayload: { ...wake.sourcePayload },
    deliveryStatus: wake.deliveryStatus,
    attemptCount: wake.attemptCount,
    ...(wake.lastError !== undefined
      ? { lastError: wake.lastError === null ? null : redactMcpDiagnosticText(wake.lastError) }
      : {}),
    createdAt: wake.createdAt,
    deliveredAt: wake.deliveredAt,
    ackedAt: wake.ackedAt,
  };
}

export function projectArtifactValidationForMcp(
  validation: ArtifactHtmlValidationResult,
): Record<string, unknown> {
  return {
    valid: validation.valid,
    byteSize: validation.byteSize,
    title: validation.title,
    errors: [...validation.errors],
    warnings: [...validation.warnings],
  };
}

export function projectAuditLogForMcp(log: AuditLogRecord): Record<string, unknown> {
  return {
    id: log.id,
    principalKind: log.principalKind,
    tokenId: log.tokenId,
    tokenName: log.tokenName,
    transport: log.transport,
    action: log.action,
    resource: log.resource,
    spaceId: log.spaceId,
    documentId: log.documentId ?? null,
    entityType: log.entityType,
    entityId: log.entityId,
    decision: log.decision,
    reason: typeof log.reason === "string" ? redactMcpDiagnosticText(log.reason) : log.reason,
    summary: log.summary,
    createdAt: log.createdAt,
    ...(log.entityVersionBefore !== undefined
      ? { entityVersionBefore: log.entityVersionBefore }
      : {}),
    ...(log.entityVersionAfter !== undefined
      ? { entityVersionAfter: log.entityVersionAfter }
      : {}),
    ...(log.beforeRevisionId !== undefined ? { beforeRevisionId: log.beforeRevisionId } : {}),
    ...(log.afterRevisionId !== undefined ? { afterRevisionId: log.afterRevisionId } : {}),
    ...(log.diffPreview !== undefined
      ? {
          diffPreview: log.diffPreview
            ? {
                oldSnippet: redactMcpDiagnosticText(log.diffPreview.oldSnippet),
                newSnippet: redactMcpDiagnosticText(log.diffPreview.newSnippet),
              }
            : log.diffPreview,
        }
      : {}),
    ...(log.reversible !== undefined ? { reversible: log.reversible } : {}),
    ...(log.irreversibleReason !== undefined
      ? {
          irreversibleReason:
            typeof log.irreversibleReason === "string"
              ? redactMcpDiagnosticText(log.irreversibleReason)
              : log.irreversibleReason,
        }
      : {}),
    ...(log.batchId !== undefined ? { batchId: log.batchId } : {}),
    ...(log.executionMode !== undefined ? { executionMode: log.executionMode } : {}),
    ...(log.reversedByAuditId !== undefined ? { reversedByAuditId: log.reversedByAuditId } : {}),
    ...(log.undoPayload !== undefined ? { undoPayload: log.undoPayload } : {}),
  };
}
