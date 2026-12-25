import { countBpeTokens } from "./token-counting.ts";
import { settleBudgetedDocument } from "./token-budget-ledger.ts";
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

function formatGuidanceLayerHeader(layer: NormalizedAttestedLayer, precedence: number): string {
  const scopeTag = layer.scopeName ? `${layer.scopeName} (${layer.scopeId})` : layer.scopeId;
  return `### [${layer.layerKind.toUpperCase()} · P${precedence}] ${layer.title} — ${scopeTag}`;
}

function settleGuidanceLayers(
  ordered: readonly NormalizedAttestedLayer[],
  maxTokensPerLayer: number,
  maxTotalTokens: number,
  dropped: DroppedGuidanceLayer[],
): {
  readonly layers: ResolvedGuidanceLayer[];
  readonly totalTokens: number;
  readonly renderedMarkdown: string;
} {
  if (ordered.length === 0) return { layers: [], totalTokens: 0, renderedMarkdown: "" };
  let current = ordered.map((layer, originalIndex) => ({ layer, originalIndex }));
  const recordedDrops = new Set<number>();
  let final: { layers: ResolvedGuidanceLayer[]; totalTokens: number; renderedMarkdown: string } = {
    layers: [],
    totalTokens: 0,
    renderedMarkdown: "",
  };
  for (let pass = 0; pass < ordered.length + 2 && current.length > 0; pass += 1) {
    const items = current.map(({ layer }, index) => {
      const header = formatGuidanceLayerHeader(layer, index + 1);
      return {
        prefix: layer.contentMarkdown.length > 0 ? `${header}\n` : header,
        content: layer.contentMarkdown,
      };
    });
    const settled = settleBudgetedDocument({
      tokenBudget: maxTotalTokens,
      maxItemTokens: maxTokensPerLayer,
      separator: "\n\n",
      selection: "drop_from_start",
      items,
    });
    for (let idx = 0; idx < current.length; idx += 1) {
      if (settled.items[idx]?.status !== "omitted") continue;
      const entry = current[idx]!;
      if (recordedDrops.has(entry.originalIndex)) continue;
      recordedDrops.add(entry.originalIndex);
      dropped.push(toDropped(entry.layer, "total_budget_exceeded"));
    }
    const layers: ResolvedGuidanceLayer[] = [];
    for (let idx = 0; idx < current.length; idx += 1) {
      const item = settled.items[idx];
      if (!item || item.status === "omitted") continue;
      const { layer } = current[idx]!;
      layers.push({
        layerKind: layer.layerKind,
        scopeId: layer.scopeId,
        ...(layer.scopeName !== undefined ? { scopeName: layer.scopeName } : {}),
        docId: layer.docId,
        title: layer.title,
        contentMarkdown: item.content,
        contentHash: layer.contentHash,
        tokens: item.tokens,
        truncated: item.status === "truncated",
        precedence: layers.length + 1,
        depth: layer.depth,
      });
    }
    final = { layers, totalTokens: settled.totalTokens, renderedMarkdown: settled.renderedText };
    const survivors = current.filter((_, idx) => settled.items[idx]?.status !== "omitted");
    if (survivors.length === current.length) break;
    current = survivors;
  }
  return final;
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

    const key = `${candidate.layerKind}:${candidate.scopeId}`;
    const trimmed = candidate.contentMarkdown.trim();
    const normalized: NormalizedAttestedLayer = {
      layerKind: candidate.layerKind,
      scopeId: candidate.scopeId,
      scopeName: candidate.scopeName,
      docId: candidate.docId,
      title: candidate.title,
      contentMarkdown: trimmed,
      contentHash: candidate.contentHash,
      tokens: countBpeTokens(trimmed),
      truncated: false,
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

  const { rejections, dropped, workspaces, spaces, projects } = collectAttestedBuckets(candidates);

  const ordered: NormalizedAttestedLayer[] = [];
  const selectedWorkspace = selectSingleLayerBucket(workspaces, dropped);
  if (selectedWorkspace) ordered.push(selectedWorkspace);
  ordered.push(...selectSpaceLayers(spaces, maxSpaceDepth, dropped));
  const selectedProject = selectSingleLayerBucket(projects, dropped);
  if (selectedProject) ordered.push(selectedProject);

  const settled = settleGuidanceLayers(ordered, maxTokensPerLayer, maxTotalTokens, dropped);
  return {
    layers: settled.layers,
    rejections,
    dropped,
    totalTokens: settled.totalTokens,
    maxTokensPerLayer,
    maxTotalTokens,
    renderedMarkdown: settled.renderedMarkdown,
  };
}
