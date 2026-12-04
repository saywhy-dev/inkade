import { clipperTemplateSchema, type ClipperTemplate } from "@inkade/core";
import {
  CLIPPER_TEMPLATES_KEY,
  getSyncOrLocalArea,
  readStored,
  writeStored,
} from "./area.ts";

function parseTemplateList(raw: unknown): ClipperTemplate[] | null {
  if (!Array.isArray(raw)) return null;
  const valid: ClipperTemplate[] = [];
  for (const item of raw) {
    const parsed = clipperTemplateSchema.safeParse(item);
    if (parsed.success) valid.push(parsed.data);
  }
  return valid;
}

export async function loadStoredClipperTemplates(): Promise<ClipperTemplate[] | null> {
  return readStored(getSyncOrLocalArea(), CLIPPER_TEMPLATES_KEY, parseTemplateList);
}

export async function saveStoredClipperTemplates(
  templates: readonly ClipperTemplate[],
): Promise<void> {
  await writeStored(getSyncOrLocalArea(), CLIPPER_TEMPLATES_KEY, [...templates]);
}
