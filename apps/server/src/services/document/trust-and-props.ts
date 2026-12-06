import {
  InkadeError,
  resolveAllowedSpaceIds,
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
import type { Principal } from "../../types.ts";
import { assertScope, getAllWorkspaceSpaces, loadAuthorizedDocument } from "../scope-guard.ts";
import { docAuthDeps, type DocumentServiceDeps } from "./types.ts";

export function resolveUpdatedTrustTier(
  current: DocumentRecord,
  actorType: ActorType,
  overrides?: {
    readonly sourceUrl?: string | null | undefined;
    readonly sourceMeta?: Record<string, unknown> | null | undefined;
    readonly properties?: Record<string, unknown> | null | undefined;
  },
): ContentTrustTier {
  const derived = deriveDocumentTrustTier({
    kind: current.kind,
    sourceUrl: overrides?.sourceUrl !== undefined ? overrides.sourceUrl : current.sourceUrl,
    sourceMeta: overrides?.sourceMeta !== undefined ? overrides.sourceMeta : current.sourceMeta,
    properties: overrides?.properties !== undefined ? overrides.properties : current.properties,
    lastEditedByType: actorType,
  });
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
  const schema = await deps.repos.propertySchemaRepo.getSpacePropertySchema(workspaceId, { spaceId });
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
  const schema = await deps.repos.propertySchemaRepo.getSpacePropertySchema(principal.workspaceId, {
    spaceId,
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
      { spaceId: options.spaceId, resourceType: "space" },
      allSpaces,
    );
  }

  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const spaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces];
  if (
    (spaceIds && spaceIds.length === 0) ||
    (principal.scope.allowedKinds && principal.scope.allowedKinds.length === 0)
  ) {
    return null;
  }

  const query = options?.query ?? options?.q;
  return {
    ...options,
    ...(query !== undefined ? { query } : {}),
    spaceIds,
    allowedKinds: principal.scope.allowedKinds,
    tagAllowlist: principal.scope.tagAllowlist,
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
