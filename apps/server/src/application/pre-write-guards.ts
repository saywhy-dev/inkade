import {
  DOCUMENT_KINDS,
  InkadeError,
  parseDocumentOnceCached,
  type ContentTrustTier,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type ParsedMarkdownDocument,
  type ResolvedTaskCreateIntent,
  type ResolveTaskCreateIntentInput,
  type SCOPE_ACTIONS,
  type Space,
  type SpaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import type { Principal } from "../types.ts";
import {
  assertExplicitTagsAllowed,
  assertNewInlineTagsAllowed,
  normalizeControlledDocumentSourceMeta,
  validateAndNormalizeDocumentProperties,
} from "../services/document/write-validation.ts";
import { resolveUpdatedTrustTier } from "../services/document/trust-and-props.ts";
import {
  assertScope,
  assertTrustTierAllowedForWrite,
  isWorkspaceOwnerPrincipal,
  rethrowAsResourceNotFound,
} from "../services/scope-guard.ts";

/** Everything a document write must settle before it is allowed to take the SQLite write lock. */
export interface PreparedDocumentWrite {
  readonly properties: Record<string, unknown> | null | undefined;
  readonly trustTier: ContentTrustTier;
  /** Parsed exactly once here, then threaded into `createDocument` / `updateDocument`. */
  readonly parsedDocument: ParsedMarkdownDocument;
  /** Explicit tags unioned with the inline `#tags` the body introduces. */
  readonly effectiveTags: readonly string[];
}

const PREPARED_DOCUMENT_UPDATE_BRAND: unique symbol = Symbol("PreparedDocumentUpdate");

export interface VerifiedParsedDocument {
  readonly markdown: string;
  readonly parsed: ParsedMarkdownDocument;
}

export interface PreparedDocumentUpdate {
  readonly [PREPARED_DOCUMENT_UPDATE_BRAND]: true;
  readonly documentId: DocumentId;
  readonly expectedVersion: number;
  readonly properties: Record<string, unknown> | null | undefined;
  readonly sourceMeta: Record<string, unknown> | null | undefined;
  readonly trustTier: ContentTrustTier;
  readonly targetSpaceId: SpaceId;
  readonly contentMarkdown?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  /** Present only when the body changes; the store then skips its own parse entirely. */
  readonly parsedDocument?: ParsedMarkdownDocument | undefined;
}

/** Verifies at runtime that a guard token was minted by `prepareDocumentUpdateWrite`. */
export function assertPreparedDocumentUpdateBrand(
  prepared: PreparedDocumentUpdate,
): asserts prepared is PreparedDocumentUpdate {
  if (
    typeof prepared !== "object" ||
    prepared === null ||
    (prepared as { readonly [PREPARED_DOCUMENT_UPDATE_BRAND]?: unknown })[
      PREPARED_DOCUMENT_UPDATE_BRAND
    ] !== true
  ) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      "PreparedDocumentUpdate must be produced by prepareDocumentUpdateWrite",
    );
  }
}

export interface DocumentCreateWriteGuardInput {
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly tags?: readonly string[] | undefined;
  readonly contentMarkdown?: string | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  /** Optional pre-parsed Markdown document to skip main-thread re-parsing. */
  readonly parsedDocument?: ParsedMarkdownDocument | undefined;
  /** Pre-loaded space tree (import/sync reuse theirs); resolved from the kernel cache otherwise. */
  readonly allSpaces?: readonly Space[] | undefined;
  readonly requiredAction?:
    | typeof SCOPE_ACTIONS.byKey.Write
    | typeof SCOPE_ACTIONS.byKey.Append
    | undefined;
  /**
   * Defaults to enforcing `allowedTrustTiers`. Only privileged internal callers (audit rollback,
   * scheduler maintenance) may opt out, and they must enforce the tier themselves.
   */
  readonly skipTrustTierWriteCheck?: boolean | undefined;
}

export interface DocumentUpdateWriteGuardInput {
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly contentMarkdown?: string | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  /** Optional pre-parsed Markdown document to skip main-thread re-parsing. */
  readonly parsedDocument?: ParsedMarkdownDocument | undefined;
  readonly parsedMarkdown?: VerifiedParsedDocument | undefined;
}

type DocumentWriteGuardKernel = Pick<InkadeDbKernel, "object" | "getCachedWorkspaceSpaces">;

async function resolveWriteSpaces(
  kernel: DocumentWriteGuardKernel,
  principal: Principal,
  provided?: readonly Space[],
): Promise<readonly Space[]> {
  if (provided !== undefined) return provided;
  return kernel.getCachedWorkspaceSpaces(principal.workspaceId);
}

function resolveCreateTags(
  explicitTags: readonly string[] | undefined,
  parsed: ParsedMarkdownDocument,
): readonly string[] {
  return [...new Set([...(explicitTags ?? []), ...parsed.inlineTags])];
}

/**
 * Single pre-write contract for every document creation ingress (REST, MCP, import, sync):
 * one Markdown parse, control-plane property stripping, space property-schema validation,
 * trust-tier derivation, 6-mouth scope, inline `#tag` allowlist and `allowedTrustTiers`.
 */
export async function prepareDocumentCreateWrite(
  kernel: DocumentWriteGuardKernel,
  principal: Principal,
  input: DocumentCreateWriteGuardInput,
): Promise<PreparedDocumentWrite> {
  const allSpaces = await resolveWriteSpaces(kernel, principal, input.allSpaces);
  const parsedDocument = input.parsedDocument ?? parseDocumentOnceCached(input.contentMarkdown ?? "");
  const properties = await validateAndNormalizeDocumentProperties(
    kernel.object,
    principal.workspaceId,
    input.spaceId,
    input.properties,
  );
  const trustTier = deriveDocumentTrustTier(
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      kind: input.kind,
      sourceUrl: input.sourceUrl ?? null,
      sourceMeta: input.sourceMeta ?? null,
      properties: properties ?? null,
      lastEditedByType: principal.actorType,
    },
    { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
  );
  const requiredAction = input.requiredAction ?? "write";
  const effectiveTags = resolveCreateTags(input.tags, parsedDocument);

  assertScope(
    principal.scope,
    requiredAction,
    { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: input.spaceId, tags: effectiveTags, trustTier },
    allSpaces,
  );
  assertNewInlineTagsAllowed(
    principal,
    input.spaceId,
    [],
    input.contentMarkdown,
    allSpaces,
    { trustTier, requiredAction, parsedInlineTags: parsedDocument.inlineTags },
  );
  if (input.skipTrustTierWriteCheck !== true) {
    assertTrustTierAllowedForWrite(principal.scope, "document", trustTier);
  }

  return { properties, trustTier, parsedDocument, effectiveTags };
}

/**
 * Single pre-write contract for document updates: optimistic state checks, 6-mouth scope on the
 * current and target space (including `currentDoc.trustTier`), explicit tag and inline `#tag`
 * allowlists, missing/archived target space checks, property schema validation, and monotonic
 * trust-tier non-widening. Note: post-edit `allowedTrustTiers` is intentionally NOT enforced here
 * because an `owner_authored`-scoped API token (`actorType: "agent"`) must still be able to edit
 * an existing `owner_authored` document while monotonically downgrading it to `agent_authored`.
 */
export async function prepareDocumentUpdateWrite(
  kernel: DocumentWriteGuardKernel,
  principal: Principal,
  currentDoc: DocumentRecord,
  input: DocumentUpdateWriteGuardInput,
  allSpaces: readonly Space[],
): Promise<PreparedDocumentUpdate> {
  const nextMarkdown = input.contentMarkdown;
  if (
    nextMarkdown !== undefined &&
    input.parsedMarkdown !== undefined &&
    input.parsedMarkdown.markdown !== nextMarkdown
  ) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      "Prepared parsedDocument does not match input.contentMarkdown",
    );
  }
  if (currentDoc.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${currentDoc.id}" is in trash and must be restored before updating`,
    );
  }
  if (
    currentDoc.kind === DOCUMENT_KINDS.byKey.Outline &&
    nextMarkdown !== undefined &&
    nextMarkdown !== currentDoc.contentMarkdown
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Outline documents must be mutated via outline node operations",
    );
  }

  // A document hidden by scope must be indistinguishable from an absent one.
  const documentNotFound = `Document "${currentDoc.id}" not found`;
  const movedTargetSpaceId =
    input.spaceId !== undefined && input.spaceId !== currentDoc.spaceId
      ? input.spaceId
      : undefined;
  const targetSpaceId = input.spaceId ?? currentDoc.spaceId;
  const targetSpace =
    movedTargetSpaceId !== undefined
      ? allSpaces.find((space) => space.id === movedTargetSpaceId)
      : undefined;
  let parsedNext: ParsedMarkdownDocument | undefined;
  try {
    assertScope(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: currentDoc.spaceId,
        tags: currentDoc.tags,
        trustTier: currentDoc.trustTier,
      },
      allSpaces,
    );
    if (movedTargetSpaceId !== undefined) {
      assertScope(
        principal.scope,
        "write",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          spaceId: movedTargetSpaceId,
          tags: input.tags ?? currentDoc.tags,
          trustTier: currentDoc.trustTier,
        },
        allSpaces,
      );
    }
    if (input.tags !== undefined) {
      assertExplicitTagsAllowed(
        principal,
        targetSpaceId,
        input.tags,
        allSpaces,
        { trustTier: currentDoc.trustTier },
      );
      assertScope(
        principal.scope,
        "write",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          spaceId: targetSpaceId,
          tags: input.tags,
          trustTier: currentDoc.trustTier,
        },
        allSpaces,
      );
    }
    if (nextMarkdown !== undefined) {
      parsedNext = input.parsedMarkdown?.parsed ?? parseDocumentOnceCached(nextMarkdown);
      assertNewInlineTagsAllowed(
        principal,
        targetSpaceId,
        currentDoc.tags,
        nextMarkdown,
        allSpaces,
        { trustTier: currentDoc.trustTier, parsedInlineTags: parsedNext.inlineTags },
      );
    }
  } catch (error) {
    rethrowAsResourceNotFound(error, documentNotFound);
  }
  // Missing target space is a genuine "Space not found" (not the document-hidden mask, which
  // assertScope already raised inside the try above when the target is outside token scope).
  if (movedTargetSpaceId !== undefined) {
    if (!targetSpace) {
      throw new InkadeError("NOT_FOUND", `Space "${movedTargetSpaceId}" not found`);
    }
    if (targetSpace.archivedAt !== null) {
      throw new InkadeError("CONFLICT", `Target space "${movedTargetSpaceId}" is archived`);
    }
  }

  const properties = await validateAndNormalizeDocumentProperties(
    kernel.object,
    principal.workspaceId,
    targetSpaceId,
    input.properties,
  );
  const sourceMeta = normalizeControlledDocumentSourceMeta(input.sourceMeta);
  const trustTier = resolveUpdatedTrustTier(currentDoc, principal.actorType, {
    sourceUrl: input.sourceUrl,
    sourceMeta,
    properties,
    isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal),
  });

  return {
    [PREPARED_DOCUMENT_UPDATE_BRAND]: true,
    documentId: currentDoc.id,
    expectedVersion: currentDoc.version,
    properties,
    sourceMeta,
    trustTier,
    targetSpaceId,
    ...(nextMarkdown !== undefined ? { contentMarkdown: nextMarkdown } : {}),
    ...(input.tags !== undefined ? { tags: [...input.tags] } : {}),
    ...(parsedNext !== undefined ? { parsedDocument: parsedNext } : {}),
  };
}

/**
 * Unified inline `#tag` guard for outline nodes: REST outline mutations, Import Hub
 * `materializeImportedOutline`, and Sync Push outline ops all land here, and each Markdown segment
 * is joined exactly like `syncOutlineNodeContentEffectsSync` before extraction.
 */
export function assertOutlineInlineTagsForWrite(
  principal: Principal,
  action: typeof SCOPE_ACTIONS.byKey.Append | typeof SCOPE_ACTIONS.byKey.Write,
  doc: Pick<DocumentRecord, "spaceId" | "tags" | "trustTier">,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  markdownSegments: readonly (string | undefined)[],
): void {
  assertNewInlineTagsAllowed(principal, doc.spaceId, doc.tags, markdownSegments, allSpaces, {
    trustTier: doc.trustTier,
    requiredAction: action,
  });
}

/**
 * Lock-free task quick-syntax resolution. `WorkStore` receives the already-resolved fields and
 * never re-parses the title inside the write transaction.
 */
export async function prepareTaskCreateIntent(
  input: ResolveTaskCreateIntentInput,
): Promise<ResolvedTaskCreateIntent> {
  const { resolveTaskCreateIntent } = await import("@inkade/core/schedule-runtime");
  return resolveTaskCreateIntent(input);
}
