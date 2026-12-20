import { safeDomain, type ExtractedArticle } from "@inkade/clipper-core/utils";
import { validateLiquidTemplateSyntax } from "@inkade/clipper-core/templates";
import {
  CLIPPER_TEMPLATE_BEHAVIORS,
  CLIPPER_TRIGGER_TYPES,
  clipperTemplateSchema,
  type ClipperTemplate,
  type ClipperTemplateBehavior,
  type ClipperTemplateTrigger,
  type ClipperTriggerType,
} from "@inkade/core";
import { z } from "zod";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import type { ClipperTranslateFn } from "../shared/clipper-ui-helpers.ts";

export interface TemplateEditorFormValues {
  name: string;
  description: string;
  enabled: boolean;
  priority: number;
  triggers: ClipperTemplateTrigger[];
  behavior: ClipperTemplateBehavior;
  targetSpaceId: string;
  mirrorImages: boolean;
  saveHtmlSnapshot: boolean;
  titleTemplate: string;
  tagsTemplate: string;
  contentTemplate: string;
  propertiesJson: string;
  appendToDaily: boolean;
  dailyLineTemplate: string;
}

export function createTemplateEditorSchema(t: ClipperTranslateFn) {
  /** Rejects a template that LiquidJS cannot parse, so it can never wedge a later clip. */
  const liquidTemplate = (): z.ZodString =>
    z.string().superRefine((value, ctx) => {
      const syntaxError = validateLiquidTemplateSyntax(value);
      if (!syntaxError) return;
      const pos = /line:\s*(\d+)(?:,\s*col:\s*(\d+))?/i.exec(syntaxError);
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: pos
          ? t("clipper.templateDryRunSyntaxErrorAtLine", { line: pos[1]!, col: pos[2] ?? "1" })
          : t("clipper.templateDryRunSyntaxError"),
      });
    });

  return z.object({
    name: z.string().trim().min(1, t("validation.required")),
    description: z.string(),
    enabled: z.boolean(),
    priority: z.number(),
    triggers: z.array(
      z.object({
        type: z.enum(CLIPPER_TRIGGER_TYPES.values),
        pattern: z.string(),
      }),
    ),
    behavior: z.enum(CLIPPER_TEMPLATE_BEHAVIORS.values),
    targetSpaceId: z.string(),
    mirrorImages: z.boolean(),
    saveHtmlSnapshot: z.boolean(),
    titleTemplate: liquidTemplate().trim().min(1, t("validation.required")),
    tagsTemplate: z.string(),
    contentTemplate: liquidTemplate(),
    propertiesJson: z.string().superRefine((val, ctx) => {
      try {
        const parsed = JSON.parse(val || "[]") as unknown;
        if (!Array.isArray(parsed)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: t("templateEditor.propertyJsonArrayRequired"),
          });
        }
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: t("templateEditor.propertyJsonInvalid", {
            error: formatLocalizedClipperError(error, { fallback: t("clipper.errorValidation"), t }),
          }),
        });
      }
    }),
    appendToDaily: z.boolean(),
    dailyLineTemplate: z.string(),
  });
}

export function templateToFormValues(tpl: ClipperTemplate): TemplateEditorFormValues {
  return {
    name: tpl.name,
    description: tpl.description,
    enabled: tpl.enabled,
    priority: tpl.priority,
    triggers: [...tpl.triggers],
    behavior: tpl.behavior,
    targetSpaceId: tpl.targetSpaceId ?? "",
    mirrorImages: tpl.mirrorImages ?? true,
    saveHtmlSnapshot: tpl.saveHtmlSnapshot ?? true,
    titleTemplate: tpl.titleTemplate,
    tagsTemplate: tpl.tagsTemplate,
    contentTemplate: tpl.contentTemplate,
    propertiesJson: JSON.stringify(tpl.properties, null, 2),
    appendToDaily: tpl.appendToDaily,
    dailyLineTemplate: tpl.dailyLineTemplate,
  };
}

export function buildSampleArticleForUrl(rawUrl: string): ExtractedArticle {
  const domain = safeDomain(rawUrl) || "example.com";
  return {
    url: rawUrl,
    title: `Sample Article (${domain})`,
    markdown: "# Sample Article\n\nThis is a sample paragraph used to test template rendering.",
    excerpt: "Sample paragraph used to test template rendering.",
    htmlSnapshot: "<article><h1>Sample Article</h1><p>Body text</p></article>",
    cleanHtml: "<article><h1>Sample Article</h1><p>Body text</p></article>",
    imageUrls: [],
    meta: {
      domain,
      author: "Inkade Author",
      published: "2026-11-24",
      site: domain,
      wordCount: 14,
      schemaTypes: ["Article"],
    },
    variables: {},
    extractor: "sample",
  };
}

export interface DraftTemplateValues {
  name?: string | undefined;
  description?: string | undefined;
  enabled?: boolean | undefined;
  priority?: number | undefined;
  triggers?:
    | ReadonlyArray<{
        type?: ClipperTriggerType | undefined;
        pattern?: string | undefined;
      }>
    | undefined;
  behavior?: ClipperTemplateBehavior | undefined;
  targetSpaceId?: string | undefined;
  mirrorImages?: boolean | undefined;
  saveHtmlSnapshot?: boolean | undefined;
  titleTemplate?: string | undefined;
  tagsTemplate?: string | undefined;
  contentTemplate?: string | undefined;
  propertiesJson?: string | undefined;
  appendToDaily?: boolean | undefined;
  dailyLineTemplate?: string | undefined;
}

export function buildDraftTemplateFromValues(
  selected: ClipperTemplate | null,
  values: DraftTemplateValues,
): ClipperTemplate | null {
  if (!selected) return null;
  const rawTriggers = values.triggers ?? [];
  const cleanedTriggers = rawTriggers.filter(
    (tr): tr is ClipperTemplateTrigger =>
      typeof tr.type === "string" && typeof tr.pattern === "string" && tr.pattern.trim().length > 0,
  );
  const parsedProps = JSON.parse(values.propertiesJson || "[]") as unknown;
  const numericPriority = Number(values.priority);
  return clipperTemplateSchema.parse({
    ...selected,
    name: values.name ?? selected.name,
    description: values.description ?? "",
    enabled: values.enabled ?? true,
    priority: Number.isFinite(numericPriority) ? numericPriority : 0,
    triggers: cleanedTriggers.map((tr) => ({ type: tr.type, pattern: tr.pattern.trim() })),
    behavior: values.behavior ?? "create",
    targetSpaceId: values.targetSpaceId?.trim() || undefined,
    mirrorImages: values.mirrorImages ?? selected.mirrorImages ?? true,
    saveHtmlSnapshot: values.saveHtmlSnapshot ?? selected.saveHtmlSnapshot ?? true,
    titleTemplate: values.titleTemplate ?? "{{title}}",
    tagsTemplate: values.tagsTemplate ?? "",
    contentTemplate: values.contentTemplate ?? "{{content}}",
    properties: parsedProps,
    appendToDaily: values.appendToDaily ?? false,
    dailyLineTemplate: values.dailyLineTemplate ?? "",
  });
}

const BEHAVIOR_LABEL_KEYS = {
  create: "clipper.templateBehaviorCreate",
  "append-existing": "clipper.templateBehaviorAppendExisting",
  "daily-only": "clipper.templateBehaviorDailyOnly",
} as const satisfies Record<ClipperTemplateBehavior, string>;

const TRIGGER_TYPE_LABEL_KEYS = {
  "url-prefix": "clipper.triggerTypeUrlPrefix",
  glob: "clipper.triggerTypeGlob",
  regex: "clipper.triggerTypeRegex",
  "schema-type": "clipper.triggerTypeSchema",
} as const satisfies Record<ClipperTriggerType, string>;

export function getBehaviorLabel(
  t: ClipperTranslateFn,
  behavior: ClipperTemplateBehavior | undefined,
): string {
  return t(BEHAVIOR_LABEL_KEYS[behavior ?? "create"]);
}

export function getTriggerTypeLabel(t: ClipperTranslateFn, type: ClipperTriggerType): string {
  return t(TRIGGER_TYPE_LABEL_KEYS[type]);
}
