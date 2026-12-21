import { z } from "zod";
import { isSafeGlobPattern } from "../glob.ts";
import { spaceIdSchema } from "../ids.ts";
import type {
  AdeThreadBinding,
  DocumentRecord,
  EntityCommentRecord,
} from "../types/index.ts";
import { isSafeRegexPattern } from "../url-regex-pure.ts";
import { CLIPPER_TRIGGER_TYPES } from "./trigger-matcher.ts";
import {
  CLIPPER_PROPERTY_TYPES,
  CLIPPER_TEMPLATE_BEHAVIORS,
  CLIPPER_TEMPLATE_MARKER,
  parseClipperTemplateFromDocumentTemplate,
  parseClipperTemplatePure,
  serializeClipperTemplateToDocumentTemplate,
  type ClipperPropertyMapping as PureClipperPropertyMapping,
  type ClipperPropertyType,
  type ClipperTemplate as PureClipperTemplate,
  type ClipperTemplateBehavior,
  type ClipperTemplateTrigger as PureClipperTemplateTrigger,
} from "./templates-pure.ts";

export {
  CLIPPER_TRIGGER_TYPES,
  MAX_CLIPPER_TRIGGER_URL_CHARS,
  matchClipperTrigger,
  type ClipperTriggerType,
} from "./trigger-matcher.ts";

export {
  CLIPPER_PROPERTY_TYPES,
  CLIPPER_TEMPLATE_BEHAVIORS,
  CLIPPER_TEMPLATE_MARKER,
  parseClipperTemplateFromDocumentTemplate,
  parseClipperTemplatePure,
  serializeClipperTemplateToDocumentTemplate,
  type ClipperPropertyType,
  type ClipperTemplateBehavior,
};

export const clipperTriggerTypeSchema = z.enum(CLIPPER_TRIGGER_TYPES.values);

export const clipperPropertyTypeSchema = z.enum(CLIPPER_PROPERTY_TYPES.values);

export const clipperTemplateBehaviorSchema = z.enum(CLIPPER_TEMPLATE_BEHAVIORS.values);

export const clipperTemplateTriggerSchema = z
  .object({
    type: clipperTriggerTypeSchema,
    pattern: z.string().trim().min(1).max(500),
  })
  .superRefine((trigger, ctx) => {
    if (trigger.type === CLIPPER_TRIGGER_TYPES.byKey.Regex && !isSafeRegexPattern(trigger.pattern)) {
      ctx.addIssue({
        code: "custom",
        message: "Regex trigger is too complex to evaluate safely",
        path: ["pattern"],
      });
    }
    if (trigger.type === CLIPPER_TRIGGER_TYPES.byKey.Glob && !isSafeGlobPattern(trigger.pattern)) {
      ctx.addIssue({
        code: "custom",
        message: "Glob trigger is too complex to evaluate safely",
        path: ["pattern"],
      });
    }
  });
export type ClipperTemplateTrigger = z.infer<typeof clipperTemplateTriggerSchema>;

export const clipperPropertyMappingSchema = z.object({
  key: z.string().trim().min(1).max(120),
  valueTemplate: z.string().max(4000),
  type: clipperPropertyTypeSchema.default("text"),
});
export type ClipperPropertyMapping = z.infer<typeof clipperPropertyMappingSchema>;

export const clipperTemplateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).default(""),
  enabled: z.boolean().default(true),
  priority: z.number().int().default(0),
  triggers: z.array(clipperTemplateTriggerSchema).default([]),
  behavior: clipperTemplateBehaviorSchema.default("create"),
  targetSpaceId: spaceIdSchema.or(z.literal("")).optional(),
  titleTemplate: z.string().trim().min(1).max(500).default("{{title}}"),
  contentTemplate: z.string().default("{{content}}"),
  tagsTemplate: z.string().max(1000).default(""),
  properties: z.array(clipperPropertyMappingSchema).default([]),
  appendToDaily: z.boolean().default(false),
  dailyLineTemplate: z.string().max(1000).default("- [[{{title}}]] ({{url}})"),
  mirrorImages: z.boolean().default(true),
  saveHtmlSnapshot: z.boolean().default(true),
});
export type ClipperTemplate = z.infer<typeof clipperTemplateSchema>;

// Compile-time check that pure types match Zod-inferred types bidirectionally.
type AssertAssignable<A, B extends A> = B;
type _CheckTrigger1 = AssertAssignable<PureClipperTemplateTrigger, ClipperTemplateTrigger>;
type _CheckTrigger2 = AssertAssignable<ClipperTemplateTrigger, PureClipperTemplateTrigger>;
type _CheckProperty1 = AssertAssignable<PureClipperPropertyMapping, ClipperPropertyMapping>;
type _CheckProperty2 = AssertAssignable<ClipperPropertyMapping, PureClipperPropertyMapping>;
type _CheckTemplate1 = AssertAssignable<PureClipperTemplate, ClipperTemplate>;
type _CheckTemplate2 = AssertAssignable<ClipperTemplate, PureClipperTemplate>;
export type _ClipperTemplatePureParity = [
  _CheckTrigger1,
  _CheckTrigger2,
  _CheckProperty1,
  _CheckProperty2,
  _CheckTemplate1,
  _CheckTemplate2,
];

export const clipLookupQuerySchema = z.object({
  url: z.string().url(),
});
export type ClipLookupQuery = z.infer<typeof clipLookupQuerySchema>;

export interface ClipLookupResult {
  readonly found: boolean;
  readonly normalizedUrl: string;
  readonly document: DocumentRecord | null;
  readonly comments: readonly EntityCommentRecord[];
  readonly threadBindings: readonly AdeThreadBinding[];
}
