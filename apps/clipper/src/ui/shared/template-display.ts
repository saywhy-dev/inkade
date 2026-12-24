import type { ClipperTranslateFn } from "./clipper-ui-helpers.ts";

const BUILTIN_TEMPLATE_NAME_KEYS = {
  "通用网页文章": "clipper.builtinTemplateDefaultArticle",
  "技术文档与论文": "clipper.builtinTemplateTechPaper",
  "GitHub 仓库卡片": "clipper.builtinTemplateGithubRepo",
  "AI 对话归档": "clipper.builtinTemplateAiChat",
  "视频与字幕笔记": "clipper.builtinTemplateVideoNotes",
  "中文社媒快藏": "clipper.builtinTemplateSocialPost",
} as const;

type BuiltinTemplateDefaultName = keyof typeof BUILTIN_TEMPLATE_NAME_KEYS;

export function localizeBuiltinTemplateName(name: string, t: ClipperTranslateFn): string {
  if (Object.hasOwn(BUILTIN_TEMPLATE_NAME_KEYS, name)) {
    return t(BUILTIN_TEMPLATE_NAME_KEYS[name as BuiltinTemplateDefaultName]);
  }
  return name;
}
