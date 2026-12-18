import { z } from "zod";
import {
  attachmentIdSchema,
  documentIdSchema,
  ID_PREFIXES,
  idSchema,
  spaceIdSchema,
  workspaceIdSchema,
  workspaceInvitationIdSchema,
} from "../ids.ts";
import { emptyStringToUndefined } from "../normalizers.ts";
import { audioTranscribeJsonInputSchema } from "../types/ingest.ts";
export { audioTranscribeJsonInputSchema } from "../types/ingest.ts";
import { attachmentJsonBodySchema, searchRouteQuerySchema } from "../types/route-queries.ts";
export { searchRouteQuerySchema };
import { sha256HexSchema } from "../sync/schemas-ops.ts";
import { projectScopeRuleInputSchema } from "../types/scope.ts";
import { entityTypeSchema } from "../types/common.ts";
import { workspaceGraphQuerySchema } from "../types/graph.ts";
import { changePasswordInputSchema, workspaceRoleSchema } from "../types/workspace-saas.ts";
import { parseHttpQueryCsvItems } from "./query-coercion.ts";

/**
 * Domain Slice C server-only validators migrated out of route modules.
 * Client/SDK inputs never import this module (zero Zod runtime in client bundles).
 */

export const accountSessionIdParamSchema = z.object({
  sessionId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[^\r\n\0/\\]+$/, "Invalid session ID"),
});

export const changePasswordBodySchema = changePasswordInputSchema.extend({
  revokeOtherSessions: z.boolean().optional(),
});

export const workspaceIdParamSchema = z.object({
  id: workspaceIdSchema,
});

export const workspaceMemberParamSchema = z.object({
  id: workspaceIdSchema,
  userId: idSchema(ID_PREFIXES.user, { enforcePrefix: false }),
});

export const workspaceInvitationParamSchema = z.object({
  id: workspaceIdSchema,
  invitationId: workspaceInvitationIdSchema,
});

export const invitationTokenParamSchema = z.object({
  token: z.string().trim().min(8).max(256),
});

export const createWorkspaceInvitationBodySchema = z.object({
  email: z
    .union([z.literal(""), z.string().trim().email().max(320)])
    .optional()
    .transform((value) => (value ? value.trim() : "")),
  role: workspaceRoleSchema.default("editor"),
  expiresInHours: z.number().int().min(1).max(24 * 30).optional(),
  expiresInDays: z.number().int().min(1).max(30).optional(),
});

export const projectScopeRulePatchSchema = projectScopeRuleInputSchema.partial();

export const attachmentUploadJsonBodySchema = attachmentJsonBodySchema.extend({
  id: attachmentIdSchema.optional(),
  sha256: sha256HexSchema.optional(),
  documentId: documentIdSchema.nullable().optional(),
});

export const pdfUploadJsonBodySchema = z.object({
  filename: z.string().trim().max(300).optional(),
  contentBase64: z.string().min(1),
  spaceId: z.preprocess(emptyStringToUndefined, spaceIdSchema.optional()),
  title: z.string().max(500).optional(),
  documentId: z.preprocess(emptyStringToUndefined, documentIdSchema.optional()),
  tags: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
});

const requireCaptureSourceForCaptureMetadata = (
  val: {
    readonly captureSource?: unknown;
    readonly captureOriginUrl?: unknown;
    readonly captureClient?: unknown;
  },
  ctx: z.RefinementCtx,
): void => {
  if ((val.captureOriginUrl !== undefined || val.captureClient !== undefined) && !val.captureSource) {
    ctx.addIssue({
      code: "custom",
      path: ["captureSource"],
      message: "captureSource is required when captureOriginUrl or captureClient is specified",
    });
  }
};

export const audioTranscribeRouteJsonInputSchema = audioTranscribeJsonInputSchema.superRefine(
  requireCaptureSourceForCaptureMetadata,
);

export const audioMultipartMetadataSchema = z
  .object({
    target: audioTranscribeJsonInputSchema.shape.target.optional(),
    mode: audioTranscribeJsonInputSchema.shape.mode,
    languageHint: audioTranscribeJsonInputSchema.shape.languageHint,
    language: audioTranscribeJsonInputSchema.shape.language,
    title: audioTranscribeJsonInputSchema.shape.title,
    userNotesMarkdown: audioTranscribeJsonInputSchema.shape.userNotesMarkdown,
    spaceId: audioTranscribeJsonInputSchema.shape.spaceId,
    documentId: audioTranscribeJsonInputSchema.shape.documentId,
    targetDocumentId: audioTranscribeJsonInputSchema.shape.targetDocumentId,
    dailyDate: audioTranscribeJsonInputSchema.shape.dailyDate,
    transcriptionModel: audioTranscribeJsonInputSchema.shape.transcriptionModel,
    captureSource: audioTranscribeJsonInputSchema.shape.captureSource,
    captureOriginUrl: audioTranscribeJsonInputSchema.shape.captureOriginUrl,
    captureClient: audioTranscribeJsonInputSchema.shape.captureClient,
  })
  .superRefine(requireCaptureSourceForCaptureMetadata);

/**
 * HTTP query contract for `GET /api/v1/workspace/graph`.
 *
 * The SDK serializes array query values as CSV (`?entityTypes=document,task`), so the wire schema
 * must accept a single value, a CSV list, or repeated parameters before validating each entry
 * against the closed built-in `entityTypeSchema` set.
 */
export const workspaceGraphRouteQuerySchema = workspaceGraphQuerySchema.extend({
  entityTypes: z.preprocess(
    parseHttpQueryCsvItems,
    z.array(entityTypeSchema).max(20).optional(),
  ),
});
