import type { DocumentSummary } from "@inkade/core";
import { readKvString, removeKvKey, writeKvString } from "../../storage/kv.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import type { SearchKindFilter } from "./search-helpers.ts";

const MAX_RECENT_SEARCHES = 8;
const MAX_RECENT_DOCS_PER_GROUP = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RecentDocumentGroups {
  readonly today: readonly DocumentSummary[];
  readonly thisWeek: readonly DocumentSummary[];
  readonly earlier: readonly DocumentSummary[];
}

function normalizeQuery(raw: string): string {
  return raw.trim();
}

function sameQuery(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function sanitizeEntries(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const entries: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = normalizeQuery(item);
    if (!trimmed) continue;
    if (entries.some((existing) => sameQuery(existing, trimmed))) continue;
    entries.push(trimmed);
    if (entries.length >= MAX_RECENT_SEARCHES) break;
  }
  return entries;
}

function persistEntries(entries: readonly string[]): void {
  if (entries.length === 0) {
    removeKvKey(MOBILE_KV_KEYS.recentSearches);
    return;
  }
  writeKvString(MOBILE_KV_KEYS.recentSearches, JSON.stringify(entries));
}

/**
 * Loads persisted recent search queries (newest first, bounded to 8).
 * Corrupted or malformed KV payloads degrade gracefully to an empty list.
 */
export function loadRecentSearches(): readonly string[] {
  const raw = readKvString(MOBILE_KV_KEYS.recentSearches);
  if (!raw) return [];
  try {
    return sanitizeEntries(JSON.parse(raw));
  } catch {
    // intentional-fallback: corrupted KV payload is ignored instead of crashing search.
    return [];
  }
}

/**
 * Records a trimmed non-empty query at the front of the persisted list, deduping
 * case-insensitively and capping storage at 8 newest-first entries.
 */
export function recordRecentSearch(query: string): readonly string[] {
  const current = loadRecentSearches();
  const trimmed = normalizeQuery(query);
  if (!trimmed) return current;
  const next = [trimmed, ...current.filter((entry) => !sameQuery(entry, trimmed))].slice(
    0,
    MAX_RECENT_SEARCHES,
  );
  persistEntries(next);
  return next;
}

/**
 * Removes a query from persisted recent searches case-insensitively.
 */
export function removeRecentSearch(query: string): readonly string[] {
  const trimmed = normalizeQuery(query);
  const current = loadRecentSearches();
  if (!trimmed) return current;
  const next = current.filter((entry) => !sameQuery(entry, trimmed));
  if (next.length === current.length) return current;
  persistEntries(next);
  return next;
}

/**
 * Clears all persisted recent search queries.
 */
export function clearRecentSearches(): void {
  removeKvKey(MOBILE_KV_KEYS.recentSearches);
}

function matchesKindFilter(doc: DocumentSummary, kindFilter: SearchKindFilter): boolean {
  if (kindFilter === "task" || kindFilter === "project") return false;
  if (kindFilter === "all") return true;
  return doc.kind === kindFilter;
}

function startOfLocalDay(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function toTimestamp(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Groups active (non-trashed) documents into Today / This Week / Earlier sections
 * relative to local calendar day boundaries, sorted newest `updatedAt` first and
 * capped per group for scannability. `This Week` covers the rolling 7-day window
 * starting at local midnight six days before `now`.
 */
export function groupRecentDocumentsByRecency(
  docs: readonly DocumentSummary[],
  now: Date,
  kindFilter: SearchKindFilter = "all",
): RecentDocumentGroups {
  const startOfToday = startOfLocalDay(now);
  const startOfWeekWindow = startOfToday - 6 * DAY_MS;

  const sorted = docs
    .filter((doc) => !doc.trashedAt && matchesKindFilter(doc, kindFilter))
    .map((doc) => ({ doc, updatedMs: toTimestamp(doc.updatedAt) }))
    .sort((a, b) => b.updatedMs - a.updatedMs);

  const today: DocumentSummary[] = [];
  const thisWeek: DocumentSummary[] = [];
  const earlier: DocumentSummary[] = [];

  for (const { doc, updatedMs } of sorted) {
    if (updatedMs >= startOfToday) {
      if (today.length < MAX_RECENT_DOCS_PER_GROUP) today.push(doc);
    } else if (updatedMs >= startOfWeekWindow) {
      if (thisWeek.length < MAX_RECENT_DOCS_PER_GROUP) thisWeek.push(doc);
    } else if (earlier.length < MAX_RECENT_DOCS_PER_GROUP) {
      earlier.push(doc);
    }
  }

  return { today, thisWeek, earlier };
}
