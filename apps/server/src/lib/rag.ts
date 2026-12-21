import { DEFAULT_LOCAL_EMBEDDING_DIMENSIONS, fnv1a32, tokenizeForSearch } from "@inkade/core";

/** Bounded prefix for the offline hashed embedding; indexing the whole document is unnecessary. */
const MAX_LOCAL_EMBEDDING_TEXT_CHARS = 20_000;

export interface RrfEntry<T> {
  readonly key: string;
  readonly item: T;
}

export interface RrfFusionOptions {
  readonly k?: number | undefined;
  readonly weights?: readonly number[] | undefined;
}

export interface RrfFusedItem<T> {
  readonly key: string;
  readonly item: T;
  readonly score: number;
  readonly ranks: readonly (number | null)[];
}

/**
 * Computes cosine similarity in [-1, 1] between two numeric vectors.
 * Returns 0 if either vector is empty, zero-norm, or lengths differ.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }

  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  if (sim > 1) return 1;
  if (sim < -1) return -1;
  return sim;
}

const ASCII_WORD_TOKEN_RE = /^[a-z0-9_]+$/;

function isWhitespaceCode(code: number): boolean {
  if (code <= 0x20) {
    return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  }
  return (
    code === 0x00a0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function isSingleCodePoint(token: string): boolean {
  if (token.length <= 1) return true;
  if (token.length !== 2) return false;
  const high = token.charCodeAt(0);
  const low = token.charCodeAt(1);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

function extractWeightedFeatures(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const tokenized = tokenizeForSearch(text);
  if (!tokenized) return counts;

  const len = tokenized.length;
  let pos = 0;
  while (pos < len) {
    while (pos < len && isWhitespaceCode(tokenized.charCodeAt(pos))) {
      pos += 1;
    }
    if (pos >= len) break;
    let end = pos + 1;
    while (end < len && !isWhitespaceCode(tokenized.charCodeAt(end))) {
      end += 1;
    }
    const token = tokenized.slice(pos, end);
    pos = end;

    const baseWeight = isSingleCodePoint(token) ? 0.65 : 1.35;
    counts.set(`t:${token}`, (counts.get(`t:${token}`) ?? 0) + baseWeight);

    if (token.length >= 4 && ASCII_WORD_TOKEN_RE.test(token)) {
      for (let i = 0; i <= token.length - 3; i++) {
        const trigram = token.slice(i, i + 3);
        counts.set(`g3:${trigram}`, (counts.get(`g3:${trigram}`) ?? 0) + 0.5);
      }
    }
  }

  return counts;
}

/**
 * Deterministic lightweight local hashed TF/n-gram embedding vectorizer.
 * Works offline with zero external LLM/embedding endpoints for both CJK and Latin text.
 */
export function computeLocalTextEmbedding(
  text: string,
  dimensions = DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
): number[] {
  const dim = Math.max(1, Math.floor(dimensions));
  const vec = new Array<number>(dim).fill(0);
  const features = extractWeightedFeatures(text.slice(0, MAX_LOCAL_EMBEDDING_TEXT_CHARS));
  if (features.size === 0) {
    return vec;
  }

  for (const [feature, rawWeight] of features) {
    const tfWeight = 1 + Math.log(Math.max(1, rawWeight));
    const h1 = fnv1a32(feature, 0x811c9dc5);
    const h2 = fnv1a32(feature, 0x9e3779b9);
    const bucket = h1 % dim;
    const sign = (h2 & 1) === 0 ? 1 : -1;
    vec[bucket] = (vec[bucket] ?? 0) + sign * tfWeight;
  }

  let normSq = 0;
  for (let i = 0; i < dim; i++) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  if (normSq === 0) {
    return vec;
  }

  const norm = Math.sqrt(normSq);
  for (let i = 0; i < dim; i++) {
    vec[i] = Number(((vec[i] ?? 0) / norm).toFixed(8));
  }
  return vec;
}

/**
 * Pure MIT Reciprocal Rank Fusion (RRF) combining multiple ranked retrieval lists.
 */
export function computeRrfFusion<T>(
  rankedLists: readonly (readonly RrfEntry<T>[])[],
  options?: RrfFusionOptions,
): RrfFusedItem<T>[] {
  const k = options?.k ?? 60;
  const listCount = rankedLists.length;

  interface Acc {
    readonly key: string;
    readonly item: T;
    score: number;
    ranks: Array<number | null>;
    bestRank: number;
  }

  const map = new Map<string, Acc>();

  for (let listIdx = 0; listIdx < listCount; listIdx++) {
    const list = rankedLists[listIdx] ?? [];
    const weight = options?.weights?.[listIdx] ?? 1;
    const seenInList = new Set<string>();

    for (let idx = 0; idx < list.length; idx++) {
      const entry = list[idx];
      if (!entry || seenInList.has(entry.key)) continue;
      seenInList.add(entry.key);

      const rank = idx + 1;
      const contribution = weight / (k + rank);
      let acc = map.get(entry.key);
      if (!acc) {
        acc = {
          key: entry.key,
          item: entry.item,
          score: 0,
          ranks: new Array<number | null>(listCount).fill(null),
          bestRank: rank,
        };
        map.set(entry.key, acc);
      }

      acc.score += contribution;
      acc.ranks[listIdx] = rank;
      if (rank < acc.bestRank) {
        acc.bestRank = rank;
      }
    }
  }

  return [...map.values()]
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.bestRank !== b.bestRank) return a.bestRank - b.bestRank;
      return a.key.localeCompare(b.key);
    })
    .map(({ key, item, score, ranks }) => ({
      key,
      item,
      score,
      ranks,
    }));
}

/**
 * Computes the L2-normalized centroid vector across non-empty vectors of matching dimension.
 */
export function averageVectors(vectors: readonly (readonly number[])[]): number[] {
  const first = vectors[0];
  if (!first || first.length === 0) return [];
  const dim = first.length;
  const sum = new Array<number>(dim).fill(0);
  let count = 0;
  for (const vec of vectors) {
    if (vec.length !== dim) continue;
    count += 1;
    for (let i = 0; i < dim; i++) {
      sum[i] = (sum[i] ?? 0) + (vec[i] ?? 0);
    }
  }
  if (count === 0) return [];
  let normSq = 0;
  for (let i = 0; i < dim; i++) {
    const v = (sum[i] ?? 0) / count;
    sum[i] = v;
    normSq += v * v;
  }
  if (normSq === 0) return sum;
  const norm = Math.sqrt(normSq);
  for (let i = 0; i < dim; i++) {
    sum[i] = Number(((sum[i] ?? 0) / norm).toFixed(8));
  }
  return sum;
}
