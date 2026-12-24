import type { EditableDocumentKind } from "@inkade/core";
import {
  asDocumentId,
  asSpaceId,
  DOCUMENT_KINDS,
  isPlainRecord,
  stripLeadingDuplicateTitle,
  type DocumentRecord,
  type OutlineBatchOperation,
  type Space,
  type SpaceId,
  type TemplateId,
  ACTOR_TYPES,
  CONTENT_TRUST_TIERS,
  DOCUMENT_VISIBILITIES,
} from "@inkade/core";
import {
  doesDraftOwnerMatch,
  resolveCurrentDraftOwnerKey,
} from "../../lib/draft-owner-key.ts";
import {
  readStorageJson,
  removeStorageKey,
  writeStorageJson,
} from "../../lib/storage.ts";
import {
  clearActiveNewDocDraftKey,
  clearNewDocDraftCreateStarted,
  draftStorageKey,
} from "./new-doc-draft-session.ts";

export interface NewDocDraftSeed {
  readonly draftKey: string;
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: EditableDocumentKind | undefined;
  readonly templateId?: TemplateId | undefined;
  readonly starterAction?: "clip" | "import" | undefined;
}

export interface StoredNewDocDraft {
  readonly draftKey: string;
  readonly kind: EditableDocumentKind;
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly tags: readonly string[];
  readonly properties: Record<string, unknown> | null;
  readonly updatedAt: string;
  readonly ownerKey?: string | undefined;
}

export function resolveNewDocWorkspaceScope(baseUrl: string | undefined): string {
  const clean = baseUrl?.trim();
  return clean && clean.length > 0 ? clean : "default";
}

export function resolveDefaultWritableSpaceId(
  spaces: readonly Space[],
  principalSpaceIds?: readonly string[] | null,
  preferredSpaceId?: SpaceId,
): SpaceId {
  const activeSpaces = spaces.filter((s) => s.archivedAt === null);
  const scopeSet =
    principalSpaceIds && principalSpaceIds.length > 0 ? new Set(principalSpaceIds) : null;
  const writableSpaces = scopeSet
    ? activeSpaces.filter((s) => scopeSet.has(s.id))
    : activeSpaces;
  const pool = writableSpaces.length > 0 ? writableSpaces : activeSpaces;

  if (preferredSpaceId && pool.some((s) => s.id === preferredSpaceId)) {
    return preferredSpaceId;
  }
  return (
    pool.find((s) => s.slug === "research")?.id ??
    pool.find((s) => s.slug === "projects")?.id ??
    pool[0]?.id ??
    preferredSpaceId ??
    asSpaceId("spc_research")
  );
}

export function hasNonEmptyNewDocDraftContent(params: {
  readonly title: string;
  readonly contentMarkdown: string;
  readonly tags: readonly string[];
  readonly properties: Record<string, unknown> | null;
}): boolean {
  const body = stripLeadingDuplicateTitle(params.contentMarkdown, params.title).trim();
  const hasProps = Boolean(params.properties && Object.keys(params.properties).length > 0);
  return params.title.trim().length > 0 || body.length > 0 || params.tags.length > 0 || hasProps;
}

export function readStoredNewDocDraft(
  workspaceScope: string,
  draftKey: string,
): StoredNewDocDraft | null {
  if (typeof window === "undefined") return null;
  const parsed = readStorageJson(
    window.localStorage,
    draftStorageKey(workspaceScope, draftKey),
  );
  if (!isPlainRecord(parsed) || typeof parsed.spaceId !== "string") {
    return null;
  }
  const currentOwnerKey = resolveCurrentDraftOwnerKey(workspaceScope);
  if (!doesDraftOwnerMatch(parsed.ownerKey, currentOwnerKey)) {
    return null;
  }
  return {
    draftKey,
    kind: parsed.kind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article",
    spaceId: asSpaceId(parsed.spaceId),
    title: typeof parsed.title === "string" ? parsed.title : "",
    contentMarkdown: typeof parsed.contentMarkdown === "string" ? parsed.contentMarkdown : "",
    tags: Array.isArray(parsed.tags)
      ? parsed.tags.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [],
    properties: isPlainRecord(parsed.properties) ? parsed.properties : null,
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    ...(typeof parsed.ownerKey === "string" && parsed.ownerKey.trim().length > 0
      ? { ownerKey: parsed.ownerKey.trim() }
      : {}),
  };
}

export function writeStoredNewDocDraft(
  workspaceScope: string,
  draft: StoredNewDocDraft,
): void {
  if (typeof window === "undefined") return;
  const key = draftStorageKey(workspaceScope, draft.draftKey);
  if (!hasNonEmptyNewDocDraftContent(draft)) {
    removeStorageKey(window.localStorage, key);
    return;
  }
  const resolvedOwnerKey = draft.ownerKey?.trim() || resolveCurrentDraftOwnerKey(workspaceScope);
  writeStorageJson(window.localStorage, key, {
    ...draft,
    ...(resolvedOwnerKey ? { ownerKey: resolvedOwnerKey } : {}),
  });
}

export function clearStoredNewDocDraft(workspaceScope: string, draftKey: string): void {
  if (typeof window === "undefined") return;
  removeStorageKey(window.localStorage, draftStorageKey(workspaceScope, draftKey));
  clearNewDocDraftCreateStarted(workspaceScope, draftKey);
  clearActiveNewDocDraftKey(workspaceScope, draftKey);
}

export function extractOutlineDraftMarkdownFromOps(
  operations: readonly OutlineBatchOperation[],
): string {
  const createdByTemp = new Map<string, string>();
  const lines: string[] = [];
  for (const op of operations) {
    if (op.op === "create") {
      const text = op.contentMarkdown.trim();
      if (!text) continue;
      const depth = op.parentNodeId ? 1 : 0;
      const indent = "  ".repeat(depth);
      const prefix = op.checked === true ? "- [x] " : op.checked === false ? "- [ ] " : "- ";
      lines.push(`${indent}${prefix}${text}`);
      if (op.tempId) {
        createdByTemp.set(op.tempId, text);
      }
    } else if (op.op === "update" && typeof op.contentMarkdown === "string") {
      const text = op.contentMarkdown.trim();
      if (text) lines.push(`- ${text}`);
    }
  }
  return lines.join("\n");
}

export function createLocalDraftDocumentRecord(params: {
  readonly draftKey: string;
  readonly spaceId: SpaceId;
  readonly kind: EditableDocumentKind;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly tags: readonly string[];
  readonly properties: Record<string, unknown> | null;
}): DocumentRecord {
  const now = new Date().toISOString();
  return {
    id: asDocumentId(`doc_draft_${params.draftKey}`),
    workspaceId: "ws_draft" as DocumentRecord["workspaceId"],
    spaceId: params.spaceId,
    kind: params.kind,
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: params.title,
    icon: null,
    docStatus: null,
    slug: "",
    contentMarkdown: params.contentMarkdown,
    contentText: params.contentMarkdown,
    excerpt: "",
    sourceUrl: null,
    sourceMeta: null,
    dailyDate: null,
    tags: [...params.tags],
    properties: params.properties,
    pinned: false,
    version: 0,
    lastEditedByType: ACTOR_TYPES.byKey.Human,
    visibility: DOCUMENT_VISIBILITIES.byKey.User,
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    unreadAgentUpdate: false,
    trashedAt: null,
    trashGeneration: null,
    createdAt: now,
    updatedAt: now,
  };
}

export { buildCreateDocumentInputFromDraft } from "./new-doc-input.ts";
