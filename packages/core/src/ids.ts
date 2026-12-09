import { z } from "zod";

import {
  DEFAULT_ID_MAX_LENGTH,
  ID_PREFIXES,
  SAFE_UNPREFIXED_ID_PATTERN,
} from "./ids-pure.ts";
import type { BrandedId, IdPrefix, TaskTargetId } from "./ids-pure.ts";

export * from "./ids-pure.ts";

/**
 * Boundary Zod schema validating prefixed entity IDs (with JSON Schema compatibility) and typing them
 * as nominal Branded IDs on both input and output contracts.
 */
export function idSchema<P extends IdPrefix>(
  prefix: P,
  options?: {
    readonly enforcePrefix?: boolean | undefined;
    readonly maxLength?: number | undefined;
  },
): z.ZodType<BrandedId<P>, BrandedId<P>> {
  const enforcePrefix = options?.enforcePrefix !== false;
  const maxLength = options?.maxLength ?? DEFAULT_ID_MAX_LENGTH;
  const base = z.string().trim().min(1).max(maxLength);
  const schema = enforcePrefix
    ? base.regex(new RegExp(`^${prefix}_[A-Za-z0-9_-]+$`), {
        message: `ID must match "${prefix}_<alphanumeric|_|->"`,
      })
    : base.regex(SAFE_UNPREFIXED_ID_PATTERN, {
        message: "ID contains disallowed control or path separator characters",
      });
  return schema as unknown as z.ZodType<BrandedId<P>, BrandedId<P>>;
}

export const workspaceIdSchema = idSchema(ID_PREFIXES.workspace);
export const spaceIdSchema = idSchema(ID_PREFIXES.space);
export const documentIdSchema = idSchema(ID_PREFIXES.document);
export const outlineNodeIdSchema = idSchema(ID_PREFIXES.outlineNode);
export const revisionIdSchema = idSchema(ID_PREFIXES.revision);
export const linkIdSchema = idSchema(ID_PREFIXES.link);
export const threadBindingIdSchema = idSchema(ID_PREFIXES.threadBinding);
export const apiTokenIdSchema = idSchema(ID_PREFIXES.apiToken);
export const projectRuleIdSchema = idSchema(ID_PREFIXES.projectRule);
export const attachmentIdSchema = idSchema(ID_PREFIXES.attachment);
export const highlightIdSchema = idSchema(ID_PREFIXES.highlight);
export const auditLogIdSchema = idSchema(ID_PREFIXES.auditLog);
export const templateIdSchema = idSchema(ID_PREFIXES.template);
export const shareLinkIdSchema = idSchema(ID_PREFIXES.shareLink);
export const savedViewIdSchema = idSchema(ID_PREFIXES.savedView);
export const auditBatchIdSchema = idSchema(ID_PREFIXES.auditBatch);
export const documentTaskIdSchema = idSchema(ID_PREFIXES.documentTask);
export const calendarSubIdSchema = idSchema(ID_PREFIXES.calendarSub);
export const calendarEventIdSchema = idSchema(ID_PREFIXES.calendarEvent);
export const taskTargetIdSchema = z.union([
  outlineNodeIdSchema,
  documentTaskIdSchema,
]) as unknown as z.ZodType<TaskTargetId, TaskTargetId>;
export const spacePropertySchemaIdSchema = idSchema(ID_PREFIXES.spacePropertySchema);
export const documentChunkIdSchema = idSchema(ID_PREFIXES.documentChunk);
export const contextPackIdSchema = idSchema(ID_PREFIXES.contextPack);
export const documentAssetIdSchema = idSchema(ID_PREFIXES.documentAsset);
export const rssFeedIdSchema = idSchema(ID_PREFIXES.rssFeed);
export const ingestWebhookIdSchema = idSchema(ID_PREFIXES.ingestWebhook);
export const publicSiteIdSchema = idSchema(ID_PREFIXES.publicSite);
export const briefingJobIdSchema = idSchema(ID_PREFIXES.briefingJob);
export const briefingRunIdSchema = idSchema(ID_PREFIXES.briefingRun);
export const wakeEventIdSchema = idSchema(ID_PREFIXES.wakeEvent);
export const bridgeSessionIdSchema = idSchema(ID_PREFIXES.bridgeSession);
export const highlightCommentIdSchema = idSchema(ID_PREFIXES.highlightComment);
export const documentArtifactIdSchema = idSchema(ID_PREFIXES.documentArtifact);
export const pdfAnnotationIdSchema = idSchema(ID_PREFIXES.pdfAnnotation);
export const sandboxIdSchema = idSchema(ID_PREFIXES.sandbox);
export const workspaceInvitationIdSchema = idSchema(ID_PREFIXES.workspaceInvitation);

export function singleIdParamSchema<T extends z.ZodType>(idSchema: T) {
  return z.object({ id: idSchema });
}
