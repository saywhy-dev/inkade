import {
  computeGuidanceContentHash,
  InkadeError,
  intersectEntityTypePatterns,
  validatePropertiesAgainstSchema,
  type ActorType,
  type ContentTrustTier,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PaginatedDocumentListResponse,
  type PropertySchemaValidationResult,
  type SpaceId,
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

export async function getSchemaValidationHintsOp(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  spaceId: SpaceId,
  properties: Readonly<Record<string, unknown>> | null | undefined,
): Promise<PropertySchemaValidationResult | null> {
  const schema = await deps.kernel.object.getPropertySchema(principal.workspaceId, {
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

type ListDocumentsServiceOptions = ListDocumentsOptions & { readonly q?: string | undefined };

async function prepareListDocumentOptions(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  options?: ListDocumentsServiceOptions,
): Promise<ListDocumentsOptions | null> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);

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
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  options?: ListDocumentsServiceOptions,
): Promise<readonly DocumentSummary[]> {
  const resolved = await prepareListDocumentOptions(deps, principal, options);
  if (!resolved) return [];
  return deps.kernel.proseTree.listDocumentSummaries(principal.workspaceId, resolved);
}

export async function listDocumentsPageOp(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  options?: ListDocumentsServiceOptions,
): Promise<PaginatedDocumentListResponse> {
  const resolved = await prepareListDocumentOptions(deps, principal, options);
  if (!resolved) {
    return { documents: [], total: 0, hasMore: false };
  }
  const [documents, total] = await Promise.all([
    deps.kernel.proseTree.listDocumentSummaries(principal.workspaceId, resolved),
    deps.kernel.proseTree.countDocumentSummaries(principal.workspaceId, resolved),
  ]);
  const offset = resolved.offset ?? 0;
  const hasMore = resolved.limit === null ? false : offset + documents.length < total;
  return { documents, total, hasMore };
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
  if (!isWorkspaceOwnerPrincipal(principal) || principal.kind !== "user") {
    throw new InkadeError("FORBIDDEN", "Only the workspace owner may attest guidance documents");
  }

  const { doc } = await loadAuthorizedDocument(deps.kernel, principal, documentId, "write", {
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
