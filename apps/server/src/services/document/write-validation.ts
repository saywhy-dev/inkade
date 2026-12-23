import {
  InkadeError,
  deduplicateTags,
  extractInlineTags,
  normalizeControlledSourceMetaRecord,
  normalizeTagKey,
  parseDocumentOnceCached,
  stripControlPlaneProperties,
  validateControlledCaptureSourceMetaRecord,
  validatePropertiesAgainstSchema,
  type ContentTrustTier,
  type DocumentKind,
  type HumanAgentActorType,
  type ParsedMarkdownDocument,
  type SCOPE_ACTIONS,
  type Space,
  type SpaceId,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  PROPERTY_SCHEMA_SCOPE_TYPES,
} from "@inkade/core";
import { assertDocumentFinalStateLimits } from "@inkade/core/validators";
import type { InkadeDbKernel, ObjectStore } from "@inkade/db";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  assertTrustTierAllowedForWrite,
  isWorkspaceOwnerPrincipal,
} from "../scope-guard.ts";

export function resolveEffectiveDocumentTags(
  explicitTags: readonly string[] | undefined,
  contentMarkdown: string | undefined,
  parsedInlineTags?: readonly string[],
): string[] {
  const inlineTags =
    parsedInlineTags ?? parseDocumentOnceCached(contentMarkdown ?? "").inlineTags;
  return deduplicateTags([
    ...(explicitTags ?? []),
    ...inlineTags,
  ]);
}

/** Inline Markdown tags are write targets too: only tags already on the document may be reused. */
export interface InlineTagWriteScopeOptions {
  readonly trustTier?: ContentTrustTier | undefined;
  readonly requiredAction?:
    | typeof SCOPE_ACTIONS.byKey.Write
    | typeof SCOPE_ACTIONS.byKey.Append
    | undefined;
  /** Pre-extracted inline tags from `parseDocumentOnce` for single-string document writes. */
  readonly parsedInlineTags?: readonly string[] | undefined;
}

function joinInlineTagSegments(
  markdown: string | readonly (string | undefined)[] | undefined,
): string {
  if (markdown === undefined) return "";
  if (typeof markdown === "string") return markdown;
  return markdown.filter((segment): segment is string => typeof segment === "string" && segment.length > 0).join("\n");
}

/**
 * Rejects inline `#tags` a write would persist but the token cannot write. Drafts and outline nodes
 * spread tags across several Markdown fields, so the segments are joined exactly like
 * `syncOutlineNodeContentEffectsSync` before extraction, and both persistence extractors are unioned
 * so a tag acknowledged by either one can never slip past the scope check.
 */
export function assertNewInlineTagsAllowed(
  principal: Principal,
  spaceId: SpaceId,
  existingTags: readonly string[],
  nextMarkdown: string | readonly (string | undefined)[] | undefined,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  options: InlineTagWriteScopeOptions = {},
): void {
  if (principal.scope.tagAllowlist === undefined) return;
  const inlineTags =
    typeof nextMarkdown === "string" && options.parsedInlineTags !== undefined
      ? new Set([...extractInlineTags(nextMarkdown), ...options.parsedInlineTags])
      : (() => {
          const markdown = joinInlineTagSegments(nextMarkdown);
          return new Set([
            ...extractInlineTags(markdown),
            ...parseDocumentOnceCached(markdown).inlineTags,
          ]);
        })();
  const existing = new Set(existingTags.map(normalizeTagKey).filter((t) => t.length > 0));
  for (const tag of inlineTags) {
    if (existing.has(normalizeTagKey(tag))) continue;
    assertScope(
      principal.scope,
      options.requiredAction ?? "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId,
        tags: [tag],
        ...(options.trustTier !== undefined ? { trustTier: options.trustTier } : {}),
      },
      allSpaces,
    );
  }
}

/**
 * Every explicit tag in `tags` is an independent write target: a mixed list like `["work","secret"]`
 * must fail when any entry is outside `tagAllowlist`, not merely require one allowed match.
 */
export function assertExplicitTagsAllowed(
  principal: Principal,
  spaceId: SpaceId,
  tags: readonly string[] | undefined,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  options: InlineTagWriteScopeOptions = {},
): void {
  if (principal.scope.tagAllowlist === undefined || !tags || tags.length === 0) return;
  for (const tag of tags) {
    assertScope(
      principal.scope,
      options.requiredAction ?? "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId,
        tags: [tag],
        ...(options.trustTier !== undefined ? { trustTier: options.trustTier } : {}),
      },
      allSpaces,
    );
  }
}

/**
 * Property-schema validation shared by REST, import, and sync document writes. Takes the object
 * store (not the whole kernel) so callers already narrowed to `kernel.object` stay lossless.
 */
export async function validateAndNormalizeDocumentProperties(
  objectStore: Pick<ObjectStore, "getPropertySchema">,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
  rawProperties: Record<string, unknown> | null | undefined,
): Promise<Record<string, unknown> | null | undefined> {
  const sanitized = stripControlPlaneProperties(rawProperties);
  if (sanitized === undefined || sanitized === null) return sanitized;

  const schema = await objectStore.getPropertySchema(workspaceId, {
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space,
    scopeId: spaceId,
  });
  if (!schema || schema.fields.length === 0) return { ...sanitized };

  const validation = validatePropertiesAgainstSchema(sanitized, schema.fields);
  if (!validation.valid) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      validation.errors.map((err) => err.message).join("; ") || "Invalid document properties",
      { errors: validation.errors },
    );
  }
  return validation.normalizedProperties;
}

export type PlanDocumentCreateWriteDeps = Pick<InkadeDbKernel, "object">;

export interface PlanDocumentCreateWriteInput {
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly contentMarkdown?: string | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly sourceUrl?: string | undefined;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  readonly actorType: HumanAgentActorType;
  readonly allSpaces: readonly Space[];
  readonly requiredAction?:
    | typeof SCOPE_ACTIONS.byKey.Write
    | typeof SCOPE_ACTIONS.byKey.Append
    | undefined;
  readonly enforceTrustTierWrite?: boolean | undefined;
  /** Optional pre-parsed Markdown document to eliminate redundant AST parsing. */
  readonly parsedDocument?: ParsedMarkdownDocument | undefined;
}

export interface PlannedDocumentWrite {
  readonly properties: Record<string, unknown> | null | undefined;
  readonly sourceMeta: Record<string, unknown> | null | undefined;
  readonly trustTier: ContentTrustTier;
}

/**
 * Validates and normalizes controlled capture metadata inside `sourceMeta` at the shared
 * write boundary so REST, Sync V3 push, and internal services enforce identical invariants.
 */
export function normalizeControlledDocumentSourceMeta(
  rawSourceMeta: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null | undefined {
  if (rawSourceMeta === undefined) return undefined;
  if (rawSourceMeta === null) return null;
  const check = validateControlledCaptureSourceMetaRecord(rawSourceMeta);
  if (!check.ok) {
    throw new InkadeError("VALIDATION_ERROR", check.message, { field: check.field });
  }
  return normalizeControlledSourceMetaRecord(rawSourceMeta);
}

async function prepareDocumentCreateHeader(
  deps: PlanDocumentCreateWriteDeps,
  principal: Principal,
  input: Omit<PlanDocumentCreateWriteInput, "contentMarkdown">,
): Promise<PlannedDocumentWrite> {
  const sourceMeta = normalizeControlledDocumentSourceMeta(input.sourceMeta);
  const properties = await validateAndNormalizeDocumentProperties(
    deps.object,
    principal.workspaceId,
    input.spaceId,
    input.properties,
  );
  const trustTier = deriveDocumentTrustTier(
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      kind: input.kind,
      sourceUrl: input.sourceUrl ?? null,
      sourceMeta: sourceMeta ?? null,
      properties: properties ?? null,
      lastEditedByType: input.actorType,
    },
    { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
  );
  return { properties, sourceMeta, trustTier };
}

export function assertCreateScope(
  principal: Principal,
  input: Omit<PlanDocumentCreateWriteInput, "contentMarkdown">,
  tagsForScope: readonly string[],
  trustTier: ContentTrustTier,
): void {
  const requiredAction = input.requiredAction ?? "write";
  assertExplicitTagsAllowed(principal, input.spaceId, input.tags, input.allSpaces, {
    trustTier,
    requiredAction,
  });
  assertScope(
    principal.scope,
    requiredAction,
    { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: input.spaceId, tags: tagsForScope, trustTier },
    input.allSpaces,
  );
}

export interface AuthorizeDocumentCreatePreflightOptions {
  /** Only true for new staged creations whose body has not been loaded yet. */
  readonly deferInlineOnlyTags?: boolean | undefined;
}

/**
 * Authorizes a document creation from header metadata before reading a staged blob body.
 * All header-decidable checks run through core `assertScope`; only a non-empty `tagAllowlist`
 * with zero explicit tags may defer tag matching until the actor's own body is inspected.
 */
export async function authorizeDocumentCreatePreflight(
  deps: PlanDocumentCreateWriteDeps,
  principal: Principal,
  input: Omit<PlanDocumentCreateWriteInput, "contentMarkdown">,
  options?: AuthorizeDocumentCreatePreflightOptions,
): Promise<PlannedDocumentWrite> {
  const header = await prepareDocumentCreateHeader(deps, principal, input);
  const explicitTags = input.tags ? [...new Set(input.tags)] : [];
  const requiredAction = input.requiredAction ?? "write";
  const allowlist = principal.scope.tagAllowlist;
  const deferTagMatch =
    options?.deferInlineOnlyTags === true &&
    explicitTags.length === 0 &&
    allowlist !== undefined &&
    allowlist.length > 0;
  if (deferTagMatch) {
    // Scope-local omission for header-only preflight; never returned or reused for writes.
    const { tagAllowlist: _deferredTagAllowlist, ...headerScope } = principal.scope;
    assertScope(
      headerScope,
      requiredAction,
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: input.spaceId, trustTier: header.trustTier },
      input.allSpaces,
    );
  } else {
    assertCreateScope(principal, input, explicitTags, header.trustTier);
  }
  if (input.enforceTrustTierWrite === true) {
    assertTrustTierAllowedForWrite(principal.scope, "document", header.trustTier);
  }
  return header;
}

/** One pre-write contract shared by REST, import, and sync document creation. */
export async function planDocumentCreateWrite(
  deps: PlanDocumentCreateWriteDeps,
  principal: Principal,
  input: PlanDocumentCreateWriteInput,
): Promise<PlannedDocumentWrite> {
  // Reject caller-supplied oversized titles/bodies before invoking Markdown parsing or DB reads.
  assertDocumentFinalStateLimits({
    title: input.title,
    contentMarkdown: input.contentMarkdown,
  });
  let parsedInlineTags: readonly string[] = [];
  if (input.parsedDocument) {
    parsedInlineTags = input.parsedDocument.inlineTags;
  } else if (input.contentMarkdown) {
    parsedInlineTags = parseDocumentOnceCached(input.contentMarkdown).inlineTags;
  }
  const effectiveTags = resolveEffectiveDocumentTags(
    input.tags,
    input.contentMarkdown,
    parsedInlineTags,
  );
  const header = await prepareDocumentCreateHeader(deps, principal, input);
  assertCreateScope(principal, input, effectiveTags, header.trustTier);
  assertNewInlineTagsAllowed(
    principal,
    input.spaceId,
    [],
    input.contentMarkdown,
    input.allSpaces,
    {
      trustTier: header.trustTier,
      requiredAction: input.requiredAction,
      parsedInlineTags,
    },
  );
  if (input.enforceTrustTierWrite === true) {
    assertTrustTierAllowedForWrite(principal.scope, "document", header.trustTier);
  }
  assertDocumentFinalStateLimits({ tags: effectiveTags });
  return header;
}
