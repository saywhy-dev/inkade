import {
  bindEntityAttachmentInputSchema,
  CORE_ENTITY_TYPES,
  ID_PREFIXES,
  InkadeError,
  isClientDeterministicId,
  isCustomEntityType,
  type AttachmentId,
  type BindEntityAttachmentInput,
  type ContentTrustTier,
  type OpenEntityType,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { sha256Hex } from "../auth/tokens.ts";
import type { Principal } from "../types.ts";
import { authorizeTargetEntity } from "./entity-target-auth.ts";
import type { UploadBindTargetAuth } from "./attachment-service-helpers.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isUnrestrictedAdmin,
} from "./scope-guard.ts";

export const BINDABLE_ATTACHMENT_ENTITY_TYPES: ReadonlySet<OpenEntityType> = new Set([
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Task,
  CORE_ENTITY_TYPES.byKey.Project,
  CORE_ENTITY_TYPES.byKey.OutlineNode,
]);

/** Explicit scope context for unbound draft uploads (e.g. clip staging before its document exists). */
export interface AttachmentDraftScope {
  readonly spaceId: SpaceId;
  readonly tags: readonly string[];
  readonly trustTier?: ContentTrustTier | undefined;
}

export interface AttachmentUploadValidationInput {
  readonly id?: AttachmentId | undefined;
  readonly sha256?: string | undefined;
  readonly bytes: Uint8Array;
  readonly bindTarget?: BindEntityAttachmentInput | undefined;
}

type AttachmentUploadAuthKernel = Pick<
  InkadeDbKernel,
  "object" | "proseTree" | "work" | "getCachedWorkspaceSpaces"
>;

async function authorizeUploadTargetEntity(
  kernel: AttachmentUploadAuthKernel,
  principal: Principal,
  entityType: OpenEntityType,
  entityId: string,
): Promise<{ readonly spaceId: SpaceId; readonly tags: readonly string[]; readonly allSpaces: readonly Space[] }> {
  if (!BINDABLE_ATTACHMENT_ENTITY_TYPES.has(entityType) && !isCustomEntityType(entityType)) {
    throw new InkadeError("VALIDATION_ERROR", `Attachments cannot bind to entityType "${entityType}"`);
  }
  const { loaded, allSpaces } = await authorizeTargetEntity(
    kernel,
    principal,
    { entityType, entityId },
    "write",
    { unsupportedContext: "attachments" },
  );
  return { spaceId: loaded.spaceId, tags: loaded.tags, allSpaces };
}

export async function assertAttachmentUploadAuthorized(
  kernel: AttachmentUploadAuthKernel,
  principal: Principal,
  bindTarget?: BindEntityAttachmentInput,
  draftScope?: AttachmentDraftScope,
): Promise<UploadBindTargetAuth | undefined> {
  assertNonEmptyWritePrincipal(principal, "upload attachment");
  if (bindTarget) {
    const parsed = bindEntityAttachmentInputSchema.parse(bindTarget);
    const { spaceId, tags, allSpaces } = await authorizeUploadTargetEntity(
      kernel,
      principal,
      parsed.entityType,
      parsed.entityId,
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId, tags },
      allSpaces,
    );
    return { parsedTarget: parsed, spaceId, tags, allSpaces };
  }
  if (draftScope) {
    const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
    if (!allSpaces.some((space) => space.id === draftScope.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${draftScope.spaceId}" not found`);
    }
    assertScope(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta,
        spaceId: draftScope.spaceId,
        tags: [...draftScope.tags],
        ...(draftScope.trustTier !== undefined ? { trustTier: draftScope.trustTier } : {}),
      },
      allSpaces,
    );
    return undefined;
  }
  if (isUnrestrictedAdmin(principal)) return undefined;
  const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  const hasAnyWriteSpace = allSpaces.some((space) =>
    hasScopeAccess(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId: space.id }, allSpaces),
  );
  if (!hasAnyWriteSpace) {
    throw new InkadeError("FORBIDDEN", "Caller lacks write permission for attachment uploads");
  }
  return undefined;
}

export async function validateAttachmentUploadInputAndSha(
  kernel: AttachmentUploadAuthKernel,
  principal: Principal,
  input: AttachmentUploadValidationInput,
  maxBytes: number,
  draftScope?: AttachmentDraftScope,
): Promise<{
  readonly computedSha: string;
  readonly bindTargetAuth: UploadBindTargetAuth | undefined;
}> {
  const bindTargetAuth = await assertAttachmentUploadAuthorized(
    kernel,
    principal,
    input.bindTarget,
    draftScope,
  );
  if (input.bytes.byteLength === 0) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment payload cannot be empty");
  }
  if (input.bytes.byteLength > maxBytes) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Attachment size ${input.bytes.byteLength} exceeds max limit of ${maxBytes} bytes`,
    );
  }
  if (input.id !== undefined && !isClientDeterministicId(ID_PREFIXES.attachment, input.id)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      'Client-supplied attachment id must match deterministic "att_<16+ chars>" format',
    );
  }
  const computedSha = await sha256Hex(input.bytes);
  if (input.sha256 && input.sha256.toLowerCase() !== computedSha) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment sha256 checksum mismatch");
  }
  return { computedSha, bindTargetAuth };
}
