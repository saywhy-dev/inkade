import { DOCUMENT_KINDS, type DocumentTemplate } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { z } from "zod";

export interface TemplateFormSubmitValues {
  readonly name: string;
  readonly kind: (typeof DOCUMENT_KINDS.values)[number];
  readonly description: string;
  readonly contentMarkdown: string;
  readonly isDefaultDaily: boolean;
}

export function createTemplateFormSchema(t: ReturnType<typeof useInkadeTranslation>["t"]) {
  return z.object({
    name: z.string().trim().min(1, t("validation.required")),
    kind: z.enum(DOCUMENT_KINDS.values),
    description: z.string(),
    contentMarkdown: z.string(),
    isDefaultDaily: z.boolean(),
  });
}

export type TemplateFormValues = z.infer<ReturnType<typeof createTemplateFormSchema>>;

export function toTemplateFormValues(editingTemplate: DocumentTemplate | null): TemplateFormValues {
  if (!editingTemplate) {
    return {
      name: "",
      kind: DOCUMENT_KINDS.byKey.Article,
      description: "",
      contentMarkdown: "",
      isDefaultDaily: false,
    };
  }
  return {
    name: editingTemplate.name,
    kind: editingTemplate.kind,
    description: editingTemplate.description,
    contentMarkdown: editingTemplate.contentMarkdown,
    isDefaultDaily: editingTemplate.isDefaultDaily,
  };
}
