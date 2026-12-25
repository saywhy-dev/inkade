import { countBpeTokens, truncateToTokenBudget } from "./token-counting.ts";
import type { DocumentId } from "./ids.ts";
import { sha256Hex } from "./sync/hash.ts";
import type { DocumentKind } from "./types/common.ts";
import type { ContentTrustTier } from "./types/trust.ts";
import type { WorkflowScopeType } from "./types/workflow.ts";
import { DOCUMENT_KINDS } from "./types/common.ts";
import { CONTENT_TRUST_TIERS } from "./types/trust.ts";
import { WORKFLOW_SCOPE_TYPES } from "./types/workflow.ts";

export const GUIDANCE_MAX_SPACE_DEPTH = 3 as const;
export const GUIDANCE_MAX_TOKENS_PER_LAYER = 1500 as const;
export const GUIDANCE_DEFAULT_MAX_TOTAL_TOKENS = 6000 as const;

export const GUIDANCE_ERROR_CODES = {
  UNATTESTED: "GUIDANCE_UNATTESTED",
} as const;

export type GuidanceRejectionReason =
  | "trashed"
  | "unsupported_kind"
  | "untrusted_tier"
  | "missing_attestation"
  | "missing_hash"
  | "hash_mismatch";

export interface GuidanceLayerRef {
  readonly layerKind: WorkflowScopeType;
  readonly scopeId: string;
  readonly docId: DocumentId;
}

export interface GuidanceLayerCandidate extends GuidanceLayerRef {
  readonly scopeName?: string | undefined;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly contentHash: string;
  readonly trustTier: ContentTrustTier;
  readonly ownerAttestedAt: string | null;
  readonly ownerAttestedHash: string | null;
  readonly trashedAt?: string | null | undefined;
  readonly documentKind?: DocumentKind | undefined;
  /** Space distance from target entity (`0` = closest child Space, `1` = parent, etc.). */
  readonly depth?: number | undefined;
}

export interface GuidanceRejection extends GuidanceLayerRef {
  readonly code: typeof GUIDANCE_ERROR_CODES.UNATTESTED;
  readonly reason: GuidanceRejectionReason;
}

export type GuidanceDropReason = "depth_cap" | "duplicate_layer" | "total_budget_exceeded";

export interface DroppedGuidanceLayer extends GuidanceLayerRef {
  readonly title: string;
  readonly tokens: number;
  readonly reason: GuidanceDropReason;
}

export interface ResolvedGuidanceLayer extends GuidanceLayerRef {
  readonly scopeName?: string | undefined;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly contentHash: string;
  readonly tokens: number;
  readonly truncated: boolean;
  readonly precedence: number;
  readonly depth: number;
}

export interface ResolveGuidanceOptions {
  readonly maxSpaceDepth?: number | undefined;
  readonly maxTokensPerLayer?: number | undefined;
  readonly maxTotalTokens?: number | undefined;
}

export interface ResolvedHierarchicalGuidance {
  readonly layers: readonly ResolvedGuidanceLayer[];
  readonly rejections: readonly GuidanceRejection[];
  readonly dropped: readonly DroppedGuidanceLayer[];
  readonly totalTokens: number;
  readonly maxTokensPerLayer: number;
  readonly maxTotalTokens: number;
  readonly renderedMarkdown: string;
}

interface NormalizedAttestedLayer extends Omit<ResolvedGuidanceLayer, "precedence"> {
  readonly orderIndex: number;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

/**
 * Computes the canonical SHA-256 content digest used to bind `owner_attested_hash`
 * to a guidance document's normalized title and Markdown body.
 */
export function computeGuidanceContentHash(title: string, contentMarkdown: string): string {
  return sha256Hex(`${title.trim()}\n---\n${contentMarkdown}`);
}

function rejectCandidate(
  candidate: GuidanceLayerCandidate,
  reason: GuidanceRejectionReason,
): GuidanceRejection {
  return {
    code: GUIDANCE_ERROR_CODES.UNATTESTED,
    docId: candidate.docId,
    layerKind: candidate.layerKind,
    scopeId: candidate.scopeId,
    reason,
  };
}

/**
 * Fails closed whenever a guidance document is not owner-authored or lacks a valid
 * matching `owner_attested_hash` + `owner_attested_at` attestation.
 */
export function validateGuidanceAttestation(
  candidate: GuidanceLayerCandidate,
): GuidanceRejection | null {
  if (candidate.trashedAt != null) {
    return rejectCandidate(candidate, "trashed");
  }
  if (candidate.documentKind && candidate.documentKind !== DOCUMENT_KINDS.byKey.Article) {
    return rejectCandidate(candidate, "unsupported_kind");
  }
  if (candidate.trustTier !== CONTENT_TRUST_TIERS.byKey.OwnerAuthored) {
    return rejectCandidate(candidate, "untrusted_tier");
  }
  if (!candidate.ownerAttestedAt || candidate.ownerAttestedAt.trim().length === 0) {
    return rejectCandidate(candidate, "missing_attestation");
  }
  if (
    !candidate.ownerAttestedHash ||
    !SHA256_HEX_RE.test(candidate.ownerAttestedHash) ||
    candidate.contentHash.trim().length === 0
  ) {
    return rejectCandidate(candidate, "missing_hash");
  }
  const normalizedAttestedHash = candidate.ownerAttestedHash.toLowerCase();
  const expectedHash = computeGuidanceContentHash(candidate.title, candidate.contentMarkdown);
  if (
    normalizedAttestedHash !== expectedHash ||
    normalizedAttestedHash !== candidate.contentHash.trim().toLowerCase()
  ) {
    return rejectCandidate(candidate, "hash_mismatch");
  }
  return null;
}

function fitLayerContentToBudget(
  rawMarkdown: string,
  maxTokens: number,
): { readonly contentMarkdown: string; readonly tokens: number; readonly truncated: boolean } {
  const trimmed = rawMarkdown.trim();
  if (!trimmed) {
    return { contentMarkdown: "", tokens: 0, truncated: false };
  }
  const fullTokens = countBpeTokens(trimmed);
  if (fullTokens <= maxTokens) {
    return { contentMarkdown: trimmed, tokens: fullTokens, truncated: false };
  }
  let sliced = truncateToTokenBudget(trimmed, maxTokens);
  let tokens = countBpeTokens(sliced);
  while (sliced && tokens > maxTokens) {
    const next = truncateToTokenBudget(sliced, Math.max(0, maxTokens - 1));
    const nextTokens = countBpeTokens(next);
    if (nextTokens >= tokens) {
      sliced = "";
      tokens = 0;
      break;
    }
    sliced = next;
    tokens = nextTokens;
  }
  return { contentMarkdown: sliced, tokens, truncated: true };
}

function toDropped(
  layer: Pick<NormalizedAttestedLayer, "layerKind" | "scopeId" | "docId" | "title" | "tokens">,
  reason: GuidanceDropReason,
): DroppedGuidanceLayer {
  return {
    layerKind: layer.layerKind,
    scopeId: layer.scopeId,
    docId: layer.docId,
    title: layer.title,
    tokens: layer.tokens,
    reason,
  };
}

function selectSingleLayerBucket(
  items: readonly NormalizedAttestedLayer[],
  dropped: DroppedGuidanceLayer[],
): NormalizedAttestedLayer | null {
  const first = items[0];
  if (!first) return null;
  for (let i = 1; i < items.length; i += 1) {
    const extra = items[i];
    if (extra) {
      dropped.push(toDropped(extra, "depth_cap"));
    }
  }
  return first;
}

function selectSpaceLayers(
  items: readonly NormalizedAttestedLayer[],
  maxSpaceDepth: number,
  dropped: DroppedGuidanceLayer[],
): NormalizedAttestedLayer[] {
  const sortedClosestFirst = [...items].sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.orderIndex - b.orderIndex;
  });
  const kept = sortedClosestFirst.slice(0, maxSpaceDepth);
  for (const extra of sortedClosestFirst.slice(maxSpaceDepth)) {
    dropped.push(toDropped(extra, "depth_cap"));
  }
  // Return farthest -> closest so base ancestor appears before overriding child Space.
  return kept.reverse();
}

function enforceTotalBudget(
  orderedBaseToSpecific: NormalizedAttestedLayer[],
  maxTotalTokens: number,
  dropped: DroppedGuidanceLayer[],
): NormalizedAttestedLayer[] {
  if (maxTotalTokens <= 0) {
    for (const layer of orderedBaseToSpecific) {
      dropped.push(toDropped(layer, "total_budget_exceeded"));
    }
    return [];
  }

  let total = orderedBaseToSpecific.reduce((sum, layer) => sum + layer.tokens, 0);
  while (total > maxTotalTokens && orderedBaseToSpecific.length > 1) {
    const farthest = orderedBaseToSpecific.shift();
    if (!farthest) break;
    total -= farthest.tokens;
    dropped.push(toDropped(farthest, "total_budget_exceeded"));
  }

  const single = orderedBaseToSpecific[0];
  if (total > maxTotalTokens && single) {
    const fitted = fitLayerContentToBudget(single.contentMarkdown, maxTotalTokens);
    orderedBaseToSpecific[0] = {
      ...single,
      contentMarkdown: fitted.contentMarkdown,
      tokens: fitted.tokens,
      truncated: single.truncated || fitted.truncated,
    };
  }

  return orderedBaseToSpecific;
}

function renderGuidanceMarkdown(layers: readonly ResolvedGuidanceLayer[]): string {
  if (layers.length === 0) return "";
  return layers
    .map((layer) => {
      const scopeTag = layer.scopeName ? `${layer.scopeName} (${layer.scopeId})` : layer.scopeId;
      return [
        `### [${layer.layerKind.toUpperCase()} · P${layer.precedence}] ${layer.title} — ${scopeTag}`,
        layer.contentMarkdown,
      ]
        .filter((part) => part.length > 0)
        .join("\n");
    })
    .join("\n\n");
}

function resolveSpaceDepth(
  candidate: GuidanceLayerCandidate,
  nextImplicitDepth: () => number,
): number {
  if (candidate.layerKind !== WORKFLOW_SCOPE_TYPES.byKey.Space) return 0;
  if (
    typeof candidate.depth === "number" &&
    Number.isFinite(candidate.depth) &&
    candidate.depth >= 0
  ) {
    return Math.floor(candidate.depth);
  }
  return nextImplicitDepth();
}

function collectAttestedBuckets(
  candidates: readonly GuidanceLayerCandidate[],
  maxTokensPerLayer: number,
): {
  readonly rejections: GuidanceRejection[];
  readonly dropped: DroppedGuidanceLayer[];
  readonly workspaces: NormalizedAttestedLayer[];
  readonly spaces: NormalizedAttestedLayer[];
  readonly projects: NormalizedAttestedLayer[];
} {
  const rejections: GuidanceRejection[] = [];
  const dropped: DroppedGuidanceLayer[] = [];
  const seenKeys = new Set<string>();
  const workspaces: NormalizedAttestedLayer[] = [];
  const spaces: NormalizedAttestedLayer[] = [];
  const projects: NormalizedAttestedLayer[] = [];
  let implicitSpaceDepth = 0;

  for (const [idx, candidate] of candidates.entries()) {
    const rejection = validateGuidanceAttestation(candidate);
    if (rejection) {
      rejections.push(rejection);
      continue;
    }

    const fitted = fitLayerContentToBudget(candidate.contentMarkdown, maxTokensPerLayer);
    const key = `${candidate.layerKind}:${candidate.scopeId}`;
    const normalized: NormalizedAttestedLayer = {
      layerKind: candidate.layerKind,
      scopeId: candidate.scopeId,
      scopeName: candidate.scopeName,
      docId: candidate.docId,
      title: candidate.title,
      contentMarkdown: fitted.contentMarkdown,
      contentHash: candidate.contentHash,
      tokens: fitted.tokens,
      truncated: fitted.truncated,
      depth: resolveSpaceDepth(candidate, () => implicitSpaceDepth++),
      orderIndex: idx,
    };

    if (seenKeys.has(key)) {
      dropped.push(toDropped(normalized, "duplicate_layer"));
      continue;
    }
    seenKeys.add(key);

    if (candidate.layerKind === WORKFLOW_SCOPE_TYPES.byKey.Workspace) workspaces.push(normalized);
    else if (candidate.layerKind === WORKFLOW_SCOPE_TYPES.byKey.Space) spaces.push(normalized);
    else projects.push(normalized);
  }

  return { rejections, dropped, workspaces, spaces, projects };
}

/**
 * Resolves hierarchical procedural memory (`workspace` -> up to 3 `space` ancestors -> `project`)
 * under strict fail-closed owner attestation, depth limits, per-layer/total token budgets, and
 * deterministic child-overrides-parent precedence.
 */
export function resolveHierarchicalGuidance(
  candidates: readonly GuidanceLayerCandidate[],
  options?: ResolveGuidanceOptions,
): ResolvedHierarchicalGuidance {
  const maxSpaceDepth = Math.max(0, Math.floor(options?.maxSpaceDepth ?? GUIDANCE_MAX_SPACE_DEPTH));
  const maxTokensPerLayer = Math.max(
    0,
    Math.floor(options?.maxTokensPerLayer ?? GUIDANCE_MAX_TOKENS_PER_LAYER),
  );
  const maxTotalTokens = Math.max(
    0,
    Math.floor(options?.maxTotalTokens ?? GUIDANCE_DEFAULT_MAX_TOTAL_TOKENS),
  );

  const { rejections, dropped, workspaces, spaces, projects } = collectAttestedBuckets(
    candidates,
    maxTokensPerLayer,
  );

  const ordered: NormalizedAttestedLayer[] = [];
  const selectedWorkspace = selectSingleLayerBucket(workspaces, dropped);
  if (selectedWorkspace) ordered.push(selectedWorkspace);
  ordered.push(...selectSpaceLayers(spaces, maxSpaceDepth, dropped));
  const selectedProject = selectSingleLayerBucket(projects, dropped);
  if (selectedProject) ordered.push(selectedProject);

  const budgeted = enforceTotalBudget(ordered, maxTotalTokens, dropped);
  const layers: ResolvedGuidanceLayer[] = budgeted.map((item, idx) => ({
    layerKind: item.layerKind,
    scopeId: item.scopeId,
    ...(item.scopeName !== undefined ? { scopeName: item.scopeName } : {}),
    docId: item.docId,
    title: item.title,
    contentMarkdown: item.contentMarkdown,
    contentHash: item.contentHash,
    tokens: item.tokens,
    truncated: item.truncated,
    precedence: idx + 1,
    depth: item.depth,
  }));

  return {
    layers,
    rejections,
    dropped,
    totalTokens: layers.reduce((sum, layer) => sum + layer.tokens, 0),
    maxTokensPerLayer,
    maxTotalTokens,
    renderedMarkdown: renderGuidanceMarkdown(layers),
  };
}
