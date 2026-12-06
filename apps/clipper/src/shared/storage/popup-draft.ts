import { asSpaceId } from "@inkade/core";
import {
  CLIPPER_POPUP_DRAFT_KEY,
  getSessionOrLocalArea,
  readStored,
  removeStored,
  writeStored,
} from "./area.ts";
import type { PopupDraft } from "./types.ts";

const POPUP_DRAFT_TTL_MS = 10 * 60 * 1000;

function normalizeDraft(raw: unknown, url: string, nowMs: number = Date.now()): PopupDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Partial<PopupDraft>;
  if (typeof d.url !== "string" || d.url !== url || typeof d.savedAt !== "number") return null;
  if (nowMs - d.savedAt > POPUP_DRAFT_TTL_MS) return null;
  return {
    url: d.url,
    title: typeof d.title === "string" ? d.title : "",
    tagsCsv: typeof d.tagsCsv === "string" ? d.tagsCsv : "",
    spaceId: typeof d.spaceId === "string" && d.spaceId.trim() ? asSpaceId(d.spaceId) : "",
    highlightNote: typeof d.highlightNote === "string" ? d.highlightNote : "",
    aiSummary: typeof d.aiSummary === "string" ? d.aiSummary : "",
    savedAt: d.savedAt,
  };
}

export async function savePopupDraft(
  draft: Omit<PopupDraft, "savedAt">,
  nowMs: number = Date.now(),
): Promise<void> {
  const full: PopupDraft = { ...draft, savedAt: nowMs };
  await writeStored(getSessionOrLocalArea(), CLIPPER_POPUP_DRAFT_KEY, full);
}

export async function loadPopupDraft(
  url: string,
  nowMs: number = Date.now(),
): Promise<PopupDraft | null> {
  return readStored(getSessionOrLocalArea(), CLIPPER_POPUP_DRAFT_KEY, (raw) =>
    normalizeDraft(raw, url, nowMs),
  );
}

export async function clearPopupDraft(): Promise<void> {
  await removeStored(getSessionOrLocalArea(), CLIPPER_POPUP_DRAFT_KEY);
}
