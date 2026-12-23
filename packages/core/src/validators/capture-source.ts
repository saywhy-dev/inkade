import { z } from "zod";
import {
  CAPTURE_CLIENT_MAX_LENGTH,
  CAPTURE_ORIGIN_GROUPS,
  CAPTURE_ORIGIN_URL_MAX_LENGTH,
  CAPTURE_SOURCES,
  MOBILE_CAPTURE_SOURCES,
  isSafeCaptureOriginUrl,
  isValidCaptureClient,
  validateControlledCaptureSourceMetaRecord,
} from "../contracts/capture-source-pure.ts";
import { DOCUMENT_HANDOFF_ACTIONS } from "../contracts/capture-source.ts";
import { documentIdSchema, outlineNodeIdSchema, projectIdSchema, spaceIdSchema } from "../ids.ts";

/** Server-only Zod validators for controlled capture source metadata and document handoff. */
export const captureSourceSchema = z.enum(CAPTURE_SOURCES.values);

export const mobileCaptureSourceSchema = z.enum(MOBILE_CAPTURE_SOURCES.values);

export const captureOriginGroupSchema = z.enum(CAPTURE_ORIGIN_GROUPS.values);

export const captureOriginUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(CAPTURE_ORIGIN_URL_MAX_LENGTH)
  .refine(isSafeCaptureOriginUrl, {
    message: "captureOriginUrl must use http:// or https://",
  });

export const captureClientSchema = z
  .string()
  .trim()
  .min(1)
  .max(CAPTURE_CLIENT_MAX_LENGTH)
  .refine(isValidCaptureClient, {
    message: "captureClient must not contain control characters",
  });

export const captureSourceMetadataSchema = z.object({
  captureSource: captureSourceSchema,
  captureOriginUrl: captureOriginUrlSchema.optional(),
  captureClient: captureClientSchema.optional(),
});

export const controlledSourceMetaRecordSchema = z
  .record(z.string(), z.unknown())
  .superRefine((value, ctx) => {
    const check = validateControlledCaptureSourceMetaRecord(value);
    if (!check.ok) {
      ctx.addIssue({
        code: "custom",
        path: check.field === "root" ? [] : [check.field],
        message: check.message,
      });
    }
  });

export const handoffDocumentActionSchema = z.enum(DOCUMENT_HANDOFF_ACTIONS.values);

function validateMoveToTargetHandoff(
  val: {
    readonly targetSpaceId?: string | undefined;
    readonly targetProjectId?: string | undefined;
    readonly targetOutlineDocumentId?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (!val.targetSpaceId && !val.targetProjectId) {
    ctx.addIssue({
      code: "custom",
      path: ["targetSpaceId"],
      message: "move_to_target requires targetSpaceId or targetProjectId",
    });
  }
  if (val.targetOutlineDocumentId !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["targetOutlineDocumentId"],
      message: "targetOutlineDocumentId is only valid for append_to_outline",
    });
  }
}

function validateConvertToArticleHandoff(
  val: { readonly targetOutlineDocumentId?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (val.targetOutlineDocumentId !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["targetOutlineDocumentId"],
      message: "targetOutlineDocumentId is only valid for append_to_outline",
    });
  }
}

function validateAppendToOutlineHandoff(
  val: { readonly targetOutlineDocumentId?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (!val.targetOutlineDocumentId) {
    ctx.addIssue({
      code: "custom",
      path: ["targetOutlineDocumentId"],
      message: "append_to_outline requires targetOutlineDocumentId",
    });
  }
}

export const handoffDocumentBodySchema = z
  .object({
    action: handoffDocumentActionSchema,
    targetSpaceId: spaceIdSchema.optional(),
    targetProjectId: projectIdSchema.optional(),
    targetOutlineDocumentId: documentIdSchema.optional(),
    parentNodeId: outlineNodeIdSchema.nullable().optional(),
    title: z.string().trim().min(1).max(300).optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    markArchived: z.boolean().optional(),
    trashSource: z.boolean().optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.action === DOCUMENT_HANDOFF_ACTIONS.byKey.MoveToTarget) {
      validateMoveToTargetHandoff(val, ctx);
    } else if (val.action === DOCUMENT_HANDOFF_ACTIONS.byKey.ConvertToArticle) {
      validateConvertToArticleHandoff(val, ctx);
    } else {
      validateAppendToOutlineHandoff(val, ctx);
    }
  });
