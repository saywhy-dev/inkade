import {
  AUDIT_PRINCIPAL_KINDS,
  buildLibraryDocumentCursorKey,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  computeGuidanceContentHash,
  decodeBoundCursor,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  encodeBoundCursor,
  InkadeError,
  intersectEntityTypePatterns,
  resolveLibrarySortSpec,
  validatePropertiesAgainstSchema,
  type ActorType,
  type BoundCursorSortEntry,
  type ContentTrustTier,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PaginatedDocumentListResponse,
  type PropertySchemaValidationResult,
  type SpaceId,
  BOUND_CURSOR_DOMAINS,
  CORE_ENTITY_TYPES,
  LIBRARY_PROJECTION_SORT_FIELDS,
  PROPERTY_SCHEMA_SCOPE_TYPES,
} from "@inkade/core";
import type { ListDocumentsOptions } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { deriveDocumentTrustTier, pickLeastTrustedTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  isWorkspaceOwnerPrincipal,
  loadAuthorizedDocument,
} from "../scope-guard.ts";
import {
  publishDocumentChangeAfterCommit,
  type AttestOwnerDocumentInput,
  type DocumentServiceDeps,
} from "./types.ts";

export function resolveUpdatedTrustTier(
  current: DocumentRecord,
  actorType: ActorType,
  overrides?: {
    readonly sourceUrl?: string | null | undefined;
    readonly sourceMeta?: Record<string, unknown> | null | undefined;
    readonly properties?: Record<string, unknown> | null | undefined;
    readonly isWorkspaceOwner?: boolean | undefined;
  },
): ContentTrustTier {
  const derived = deriveDocumentTrustTier(
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      kind: current.kind,
      sourceUrl: overrides?.sourceUrl !== undefined ? overrides.sourceUrl : current.sourceUrl,
      sourceMeta: overrides?.sourceMeta !== undefined ? overrides.sourceMeta : current.sourceMeta,
      properties: overrides?.properties !== undefined ? overrides.properties : current.properties,
      lastEditedByType: actorType,
    },
    overrides?.isWorkspaceOwner !== undefined
      ? { isWorkspaceOwner: overrides.isWorkspaceOwner }
      : undefined,
  );
  return current.trustTier ? pickLeastTrustedTier([current.trustTier, derived]) : derived;
}

export async function getSchemaValidationHintsOp(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  spaceId: SpaceId,
  properties: Readonly<Record<string, unknown>> | null | undefined,
): Promise<PropertySchemaValidationResult | null> {
  const schema = await deps.kernel.object.getPropertySchema(principal.workspaceId, {
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space,
    scopeId: spaceId,
  });
  if (!schema || schema.fields.length === 0) {
    return null;
  }
  const validation = validatePropertiesAgainstSchema(properties, schema.fields);
  if (validation.warnings.length === 0 && validation.missingRequired.length === 0) {
    return null;
  }
  return validation;
}

export type ListDocumentsServiceOptions = ListDocumentsOptions & {
  readonly q?: string | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
};

function buildDocumentCursorContext(workspaceId: string, resolved: ListDocumentsOptions) {
  const scopeHash = computeBoundCursorScopeHash({
    workspaceId,
    spaceIds: resolved.spaceIds,
    allowedEntityTypes: resolved.allowedEntityTypes,
    tagAllowlist: resolved.tagAllowlist,
    allowedTrustTiers: resolved.allowedTrustTiers,
    includeSystem: resolved.includeSystem,
  });
  const spec = resolveLibrarySortSpec({
    sortBy: resolved.sortBy,
    sortDir: resolved.sortDir,
    trashedOnly: resolved.trashedOnly,
  });
  const sort: readonly BoundCursorSortEntry[] = spec.cursorSort;
  const fingerprint = computeDocumentListFingerprint({
    scopeHash,
    spaceId: resolved.spaceId,
    kind: resolved.kind,
    tag: resolved.tag,
    tags: resolved.tags,
    pinnedOnly: resolved.pinnedOnly,
    includeTrashed: resolved.includeTrashed,
    trashedOnly: resolved.trashedOnly,
    unreadOnly: resolved.unreadOnly,
    captureSource: resolved.captureSource,
    captureOriginGroup: resolved.captureOriginGroup,
    query: resolved.query,
    sort,
  });
  return { spec, sort, fingerprint };
}

function validateDocumentCursorOrThrow(
  workspaceId: string,
  resolved: ListDocumentsOptions,
  cursor: string,
): void {
  const { spec, sort, fingerprint } = buildDocumentCursorContext(workspaceId, resolved);
  const payload = decodeBoundCursor(cursor, {
    domain: BOUND_CURSOR_DOMAINS.byKey.Documents,
    fingerprint,
    sort,
    keyLength: sort.length,
  });
  if (spec.isTrash) {
    const [trashedAt, id] = payload.key;
    if (typeof trashedAt !== "string" || typeof id !== "string") {
      throw new InkadeError("VALIDATION_ERROR", "Invalid trash document cursor key");
    }
    return;
  }
  if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt) {
    const [pinnedVal, updatedAt, id] = payload.key;
    if ((pinnedVal !== 0 && pinnedVal !== 1) || typeof updatedAt !== "string" || typeof id !== "string") {
      throw new InkadeError("VALIDATION_ERROR", "Invalid document cursor key");
    }
    return;
  }
  if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.CreatedAt) {
    const [pinnedVal, createdAt, updatedAt, id] = payload.key;
    if (
      (pinnedVal !== 0 && pinnedVal !== 1) ||
      typeof createdAt !== "string" ||
      typeof updatedAt !== "string" ||
      typeof id !== "string"
    ) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid document cursor key");
    }
    return;
  }
  const [primaryVal, updatedAt, id] = payload.key;
  if (typeof primaryVal !== "string" || typeof updatedAt !== "string" || typeof id !== "string") {
    throw new InkadeError("VALIDATION_ERROR", "Invalid document cursor key");
  }
}

function encodeNextDocumentCursor(
  workspaceId: string,
  resolved: ListDocumentsOptions,
  doc: DocumentSummary,
  spaceNameById: ReadonlyMap<SpaceId, string>,
): string {
  const { spec, sort, fingerprint } = buildDocumentCursorContext(workspaceId, resolved);
  return encodeBoundCursor({
    domain: BOUND_CURSOR_DOMAINS.byKey.Documents,
    fingerprint,
    sort,
    key: buildLibraryDocumentCursorKey(doc, spec, spaceNameById),
  });
}

async function prepareListDocumentOptions(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  options?: ListDocumentsServiceOptions,
): Promise<{
  readonly resolved: ListDocumentsOptions;
  readonly spaceNameById: ReadonlyMap<SpaceId, string>;
} | null> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);

  if (options?.spaceId) {
    assertScope(
      principal.scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: options.spaceId },
      allSpaces,
    );
  }

  const scopeFilter = buildScopeFilter(principal, allSpaces);
  let isEmpty = scopeFilter.isEmpty;

  let spaceIds = scopeFilter.spaceIds;
  if (options?.spaceIds) {
    if (options.spaceIds.length === 0) {
      spaceIds = [];
      isEmpty = true;
    } else if (spaceIds) {
      const allowedSet = new Set(spaceIds);
      spaceIds = options.spaceIds.filter((id) => allowedSet.has(id));
      if (spaceIds.length === 0) isEmpty = true;
    } else {
      spaceIds = [...options.spaceIds];
    }
  }

  let allowedEntityTypes = scopeFilter.allowedEntityTypes;
  if (options?.allowedEntityTypes) {
    allowedEntityTypes = allowedEntityTypes
      ? intersectEntityTypePatterns(options.allowedEntityTypes, allowedEntityTypes)
      : options.allowedEntityTypes;
    if (allowedEntityTypes.length === 0) isEmpty = true;
  }

  let allowedTrustTiers = scopeFilter.allowedTrustTiers;
  if (options?.allowedTrustTiers !== undefined) {
    const requested = new Set<ContentTrustTier>(options.allowedTrustTiers);
    allowedTrustTiers =
      allowedTrustTiers !== undefined
        ? allowedTrustTiers.filter((tier) => requested.has(tier))
        : [...requested];
    if (allowedTrustTiers.length === 0) isEmpty = true;
  }
  if (options?.trustTier !== undefined) {
    allowedTrustTiers =
      allowedTrustTiers !== undefined
        ? allowedTrustTiers.filter((tier) => tier === options.trustTier)
        : [options.trustTier];
    if (allowedTrustTiers.length === 0) isEmpty = true;
  }

  const query = options?.query ?? options?.q;
  const resolved: ListDocumentsOptions = {
    ...options,
    ...(query !== undefined ? { query } : {}),
    spaceIds,
    allowedEntityTypes,
    tagAllowlist: scopeFilter.tagAllowlist,
    ...(allowedTrustTiers !== undefined ? { allowedTrustTiers } : {}),
    limit: options?.limit === null ? null : (options?.limit ?? 100),
    ...(options?.cursor !== undefined ? { cursor: options.cursor } : {}),
  };

  if (options?.cursor !== undefined && isEmpty) {
    validateDocumentCursorOrThrow(principal.workspaceId, resolved, options.cursor);
  }
  if (isEmpty) return null;
  const spaceNameById = new Map<SpaceId, string>(allSpaces.map((s) => [s.id, s.name]));
  return { resolved, spaceNameById };
}

export async function listDocumentsOp(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  options?: ListDocumentsServiceOptions,
): Promise<readonly DocumentSummary[]> {
  const prepared = await prepareListDocumentOptions(deps, principal, options);
  if (!prepared) return [];
  return deps.kernel.proseTree.listDocumentSummaries(principal.workspaceId, prepared.resolved);
}

export async function listDocumentsPageOp(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  options?: ListDocumentsServiceOptions,
): Promise<PaginatedDocumentListResponse> {
  const prepared = await prepareListDocumentOptions(deps, principal, options);
  if (!prepared) {
    return { documents: [], total: 0, hasMore: false, nextCursor: null };
  }
  const { resolved, spaceNameById } = prepared;
  const pageLimit = resolved.limit ?? null;
  const fetchOptions: ListDocumentsOptions =
    pageLimit === null ? resolved : { ...resolved, limit: pageLimit + 1 };
  const [fetched, total] = await Promise.all([
    deps.kernel.proseTree.listDocumentSummaries(principal.workspaceId, fetchOptions),
    deps.kernel.proseTree.countDocumentSummaries(principal.workspaceId, resolved),
  ]);
  const hasMore = pageLimit === null ? false : fetched.length > pageLimit;
  const documents = hasMore && pageLimit !== null ? fetched.slice(0, pageLimit) : fetched;
  const lastDoc = documents[documents.length - 1];
  const nextCursor =
    hasMore && lastDoc
      ? encodeNextDocumentCursor(principal.workspaceId, resolved, lastDoc, spaceNameById)
      : null;
  return { documents, total, hasMore, nextCursor };
}

export async function getDocumentOp(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  documentId: DocumentId,
): Promise<DocumentRecord> {
  const { doc } = await loadAuthorizedDocument(deps.kernel, principal, documentId, "read", {
    allowTrashed: true,
  });
  return doc;
}

/**
 * Records explicit workspace-owner SHA-256 attestation over an active article so hierarchical
 * procedural guidance only injects owner-verified instructions.
 */
export async function attestOwnerDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  input?: AttestOwnerDocumentInput,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  if (!isWorkspaceOwnerPrincipal(principal) || principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.User) {
    throw new InkadeError("FORBIDDEN", "Only the workspace owner may attest guidance documents");
  }

  const { doc } = await loadAuthorizedDocument(deps.kernel, principal, documentId, "write", {
    allowTrashed: true,
  });
  if (doc.trashedAt !== null) {
    throw new InkadeError("VALIDATION_ERROR", `Cannot attest trashed document "${documentId}"`);
  }
  if (doc.kind !== DOCUMENT_KINDS.byKey.Article) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Only article documents can be owner-attested (got "${doc.kind}")`,
    );
  }
  if (doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "System hidden documents cannot be owner-attested as guidance",
    );
  }
  if (input?.expectedVersion !== undefined && doc.version !== input.expectedVersion) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${documentId}" changed before owner attestation could be recorded`,
      { expectedVersion: input.expectedVersion, actualVersion: doc.version },
    );
  }

  const contentHash = computeGuidanceContentHash(doc.title, doc.contentMarkdown);
  if (
    input?.expectedContentHash !== undefined &&
    input.expectedContentHash.trim().toLowerCase() !== contentHash
  ) {
    throw new InkadeError(
      "CONFLICT",
      "Document content changed before owner attestation could be recorded",
      {
        expectedContentHash: input.expectedContentHash,
        actualContentHash: contentHash,
      },
    );
  }

  const attested = await deps.kernel.proseTree.attestDocumentOwner(
    principal.workspaceId,
    documentId,
    {
      attestedBy: principal.userId,
      attestedHash: contentHash,
      expectedVersion: doc.version,
    },
  );

  publishDocumentChangeAfterCommit(
    deps,
    principal,
    attested,
    { entity: "document", action: "updated", entityId: attested.id },
    ctx,
  );
  return attested;
}
