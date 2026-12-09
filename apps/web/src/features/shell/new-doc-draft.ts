import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  buildOutlineBatchOpsFromMarkdown,
  sha256Hex,
  stripLeadingDuplicateTitle,
  type CreateDocumentInput,
  type DocumentRecord,
  type OutlineBatchOperation,
  type Space,
  type SpaceId,
  type TemplateId,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import {
  enqueueOfflineMutationWithCache,
  flushOfflineMutationQueue,
  type OfflineCacheBackend,
  type OfflineQueuedMutation,
} from "@inkade/sdk/offline";
import {
  readStorageJson,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
} from "../../lib/storage.ts";
import {
  clearNewDocDraftCreateStarted,
  createDocumentIdempotencyKey,
  draftStorageKey,
} from "./new-doc-draft-session.ts";

export interface NewDocDraftSeed {
  readonly draftKey: string;
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: "article" | "outline" | undefined;
  readonly templateId?: TemplateId | undefined;
  readonly starterAction?: "clip" | "import" | undefined;
}

export interface StoredNewDocDraft {
  readonly draftKey: string;
  readonly kind: "article" | "outline";
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly tags: readonly string[];
  readonly properties: Record<string, unknown> | null;
  readonly updatedAt: string;
}

const OFFLINE_CREATE_QUEUE_PREFIX = "inkade:offline-create-queue:v1:";
const AUTH_TOKEN_STORAGE_KEY = "inkade:auth-token";

type ScopedOfflineQueuedMutation = OfflineQueuedMutation & {
  readonly ownerTokenHash?: string | undefined;
};

function computeTokenHash(token: string | null | undefined): string | undefined {
  const trimmed = token?.trim();
  return trimmed ? sha256Hex(trimmed).slice(0, 16) : undefined;
}

function readCurrentStoredTokenHash(): string | undefined {
  if (typeof window === "undefined") return undefined;
  return computeTokenHash(readStorageString(window.localStorage, AUTH_TOKEN_STORAGE_KEY));
}

export function resolveNewDocWorkspaceScope(baseUrl: string | undefined): string {
  const clean = baseUrl?.trim();
  return clean && clean.length > 0 ? clean : "default";
}

function offlineQueueStorageKey(workspaceScope: string): string {
  return `${OFFLINE_CREATE_QUEUE_PREFIX}${workspaceScope}`;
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
  const parsed = readStorageJson<Partial<StoredNewDocDraft>>(
    window.localStorage,
    draftStorageKey(workspaceScope, draftKey),
  );
  if (!parsed || typeof parsed !== "object" || typeof parsed.spaceId !== "string") {
    return null;
  }
  return {
    draftKey,
    kind: parsed.kind === "outline" ? "outline" : "article",
    spaceId: asSpaceId(parsed.spaceId),
    title: typeof parsed.title === "string" ? parsed.title : "",
    contentMarkdown: typeof parsed.contentMarkdown === "string" ? parsed.contentMarkdown : "",
    tags: Array.isArray(parsed.tags)
      ? parsed.tags.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [],
    properties:
      parsed.properties && typeof parsed.properties === "object" && !Array.isArray(parsed.properties)
        ? parsed.properties
        : null,
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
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
  writeStorageJson(window.localStorage, key, draft);
}

export function clearStoredNewDocDraft(workspaceScope: string, draftKey: string): void {
  if (typeof window === "undefined") return;
  removeStorageKey(window.localStorage, draftStorageKey(workspaceScope, draftKey));
  clearNewDocDraftCreateStarted(workspaceScope, draftKey);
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
  readonly kind: "article" | "outline";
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
    title: params.title,
    slug: "",
    contentMarkdown: params.contentMarkdown,
    contentText: params.contentMarkdown,
    excerpt: "",
    sourceMeta: null,
    dailyDate: null,
    tags: [...params.tags],
    properties: params.properties,
    pinned: false,
    version: 0,
    lastEditedByType: "human",
    visibility: "user",
    trustTier: "owner_authored",
    unreadAgentUpdate: false,
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function createWebCreateQueueBackend(
  workspaceScope: string,
  allowedOwnerTokenHash?: string,
): OfflineCacheBackend {
  const storageKey = offlineQueueStorageKey(workspaceScope);
  const readAll = (): ScopedOfflineQueuedMutation[] => {
    if (typeof window === "undefined") return [];
    const parsed = readStorageJson<unknown>(window.localStorage, storageKey);
    return Array.isArray(parsed) ? (parsed as ScopedOfflineQueuedMutation[]) : [];
  };
  const matchesOwner = (item: ScopedOfflineQueuedMutation): boolean => {
    if (!item.ownerTokenHash) return true;
    return allowedOwnerTokenHash !== undefined && item.ownerTokenHash === allowedOwnerTokenHash;
  };
  const writeList = (items: readonly ScopedOfflineQueuedMutation[]): void => {
    if (typeof window === "undefined") return;
    if (items.length === 0) {
      removeStorageKey(window.localStorage, storageKey);
    } else {
      writeStorageJson(window.localStorage, storageKey, items);
    }
  };

  return {
    getDocument: () => Promise.resolve(null),
    listDocuments: () => Promise.resolve([]),
    putDocument: () => Promise.resolve(),
    deleteDocument: () => Promise.resolve(),
    listMutations: () => Promise.resolve(readAll().filter(matchesOwner)),
    putMutation: (mutation) => {
      const ownerTokenHash = allowedOwnerTokenHash ?? readCurrentStoredTokenHash();
      const tagged: ScopedOfflineQueuedMutation =
        ownerTokenHash !== undefined
          ? { ...mutation, ownerTokenHash }
          : { ...mutation };
      const current = readAll().filter((m) => m.id !== mutation.id);
      current.push(tagged);
      writeList(current);
      return Promise.resolve();
    },
    deleteMutation: (id) => {
      writeList(readAll().filter((m) => m.id !== id));
      return Promise.resolve();
    },
    clearMutations: () => {
      writeList([]);
      return Promise.resolve();
    },
  };
}

export async function enqueueOfflineCreateDocumentDraft(
  workspaceScope: string,
  draftKey: string,
  input: CreateDocumentInput,
  workspaceId?: WorkspaceId,
): Promise<void> {
  const backend = createWebCreateQueueBackend(workspaceScope, readCurrentStoredTokenHash());
  await enqueueOfflineMutationWithCache(
    backend,
    {
      kind: "create_document",
      workspaceId: workspaceId ?? asWorkspaceId("ws_default"),
      input,
      idempotencyKey: createDocumentIdempotencyKey(draftKey),
    },
    `offline_create_${draftKey}`,
  );
}

let flushingQueuePromise: Promise<number> | null = null;

export async function flushPendingNewDocOfflineQueue(
  workspaceScope: string,
  client: InkadeClient,
): Promise<number> {
  if (flushingQueuePromise) return flushingQueuePromise;
  const clientTokenHash =
    typeof client.getConnectionConfig === "function"
      ? computeTokenHash(client.getConnectionConfig().token)
      : readCurrentStoredTokenHash();
  const backend = createWebCreateQueueBackend(workspaceScope, clientTokenHash);
  flushingQueuePromise = (async () => {
    const items = await backend.listMutations();
    if (items.length === 0) return 0;
    const res = await flushOfflineMutationQueue(backend, client, {
      respectBackoff: false,
      maxRetryAttempts: 6,
    });
    // If any queued offline doc was created as outline with markdown captured, apply outline nodes if possible.
    if (res.applied.length > 0) {
      for (const item of items) {
        if (item.kind === "create_document" && item.id.startsWith("offline_create_")) {
          const dk = item.id.slice("offline_create_".length);
          clearStoredNewDocDraft(workspaceScope, dk);
          if (item.input.kind === "outline" && item.input.contentMarkdown?.trim()) {
            try {
              const recent = await client.documents.list({
                spaceId: item.input.spaceId,
                kind: "outline",
                limit: 10,
              });
              const matched = recent.find(
                (d) => d.title === (item.input.title ?? ""),
              );
              if (matched) {
                const ops = buildOutlineBatchOpsFromMarkdown(item.input.contentMarkdown, {
                  tempIdPrefix: "temp_offline_",
                });
                if (ops.length > 0) {
                  await client.outlineNodes.batch({
                    documentId: matched.id,
                    operations: [...ops],
                  });
                }
              }
            } catch {
              // Outline follow-up best effort
            }
          }
        }
      }
    }
    return res.applied.length;
  })().finally(() => {
    flushingQueuePromise = null;
  });
  return flushingQueuePromise;
}

export function buildCreateDocumentInputFromDraft(params: {
  readonly spaceId: SpaceId;
  readonly kind: "article" | "outline";
  readonly title: string;
  readonly contentMarkdown: string;
  readonly tags: readonly string[];
  readonly properties: Record<string, unknown> | null;
}): CreateDocumentInput {
  const cleanTitle = params.title.trim();
  const cleanBody = stripLeadingDuplicateTitle(params.contentMarkdown, cleanTitle);
  const fullMarkdown =
    params.kind === "article"
      ? cleanTitle
        ? cleanBody.trim()
          ? `# ${cleanTitle}\n\n${cleanBody}`
          : `# ${cleanTitle}\n\n`
        : cleanBody
      : "";
  return {
    spaceId: params.spaceId,
    kind: params.kind,
    title: cleanTitle,
    contentMarkdown: fullMarkdown,
    tags: [...params.tags],
    ...(params.properties && Object.keys(params.properties).length > 0
      ? { properties: params.properties }
      : {}),
  };
}
