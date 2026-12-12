import {
  computeGuidanceContentHash,
  InkadeError,
  intersectEntityTypePatterns,
  stripControlPlaneProperties,
  validatePropertiesAgainstSchema,
  type ActorType,
  type ContentTrustTier,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PaginatedDocumentListResponse,
  type PropertySchemaValidationResult,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type { ListDocumentsOptions } from "@inkade/db";
import { deriveDocumentTrustTier, pickLeastTrustedTier } from "../../lib/trust.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  isWorkspaceOwnerPrincipal,
  loadAuthorizedDocument,
} from "../scope-guard.ts";
import { docAuthDeps, type AttestOwnerDocumentInput, type DocumentServiceDeps } from "./types.ts";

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
      entityType: "document",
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

export async function normalizePropertiesInput(
  deps: Pick<DocumentServiceDeps, "repos">,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
  rawProperties: Readonly<Record<string, unknown>> | null | undefined,
): Promise<Record<string, unknown> | null | undefined> {
  const sanitized = stripControlPlaneProperties(rawProperties);
  if (sanitized === undefined || sanitized === null) return sanitized;
  const schema = await deps.repos.entityPropertyRepo.getPropertySchema(workspaceId, {
    entityType: "document",
    scopeType: "space",
    scopeId: spaceId,
  });
  if (!schema || schema.fields.length === 0) {
    return { ...sanitized };
  }
  const validation = validatePropertiesAgainstSchema(sanitized, schema.fields);
  if (!validation.valid) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      validation.errors.map((err) => err.message).join("; "),
      { errors: validation.errors },
    );
  }
  return validation.normalizedProperties;
}

export async function getSchemaValidationHintsOp(
  deps: Pick<DocumentServiceDeps, "repos">,
  principal: Principal,
  spaceId: SpaceId,
  properties: Readonly<Record<string, unknown>> | null | undefined,
): Promise<PropertySchemaValidationResult | null> {
  const schema = await deps.repos.entityPropertyRepo.getPropertySchema(principal.workspaceId, {
    entityType: "document",
    scopeType: "space",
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

async function prepareListDocumentOptions(
  deps: Pick<DocumentServiceDeps, "repos">,
  principal: Principal,
  options?: ListDocumentsOptions & { readonly q?: string | undefined },
): Promise<ListDocumentsOptions | null> {
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);

  if (options?.spaceId) {
    assertScope(
      principal.scope,
      "read",
      { entityType: "space", spaceId: options.spaceId },
      allSpaces,
    );
  }

  const scopeFilter = buildScopeFilter(principal, allSpaces);
  if (scopeFilter.isEmpty) {
    return null;
  }

  let spaceIds = scopeFilter.spaceIds;
  if (options?.spaceIds) {
    if (options.spaceIds.length === 0) return null;
    if (spaceIds) {
      const allowedSet = new Set(spaceIds);
      spaceIds = options.spaceIds.filter((id) => allowedSet.has(id));
      if (spaceIds.length === 0) return null;
    } else {
      spaceIds = [...options.spaceIds];
    }
  }

  let allowedEntityTypes = scopeFilter.allowedEntityTypes;
  if (options?.allowedEntityTypes) {
    allowedEntityTypes = allowedEntityTypes
      ? intersectEntityTypePatterns(options.allowedEntityTypes, allowedEntityTypes)
      : options.allowedEntityTypes;
    if (allowedEntityTypes.length === 0) return null;
  }

  let allowedTrustTiers = scopeFilter.allowedTrustTiers;
  if (options?.allowedTrustTiers) {
    const requestedTrustTiers = new Set(options.allowedTrustTiers);
    allowedTrustTiers = (allowedTrustTiers ?? [...requestedTrustTiers]).filter((tier) =>
      requestedTrustTiers.has(tier),
    );
    if (allowedTrustTiers.length === 0) return null;
  }

  const query = options?.query ?? options?.q;
  return {
    ...options,
    ...(query !== undefined ? { query } : {}),
    spaceIds,
    allowedEntityTypes,
    tagAllowlist: scopeFilter.tagAllowlist,
    ...(allowedTrustTiers !== undefined ? { allowedTrustTiers } : {}),
    limit: options?.limit === null ? null : (options?.limit ?? 100),
    offset: options?.offset ?? 0,
  };
}

export async function listDocumentsOp(
  deps: Pick<DocumentServiceDeps, "repos">,
  principal: Principal,
  options?: ListDocumentsOptions & { readonly q?: string | undefined },
): Promise<readonly DocumentSummary[]> {
  const resolved = await prepareListDocumentOptions(deps, principal, options);
  if (!resolved) return [];
  return deps.repos.documentRepo.listDocumentSummaries(principal.workspaceId, resolved);
}

export async function listDocumentsPageOp(
  deps: Pick<DocumentServiceDeps, "repos">,
  principal: Principal,
  options?: ListDocumentsOptions & { readonly q?: string | undefined },
): Promise<PaginatedDocumentListResponse> {
  const resolved = await prepareListDocumentOptions(deps, principal, options);
  if (!resolved) {
    return { documents: [], total: 0, hasMore: false };
  }
  const [documents, total] = await Promise.all([
    deps.repos.documentRepo.listDocumentSummaries(principal.workspaceId, resolved),
    deps.repos.documentRepo.countDocumentSummaries(principal.workspaceId, resolved),
  ]);
  const offset = resolved.offset ?? 0;
  const hasMore = resolved.limit === null ? false : offset + documents.length < total;
  return { documents, total, hasMore };
}

export async function getDocumentOp(
  deps: Pick<DocumentServiceDeps, "repos">,
  principal: Principal,
  documentId: DocumentId,
): Promise<DocumentRecord> {
  const { doc } = await loadAuthorizedDocument(docAuthDeps(deps), principal, documentId, "read", {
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
): Promise<DocumentRecord> {
  if (!isWorkspaceOwnerPrincipal(principal) || principal.kind !== "user") {
    throw new InkadeError("FORBIDDEN", "Only the workspace owner may attest guidance documents");
  }

  const { doc } = await loadAuthorizedDocument(docAuthDeps(deps), principal, documentId, "write", {
    allowTrashed: true,
  });
  if (doc.trashedAt !== null) {
    throw new InkadeError("VALIDATION_ERROR", `Cannot attest trashed document "${documentId}"`);
  }
  if (doc.kind !== "article") {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Only article documents can be owner-attested (got "${doc.kind}")`,
    );
  }
  if (doc.visibility !== "user") {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "System hidden documents cannot be owner-attested as guidance",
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

  const attested = await deps.repos.documentRepo.attestDocumentOwner(
    principal.workspaceId,
    documentId,
    {
      attestedBy: principal.userId,
      attestedHash: contentHash,
      expectedVersion: doc.version,
    },
  );

  publishDocumentEntityChanged(deps.sseHub, principal, attested, {
    entity: "document",
    action: "updated",
    entityId: attested.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, attested.id);
  return attested;
}
