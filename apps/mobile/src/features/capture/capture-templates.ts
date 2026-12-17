import type { useInkadeTranslation } from "@inkade/i18n";

export const CAPTURE_TEMPLATE_IDS = [
  "blank",
  "meeting",
  "dailyReview",
  "researchOutline",
  "taskList",
  "articleDraft",
] as const;

export type CaptureTemplateId = (typeof CAPTURE_TEMPLATE_IDS)[number];

export const CAPTURE_TEMPLATE_LABEL_KEYS = {
  blank: "mobile.capture.templateBlank",
  meeting: "mobile.capture.templateMeeting",
  dailyReview: "mobile.capture.templateDaily",
  researchOutline: "mobile.capture.templateResearch",
  taskList: "mobile.capture.templateTask",
  articleDraft: "mobile.capture.templateArticle",
} as const satisfies Readonly<Record<CaptureTemplateId, string>>;

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

function resolveCaptureTemplateMarkdown(
  templateId: CaptureTemplateId,
  t: TranslateFn,
): string {
  const label = t(CAPTURE_TEMPLATE_LABEL_KEYS[templateId]);
  switch (templateId) {
    case "blank":
      return "";
    case "meeting":
      return `## ${label}\n\n- \n- \n- \n`;
    case "dailyReview":
      return `## ${label}\n\n- \n- \n`;
    case "researchOutline":
      return `- ${label}\n  - \n    - \n`;
    case "taskList":
      return `- [ ] \n- [ ] \n`;
    case "articleDraft":
      return `# ${label}\n\n`;
  }
}

/**
 * Applies a starter template without ever discarding an existing draft. Blank is a no-op because
 * clearing a user's in-progress capture would be destructive.
 */
export function applyCaptureTemplate(
  currentContent: string,
  templateId: CaptureTemplateId,
  t: TranslateFn,
): string {
  const starter = resolveCaptureTemplateMarkdown(templateId, t);
  if (!starter.trim()) return currentContent;
  const current = currentContent.trimEnd();
  return current.trim().length > 0 ? `${current}\n\n${starter}` : starter;
}
