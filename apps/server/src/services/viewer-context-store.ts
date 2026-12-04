import {
  evaluateScopeAccess,
  type GetViewerContextResult,
  type ParsedUpdateViewerContextInput,
  type ViewerContextSnapshot,
  type WorkspaceId,
} from "@inkade/core";
import type { DocumentRepo, SpaceRepo } from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  resolvePrincipalActorKey,
} from "./scope-guard.ts";

export const DEFAULT_VIEWER_CONTEXT_TTL_MS = 30_000;
export const DEFAULT_MAX_VIEWER_CONTEXT_ENTRIES = 1_000;

interface StoredViewerContextEntry {
  readonly workspaceId: WorkspaceId;
  readonly actorKind: Principal["kind"];
  readonly snapshot: ViewerContextSnapshot;
  readonly expiresAtMs: number;
  readonly updatedAtMs: number;
}

export interface ViewerContextStoreDeps {
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
  readonly ttlMs?: number | undefined;
  readonly maxEntries?: number | undefined;
  readonly now?: (() => number) | undefined;
}

/**
 * Bounded, ephemeral in-memory store for the active human reading focus.
 * Strictly enforces TokenScope visibility without persisting transient view state.
 */
export class ViewerContextStore {
  private readonly entries = new Map<string, StoredViewerContextEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(private readonly deps: ViewerContextStoreDeps) {
    this.ttlMs = Math.max(100, deps.ttlMs ?? DEFAULT_VIEWER_CONTEXT_TTL_MS);
    this.maxEntries = Math.max(1, deps.maxEntries ?? DEFAULT_MAX_VIEWER_CONTEXT_ENTRIES);
    this.now = deps.now ?? (() => Date.now());
  }

  private buildEntryKey(principal: Principal): string {
    return `${principal.workspaceId}::${resolvePrincipalActorKey(principal)}`;
  }

  private findLatestUserEntryForWorkspace(
    workspaceId: WorkspaceId,
    nowMs: number,
  ): { readonly key: string; readonly entry: StoredViewerContextEntry } | null {
    const userKeyPrefix = `${workspaceId}::user:`;
    let latest: { readonly key: string; readonly entry: StoredViewerContextEntry } | null = null;
    for (const [key, entry] of this.entries) {
      if (
        key.startsWith(userKeyPrefix) &&
        entry.actorKind === "user" &&
        entry.expiresAtMs > nowMs &&
        (!latest || entry.updatedAtMs >= latest.entry.updatedAtMs)
      ) {
        latest = { key, entry };
      }
    }
    return latest;
  }

  private pruneExpired(nowMs: number): void {
    for (const [entryKey, entry] of this.entries) {
      if (entry.expiresAtMs <= nowMs) {
        this.entries.delete(entryKey);
      }
    }
  }

  private enforceCapacity(): void {
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  async updateContext(
    principal: Principal,
    input: ParsedUpdateViewerContextInput,
  ): Promise<{ readonly cleared: boolean; readonly context: ViewerContextSnapshot | null }> {
    const nowMs = this.now();
    this.pruneExpired(nowMs);
    const entryKey = this.buildEntryKey(principal);

    if (input.documentId === null) {
      this.entries.delete(entryKey);
      return { cleared: true, context: null };
    }

    const { doc } = await loadAuthorizedActiveDocument(
      { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo },
      principal,
      input.documentId,
      "read",
    );

    this.entries.delete(entryKey);
    this.enforceCapacity();

    const snapshot: ViewerContextSnapshot = {
      workspaceId: principal.workspaceId,
      userId: principal.kind === "user" ? principal.userId : null,
      documentId: doc.id,
      documentTitle: doc.title,
      viewMode: input.viewMode,
      headingSlug: input.headingSlug ?? null,
      activeNodeId: input.activeNodeId ?? null,
      selectedQuote: input.selectedQuote ?? null,
      selectedHighlightId: input.selectedHighlightId ?? null,
      updatedAt: new Date(nowMs).toISOString(),
    };

    this.entries.set(entryKey, {
      workspaceId: principal.workspaceId,
      actorKind: principal.kind,
      snapshot,
      expiresAtMs: nowMs + this.ttlMs,
      updatedAtMs: nowMs,
    });

    return { cleared: false, context: snapshot };
  }

  async getContext(principal: Principal): Promise<GetViewerContextResult> {
    const nowMs = this.now();
    this.pruneExpired(nowMs);

    const entryKey = this.buildEntryKey(principal);
    let resolvedKey = entryKey;
    let entry = this.entries.get(entryKey);

    if (!entry && principal.kind === "token") {
      const userEntry = this.findLatestUserEntryForWorkspace(principal.workspaceId, nowMs);
      if (userEntry) {
        resolvedKey = userEntry.key;
        entry = userEntry.entry;
      }
    }

    if (!entry || entry.expiresAtMs <= nowMs) {
      if (entry) {
        this.entries.delete(resolvedKey);
      }
      return { visible: false, reason: "unavailable" };
    }

    const [doc, allSpaces] = await Promise.all([
      this.deps.documentRepo.getDocumentById(principal.workspaceId, entry.snapshot.documentId),
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
    ]);
    if (!doc || doc.trashedAt !== null) {
      this.entries.delete(resolvedKey);
      return { visible: false, reason: "unavailable" };
    }

    const decision = evaluateScopeAccess(
      principal.scope,
      "read",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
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
