import {
  AUDIT_PRINCIPAL_KINDS,
  evaluateScopeAccess,
  type GetViewerContextResult,
  type ParsedUpdateViewerContextInput,
  type ViewerContextSnapshot,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { BoundedLruCache } from "../lib/bounded-cache.ts";
import type { Principal } from "../types.ts";
import {
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  resolvePrincipalActorKey,
} from "./scope-guard.ts";

export const DEFAULT_VIEWER_CONTEXT_TTL_MS = 30_000;
const DEFAULT_MAX_VIEWER_CONTEXT_ENTRIES = 1_000;

interface StoredViewerContextEntry {
  readonly workspaceId: WorkspaceId;
  readonly actorKind: Principal["kind"];
  readonly snapshot: ViewerContextSnapshot;
  readonly expiresAtMs: number;
  readonly updatedAtMs: number;
}

export interface ViewerContextStoreDeps {
  readonly kernel: InkadeDbKernel;
  readonly ttlMs?: number | undefined;
  readonly maxEntries?: number | undefined;
  readonly now?: (() => number) | undefined;
}

/**
 * Bounded, ephemeral in-memory store for the active human reading focus.
 * Strictly enforces TokenScope visibility without persisting transient view state.
 */
export class ViewerContextStore {
  private readonly cache: BoundedLruCache<string, StoredViewerContextEntry>;
  private readonly now: () => number;

  constructor(private readonly deps: ViewerContextStoreDeps) {
    const ttlMs = Math.max(100, deps.ttlMs ?? DEFAULT_VIEWER_CONTEXT_TTL_MS);
    const maxEntries = Math.max(1, deps.maxEntries ?? DEFAULT_MAX_VIEWER_CONTEXT_ENTRIES);
    this.now = deps.now ?? (() => Date.now());
    this.cache = new BoundedLruCache<string, StoredViewerContextEntry>({
      ttlMs,
      maxEntries,
      pruneThrottleMs: 0,
      now: this.now,
    });
  }

  private buildEntryKey(principal: Principal): string {
    return `${principal.workspaceId}::${resolvePrincipalActorKey(principal)}`;
  }

  private findLatestUserEntryForWorkspace(
    workspaceId: WorkspaceId,
  ): { readonly key: string; readonly entry: StoredViewerContextEntry } | null {
    const userKeyPrefix = `${workspaceId}::user:`;
    let latest: { readonly key: string; readonly entry: StoredViewerContextEntry } | null = null;
    for (const [key, entry] of this.cache.entries()) {
      if (
        key.startsWith(userKeyPrefix) &&
        entry.actorKind === AUDIT_PRINCIPAL_KINDS.byKey.User &&
        (!latest || entry.updatedAtMs >= latest.entry.updatedAtMs)
      ) {
        latest = { key, entry };
      }
    }
    return latest;
  }

  async updateContext(
    principal: Principal,
    input: ParsedUpdateViewerContextInput,
  ): Promise<{ readonly cleared: boolean; readonly context: ViewerContextSnapshot | null }> {
    const nowMs = this.now();
    const entryKey = this.buildEntryKey(principal);

    if (input.documentId === null) {
      this.cache.delete(entryKey);
      return { cleared: true, context: null };
    }

    const { doc } = await loadAuthorizedActiveDocument(
      this.deps.kernel,
      principal,
      input.documentId,
      "read",
    );

    const snapshot: ViewerContextSnapshot = {
      workspaceId: principal.workspaceId,
      userId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : null,
      documentId: doc.id,
      documentTitle: doc.title,
      viewMode: input.viewMode,
      headingSlug: input.headingSlug ?? null,
      activeNodeId: input.activeNodeId ?? null,
      selectedQuote: input.selectedQuote ?? null,
      selectedCommentId: input.selectedCommentId ?? null,
      updatedAt: new Date(nowMs).toISOString(),
    };

    this.cache.set(entryKey, {
      workspaceId: principal.workspaceId,
      actorKind: principal.kind,
      snapshot,
      expiresAtMs: nowMs,
      updatedAtMs: nowMs,
    });

    return { cleared: false, context: snapshot };
  }

  async getContext(principal: Principal): Promise<GetViewerContextResult> {
    this.cache.prune(true);
    const entryKey = this.buildEntryKey(principal);
    let resolvedKey = entryKey;
    let entry = this.cache.get(entryKey, { touchLru: false });

    if (!entry && principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token) {
      const userEntry = this.findLatestUserEntryForWorkspace(principal.workspaceId);
      if (userEntry) {
        resolvedKey = userEntry.key;
        entry = userEntry.entry;
      }
    }

    if (!entry) {
      return { visible: false, reason: "unavailable" };
    }

    const [doc, allSpaces] = await Promise.all([
      this.deps.kernel.proseTree.getDocumentById(
        principal.workspaceId,
        entry.snapshot.documentId,
      ),
      getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId),
    ]);
    if (!doc || doc.trashedAt !== null) {
      this.cache.delete(resolvedKey);
      return { visible: false, reason: "unavailable" };
    }

    const decision = evaluateScopeAccess(
      principal.scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
      allSpaces,
    );
    if (!decision.allowed) {
      // Never leak documentId, documentTitle, headingSlug, or selectedQuote across scope boundaries.
      return { visible: false, reason: "out_of_scope" };
    }

    return {
      visible: true,
      context: {
        ...entry.snapshot,
        documentTitle: doc.title,
      },
    };
  }
}
