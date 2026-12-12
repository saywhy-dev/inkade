import { asSpaceId, normalizeClipUrl } from "@inkade/core/clipper-lite";
import {
  CLIPPER_ADE_DRAFT_KEY,
  CLIPPER_POPUP_DRAFT_KEY,
  getSessionOrLocalArea,
  readStored,
  removeStored,
  writeStored,
} from "./area.ts";
import type { PopupDraft } from "./types.ts";

const POPUP_DRAFT_TTL_MS = 10 * 60 * 1000;
const MAX_DRAFT_ENTRIES = 10;

interface DraftStoreEnvelope {
  readonly entries: Record<string, PopupDraft>;
}

interface AdeDraftEntry {
  readonly prompt: string;
  readonly savedAt: number;
}

interface AdeDraftEnvelope {
  readonly entries: Record<string, AdeDraftEntry>;
}

function toDraftKey(url: string): string {
  const normalized = normalizeClipUrl(url);
  return normalized || url.trim();
}

function normalizeDraftEntry(raw: unknown, nowMs: number): PopupDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Partial<PopupDraft>;
  if (typeof d.url !== "string" || typeof d.savedAt !== "number") return null;
  if (nowMs - d.savedAt > POPUP_DRAFT_TTL_MS) return null;
  return {
    url: d.url,
    title: typeof d.title === "string" ? d.title : "",
    tagsCsv: typeof d.tagsCsv === "string" ? d.tagsCsv : "",
    spaceId: typeof d.spaceId === "string" && d.spaceId.trim() ? asSpaceId(d.spaceId) : "",
    highlightNote: typeof d.highlightNote === "string" ? d.highlightNote : "",
    aiSummary: typeof d.aiSummary === "string" ? d.aiSummary : "",
    personalNote: typeof d.personalNote === "string" ? d.personalNote : "",
    bodyOverride: typeof d.bodyOverride === "string" ? d.bodyOverride : "",
    savedAt: d.savedAt,
  };
}

function parseEnvelope(raw: unknown, nowMs: number): DraftStoreEnvelope {
  const entries: Record<string, PopupDraft> = {};
  if (!raw || typeof raw !== "object") return { entries };

  const obj = raw as { readonly entries?: Record<string, unknown> } & Partial<PopupDraft>;
  if (obj.entries && typeof obj.entries === "object") {
    for (const [key, val] of Object.entries(obj.entries)) {
      const normalized = normalizeDraftEntry(val, nowMs);
      if (normalized) entries[key] = normalized;
    }
  } else {
    // Migrate legacy single-draft record gracefully
    const legacy = normalizeDraftEntry(obj, nowMs);
    if (legacy) {
      entries[toDraftKey(legacy.url)] = legacy;
    }
  }
  return { entries };
}

function pruneLru<T extends { readonly savedAt: number }>(
  entries: Record<string, T>,
): Record<string, T> {
  const pairs = Object.entries(entries).sort((a, b) => b[1].savedAt - a[1].savedAt);
  const next: Record<string, T> = {};
  for (const [key, val] of pairs.slice(0, MAX_DRAFT_ENTRIES)) {
    next[key] = val;
  }
  return next;
}

/**
 * Monotonic discard generations, one per draft key.
 *
 * `clearPopupDraft` bumps the generation for its key synchronously (and `clearAllPopupDrafts`
 * bumps every known key). A `savePopupDraft` captures the generation when it is called and
 * re-checks it after its awaited storage read, so a save that resolves *after* a discard is
 * dropped instead of resurrecting the clipped draft (`bodyEditedManually` would otherwise make
 * that stale body win over a fresh extraction).
 */
const draftDiscardGenerations = new Map<string, number>();

/** Serializes save/clear read-modify-write sequences so they cannot interleave. */
let popupDraftWriteChain: Promise<unknown> = Promise.resolve();

function withPopupDraftLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = popupDraftWriteChain.then(operation, operation);
  popupDraftWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function bumpDraftDiscardGeneration(key: string): void {
  draftDiscardGenerations.set(key, (draftDiscardGenerations.get(key) ?? 0) + 1);
}

function currentDraftGeneration(key: string): number {
  return draftDiscardGenerations.get(key) ?? 0;
}

export async function savePopupDraft(
  draft: Omit<PopupDraft, "savedAt">,
  nowMs: number = Date.now(),
): Promise<void> {
  const key = toDraftKey(draft.url);
  if (!key) return;
  const startedGeneration = currentDraftGeneration(key);
  await withPopupDraftLock(async () => {
    if (currentDraftGeneration(key) !== startedGeneration) return;
    const area = getSessionOrLocalArea();
    const current =
      (await readStored(area, CLIPPER_POPUP_DRAFT_KEY, (raw) => parseEnvelope(raw, nowMs))) ?? {
        entries: {},
      };
    if (currentDraftGeneration(key) !== startedGeneration) return;
    const nextEntries = pruneLru({
      ...current.entries,
      [key]: { ...draft, savedAt: nowMs },
    });
    await writeStored(area, CLIPPER_POPUP_DRAFT_KEY, { entries: nextEntries });
  });
}

export async function loadPopupDraft(
  url: string,
  nowMs: number = Date.now(),
): Promise<PopupDraft | null> {
  const key = toDraftKey(url);
  if (!key) return null;
  const envelope = await readStored(
    getSessionOrLocalArea(),
    CLIPPER_POPUP_DRAFT_KEY,
    (raw) => parseEnvelope(raw, nowMs),
  );
  return envelope?.entries[key] ?? null;
}

export async function clearPopupDraft(url?: string): Promise<void> {
  const area = getSessionOrLocalArea();
  if (!url) {
    for (const key of [...draftDiscardGenerations.keys()]) bumpDraftDiscardGeneration(key);
    await withPopupDraftLock(() => removeStored(area, CLIPPER_POPUP_DRAFT_KEY));
    return;
  }
  const key = toDraftKey(url);
  // Bumped before the lock so both a queued and an in-flight save observe the discard.
  bumpDraftDiscardGeneration(key);
  await withPopupDraftLock(async () => {
    const current = await readStored(area, CLIPPER_POPUP_DRAFT_KEY, (raw) =>
      parseEnvelope(raw, Date.now()),
    );
    if (!current || !(key in current.entries)) return;
    const nextEntries = { ...current.entries };
    delete nextEntries[key];
    if (Object.keys(nextEntries).length === 0) {
      await removeStored(area, CLIPPER_POPUP_DRAFT_KEY);
    } else {
      await writeStored(area, CLIPPER_POPUP_DRAFT_KEY, { entries: nextEntries });
    }
  });
}

export async function clearAllPopupDrafts(): Promise<void> {
  for (const key of [...draftDiscardGenerations.keys()]) bumpDraftDiscardGeneration(key);
  const area = getSessionOrLocalArea();
  await Promise.all([
    removeStored(area, CLIPPER_POPUP_DRAFT_KEY),
    removeStored(area, CLIPPER_ADE_DRAFT_KEY),
  ]);
}

export interface PopupDraftSnapshotEntry {
  readonly key: string;
  readonly draft: PopupDraft;
}

export interface AdeDraftSnapshotEntry {
  readonly key: string;
  readonly prompt: string;
  readonly savedAt: number;
}

/**
 * Reads every live popup draft as a plain, serializable snapshot so a connection change can seal
 * them in the per-scope quarantine slot instead of destroying them.
 */
export async function snapshotPopupDrafts(
  nowMs: number = Date.now(),
): Promise<PopupDraftSnapshotEntry[]> {
  return withPopupDraftLock(async () => {
    const envelope = await readStored(
      getSessionOrLocalArea(),
      CLIPPER_POPUP_DRAFT_KEY,
      (raw) => parseEnvelope(raw, nowMs),
    );
    if (!envelope) return [];
    return Object.entries(envelope.entries).map(([key, draft]) => ({ key, draft }));
  });
}

/**
 * Atomically replaces the live popup draft set (used when restoring a sealed slot). Discard
 * generations are bumped first so an in-flight save from the previous scope cannot resurrect.
 */
export async function replacePopupDrafts(
  entries: readonly PopupDraftSnapshotEntry[],
  nowMs: number = Date.now(),
): Promise<void> {
  for (const key of [...draftDiscardGenerations.keys()]) bumpDraftDiscardGeneration(key);
  await withPopupDraftLock(async () => {
    const area = getSessionOrLocalArea();
    if (entries.length === 0) {
      await removeStored(area, CLIPPER_POPUP_DRAFT_KEY);
      return;
    }
    const nextEntries: Record<string, PopupDraft> = {};
    for (const { key, draft } of entries) {
      if (nowMs - draft.savedAt > POPUP_DRAFT_TTL_MS) continue;
      nextEntries[key] = draft;
    }
    if (Object.keys(nextEntries).length === 0) {
      await removeStored(area, CLIPPER_POPUP_DRAFT_KEY);
      return;
    }
    await writeStored(area, CLIPPER_POPUP_DRAFT_KEY, { entries: pruneLru(nextEntries) });
  });
}

export async function snapshotAdeDrafts(
  nowMs: number = Date.now(),
): Promise<AdeDraftSnapshotEntry[]> {
  const envelope = await readStored(
    getSessionOrLocalArea(),
    CLIPPER_ADE_DRAFT_KEY,
    (raw) => parseAdeEnvelope(raw, nowMs),
  );
  if (!envelope) return [];
  return Object.entries(envelope.entries).map(([key, entry]) => ({
    key,
    prompt: entry.prompt,
    savedAt: entry.savedAt,
  }));
}

export async function replaceAdeDrafts(
  entries: readonly AdeDraftSnapshotEntry[],
  nowMs: number = Date.now(),
): Promise<void> {
  const area = getSessionOrLocalArea();
  const next: Record<string, AdeDraftEntry> = {};
  for (const entry of entries) {
    if (nowMs - entry.savedAt > POPUP_DRAFT_TTL_MS) continue;
    next[entry.key] = { prompt: entry.prompt, savedAt: entry.savedAt };
  }
  if (Object.keys(next).length === 0) {
    await removeStored(area, CLIPPER_ADE_DRAFT_KEY);
    return;
  }
  await writeStored(area, CLIPPER_ADE_DRAFT_KEY, { entries: pruneLru(next) });
}

function parseAdeEnvelope(raw: unknown, nowMs: number): AdeDraftEnvelope {
  const entries: Record<string, AdeDraftEntry> = {};
  if (!raw || typeof raw !== "object") return { entries };
  const obj = raw as { readonly entries?: Record<string, unknown> };
  if (!obj.entries || typeof obj.entries !== "object") return { entries };
  for (const [key, val] of Object.entries(obj.entries)) {
    if (!val || typeof val !== "object") continue;
    const entry = val as Partial<AdeDraftEntry>;
    if (
      typeof entry.prompt === "string" &&
      typeof entry.savedAt === "number" &&
      nowMs - entry.savedAt <= POPUP_DRAFT_TTL_MS
    ) {
      entries[key] = { prompt: entry.prompt, savedAt: entry.savedAt };
    }
  }
  return { entries };
}

export async function saveAdeDraft(
  url: string,
  prompt: string,
  nowMs: number = Date.now(),
): Promise<void> {
  const key = toDraftKey(url);
  if (!key) return;
  const area = getSessionOrLocalArea();
  const current =
    (await readStored(area, CLIPPER_ADE_DRAFT_KEY, (raw) => parseAdeEnvelope(raw, nowMs))) ?? {
      entries: {},
    };
  if (!prompt.trim()) {
    const next = { ...current.entries };
    delete next[key];
    await writeStored(area, CLIPPER_ADE_DRAFT_KEY, { entries: next });
    return;
  }
  const nextEntries = pruneLru({
    ...current.entries,
    [key]: { prompt, savedAt: nowMs },
  });
  await writeStored(area, CLIPPER_ADE_DRAFT_KEY, { entries: nextEntries });
}

export async function loadAdeDraft(url: string, nowMs: number = Date.now()): Promise<string> {
  const key = toDraftKey(url);
  if (!key) return "";
  const envelope = await readStored(
    getSessionOrLocalArea(),
    CLIPPER_ADE_DRAFT_KEY,
    (raw) => parseAdeEnvelope(raw, nowMs),
  );
  return envelope?.entries[key]?.prompt ?? "";
}

export async function clearAdeDraft(url: string): Promise<void> {
  await saveAdeDraft(url, "");
}
