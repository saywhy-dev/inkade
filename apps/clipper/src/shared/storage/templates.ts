import { clipperTemplateSchema, type ClipperTemplate } from "@inkade/core";
import {
  CLIPPER_TEMPLATES_KEY,
  getLocalOnlyArea,
  getSyncOrLocalArea,
  readStored,
  removeStored,
  writeStored,
} from "./area.ts";

// chrome.storage.sync QUOTA_BYTES_PER_ITEM is 8192 B; keep headroom for the key + JSON envelope.
const SYNC_ITEM_SAFE_BYTES = 7000;

function parseTemplateList(raw: unknown): ClipperTemplate[] | null {
  if (!Array.isArray(raw)) return null;
  const valid: ClipperTemplate[] = [];
  for (const item of raw) {
    const parsed = clipperTemplateSchema.safeParse(item);
    if (parsed.success) valid.push(parsed.data);
  }
  return valid;
}

function utf8ByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export async function loadStoredClipperTemplates(): Promise<ClipperTemplate[] | null> {
  const synced = await readStored(getSyncOrLocalArea(), CLIPPER_TEMPLATES_KEY, parseTemplateList);
  if (synced) return synced;
  return readStored(getLocalOnlyArea(), CLIPPER_TEMPLATES_KEY, parseTemplateList);
}

export async function saveStoredClipperTemplates(
  templates: readonly ClipperTemplate[],
): Promise<void> {
  const list = [...templates];
  const syncArea = getSyncOrLocalArea();
  const localArea = getLocalOnlyArea();

  // Local storage has no 8 KB per-item cap, so it always receives the full set.
  await writeStored(localArea, CLIPPER_TEMPLATES_KEY, list);

  if (utf8ByteLength(list) <= SYNC_ITEM_SAFE_BYTES) {
    await writeStored(syncArea, CLIPPER_TEMPLATES_KEY, list);
    return;
  }
  // A stale small sync copy would shadow the oversized local set on load.
  if (syncArea && syncArea !== localArea) {
    await removeStored(syncArea, CLIPPER_TEMPLATES_KEY);
  }
  // shortcut: template sets over ~7 KB do not sync across devices, upgrade when templates are
  // chunked across multiple sync items.
}
