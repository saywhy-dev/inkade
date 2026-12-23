import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import {
  CLIPPER_TEMPLATE_MARKER,
  parseClipperTemplateFromDocumentTemplate,
  serializeClipperTemplateToDocumentTemplate,
  type ClipperTemplate,
} from "@inkade/core/pure";
import type { TemplateId } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import { computeTemplateDiff, type TemplateDiffSummary } from "./diff.ts";

export interface TemplateCloudDiffPreview {
  readonly cloudCount: number;
  readonly diff: TemplateDiffSummary;
  readonly merged?: ClipperTemplate[] | undefined;
}

/**
 * Read-only preview of pushing local templates to Inkade's `/api/v1/templates`.
 * Computes the diff between existing cloud templates and the local list before any upload.
 */
export async function previewPushTemplatesToInkade(
  client: InkadeClient,
  localTemplates: readonly ClipperTemplate[],
): Promise<TemplateCloudDiffPreview> {
  const existingCloud = await client.templates.list("clip");
  const cloudTemplates: ClipperTemplate[] = [];
  for (const docTpl of existingCloud) {
    if (!docTpl.contentMarkdown.includes(CLIPPER_TEMPLATE_MARKER)) continue;
    const parsed = parseClipperTemplateFromDocumentTemplate(docTpl);
    if (parsed) cloudTemplates.push(parsed);
  }
  // Cloud push upserts matching IDs and appends new ones without deleting unrelated cloud items.
  const targetById = new Map(cloudTemplates.map((tpl) => [tpl.id, tpl]));
  for (const local of localTemplates) {
    targetById.set(local.id, local);
  }
  return {
    cloudCount: cloudTemplates.length,
    diff: computeTemplateDiff(cloudTemplates, [...targetById.values()]),
  };
}

/**
 * Read-only preview of pulling cloud templates and merging into `localTemplates`.
 */
export async function previewPullTemplatesFromInkade(
  client: InkadeClient,
  localTemplates: readonly ClipperTemplate[] = BUILTIN_CLIPPER_TEMPLATES,
): Promise<TemplateCloudDiffPreview> {
  const cloudDocs = await client.templates.list("clip");
  const byId = new Map<string, ClipperTemplate>();
  for (const local of localTemplates) {
    byId.set(local.id, local);
  }
  let cloudCount = 0;
  for (const docTpl of cloudDocs) {
    if (!docTpl.contentMarkdown.includes(CLIPPER_TEMPLATE_MARKER)) continue;
    const parsed = parseClipperTemplateFromDocumentTemplate(docTpl);
    if (parsed) {
      cloudCount += 1;
      byId.set(parsed.id, parsed);
    }
  }
  const merged = [...byId.values()].sort((a, b) => b.priority - a.priority);
  return {
    cloudCount,
    merged,
    diff: computeTemplateDiff(localTemplates, merged),
  };
}

/**
 * Uploads local ClipperTemplates into Inkade's `/api/v1/templates` (`kind: "clip"`),
 * updating matching cloud entries cleanly without touching unrelated templates.
 */
export async function pushTemplatesToInkade(
  client: InkadeClient,
  templates: readonly ClipperTemplate[],
): Promise<number> {
  const existingCloud = await client.templates.list("clip");
  const cloudByClipperId = new Map<string, TemplateId>();
  for (const docTpl of existingCloud) {
    const parsed = parseClipperTemplateFromDocumentTemplate(docTpl);
    if (parsed) {
      cloudByClipperId.set(parsed.id, docTpl.id);
    }
  }

  let synced = 0;
  for (const tpl of templates) {
    const payload = serializeClipperTemplateToDocumentTemplate(tpl);
    const existingDocTplId = cloudByClipperId.get(tpl.id);
    if (existingDocTplId) {
      await client.templates.update(existingDocTplId, {
        name: payload.name,
        description: payload.description,
        contentMarkdown: payload.contentMarkdown,
      });
    } else {
      await client.templates.create(payload);
    }
    synced++;
  }

  return synced;
}

/**
 * Pulls ClipperTemplates from Inkade's `/api/v1/templates` and merges them with local templates.
 */
export async function pullTemplatesFromInkade(
  client: InkadeClient,
  localTemplates: readonly ClipperTemplate[] = BUILTIN_CLIPPER_TEMPLATES,
): Promise<ClipperTemplate[]> {
  const cloudDocs = await client.templates.list("clip");
  const byId = new Map<string, ClipperTemplate>();
  for (const local of localTemplates) {
    byId.set(local.id, local);
  }

  for (const docTpl of cloudDocs) {
    if (!docTpl.contentMarkdown.includes(CLIPPER_TEMPLATE_MARKER)) continue;
    const parsed = parseClipperTemplateFromDocumentTemplate(docTpl);
    if (parsed) {
      byId.set(parsed.id, parsed);
    }
  }

  return [...byId.values()].sort((a, b) => b.priority - a.priority);
}
