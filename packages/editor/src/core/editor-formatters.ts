import { formatHostDisplayName } from "@inkade/core/pure";
import type { AdeKind } from "@inkade/core";
import type { InkadeTranslationSchema, t as inkadeT } from "@inkade/i18n";
import { useCallback, useEffect, useRef, useState } from "react";

export type InkadeTranslate = typeof inkadeT;

type NestedTranslationKey<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${NestedTranslationKey<T[K]>}`;
}[keyof T & string];

export type InkadeTranslationKey = NestedTranslationKey<InkadeTranslationSchema>;

export interface BoundedLruCacheOptions<V> {
  readonly maxTotalWeight?: number | undefined;
  readonly measureWeight?: ((value: V) => number) | undefined;
}

/**
 * Bounded LRU cache shared across Mermaid SVG rendering and Shiki code highlighting.
 */
export class BoundedLruCache<K, V> {
  private readonly store = new Map<K, { readonly value: V; readonly weight: number }>();
  private readonly maxEntries: number;
  private readonly maxTotalWeight: number | null;
  private readonly measureWeight: ((value: V) => number) | null;
  private currentTotalWeight = 0;

  constructor(maxEntries: number, options?: BoundedLruCacheOptions<V>) {
    this.maxEntries = Math.max(1, maxEntries);
    if (options?.maxTotalWeight !== undefined && options.measureWeight) {
      this.maxTotalWeight = Math.max(1, options.maxTotalWeight);
      this.measureWeight = options.measureWeight;
    } else {
      this.maxTotalWeight = null;
      this.measureWeight = null;
    }
  }

  get size(): number {
    return this.store.size;
  }

  get totalWeight(): number {
    return this.currentTotalWeight;
  }

  has(key: K): boolean {
    return this.store.has(key);
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (entry === undefined) return undefined;
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V): void {
    const existing = this.store.get(key);
    if (existing !== undefined) {
      this.currentTotalWeight -= existing.weight;
      this.store.delete(key);
    }

    const weight = this.measureWeight ? Math.max(0, this.measureWeight(value)) : 0;
    if (this.maxTotalWeight !== null && weight > this.maxTotalWeight) {
      return;
    }

    while (
      this.store.size >= this.maxEntries ||
      (this.maxTotalWeight !== null &&
        this.currentTotalWeight + weight > this.maxTotalWeight &&
        this.store.size > 0)
    ) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.store.get(oldestKey);
      if (oldest !== undefined) {
        this.currentTotalWeight -= oldest.weight;
      }
      this.store.delete(oldestKey);
    }

    this.store.set(key, { value, weight });
    this.currentTotalWeight += weight;
  }

  delete(key: K): boolean {
    const existing = this.store.get(key);
    if (existing === undefined) return false;
    this.currentTotalWeight -= existing.weight;
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
    this.currentTotalWeight = 0;
  }
}

export function formatAdeKindLabel(
  kind: AdeKind,
  translateFn: (key: "common.adeAny" | "common.adeGeneric") => string,
): string {
  const normalized = kind.trim().toLowerCase();
  if (!normalized || normalized === "any") {
    return translateFn("common.adeAny");
  }
  if (normalized === "generic") {
    return translateFn("common.adeGeneric");
  }
  return formatHostDisplayName(normalized, translateFn("common.adeAny"));
}

/**
 * Derives a clean single-line document title from extracted Markdown blocks/selections.
 */
export function deriveExtractedDocTitle(markdown: string, fallback = ""): string {
  const firstNonEmptyLine =
    markdown
      .split("\n")
      .find((line) => line.trim().length > 0) ?? "";
  const cleaned = firstNonEmptyLine.trim().replace(/^#+\s*/, "").slice(0, 80).trim();
  return cleaned || fallback;
}

const NUMERIC_CELL_STRIP_RE = /[,%$¥€£\s]/g;

/**
 * Normalizes numeric table cells (currency, commas, percent signs, whitespace) into finite numbers.
 * Used uniformly by both table column sorting and numeric column statistics.
 */
export function parseTableCellNumber(rawText: string): number | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(NUMERIC_CELL_STRIP_RE, "");
  if (!cleaned || cleaned === "-" || cleaned === "+" || cleaned === ".") {
    return null;
  }
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface SearchableWorkspaceDocLike {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
}

/**
 * Matches a workspace document by exact id, slug, or case-insensitive title.
 */
export function findWorkspaceDocByTarget<T extends SearchableWorkspaceDocLike>(
  workspaceDocs: readonly T[],
  targetOrId: string,
  resolvedDisplayTitle?: (doc: T) => string,
): T | undefined {
  const normalized = targetOrId.trim().toLowerCase();
  if (!normalized) return undefined;
  return workspaceDocs.find((doc) => {
    const titleCandidate = (resolvedDisplayTitle ? resolvedDisplayTitle(doc) : doc.title)
      .trim()
      .toLowerCase();
    return (
      doc.id.toLowerCase() === normalized ||
      doc.slug.toLowerCase() === normalized ||
      (titleCandidate.length > 0 && titleCandidate === normalized)
    );
  });
}

/**
 * Formats an ISO timestamp string into `YYYY-MM-DD` without raw substring slicing assumptions.
 */
export function formatIsoDatePrefix(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (dateMatch?.[1]) {
    return dateMatch[1];
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  const year = String(parsed.getUTCFullYear()).padStart(4, "0");
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  const day = String(parsed.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Formats an ISO timestamp into `HH:mm` (UTC for ISO instants) with safe fallback on partial inputs.
 */
export function formatCompactTimeHm(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const hours = String(parsed.getUTCHours()).padStart(2, "0");
    const minutes = String(parsed.getUTCMinutes()).padStart(2, "0");
    return `${hours}:${minutes}`;
  }
  const hmMatch = /\b(\d{2}:\d{2})/.exec(trimmed);
  return hmMatch?.[1] ?? trimmed;
}

export interface UseCopyFeedbackResult {
  readonly copied: boolean;
  readonly markCopied: () => void;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly reset: () => void;
}

/**
 * Manages transient clipboard copy confirmation state with automatic timer cleanup on unmount.
 */
export function useCopyFeedback(delayMs = 1500): UseCopyFeedbackResult {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const markCopied = useCallback((): void => {
    clearTimer();
    setCopied(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, delayMs);
  }, [clearTimer, delayMs]);

  const copyText = useCallback(
    async (text: string): Promise<boolean> => {
      if (!text) return false;
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          markCopied();
          return true;
        }
      } catch {
        // intentional-fallback: best-effort check failed; treat as false
        return false;
      }
      return false;
    },
    [markCopied],
  );

  const reset = useCallback((): void => {
    clearTimer();
    setCopied(false);
  }, [clearTimer]);

  return { copied, markCopied, copyText, reset };
}
