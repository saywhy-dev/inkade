import type {
  AdeThreadBinding,
  AdeThreadStatus,
  DocumentId,
  DocumentKind,
  DocumentSummary,
  SpaceId,
  SpaceSummaryResponse,
  WorkspaceHighlightItem,
} from "@inkade/core";
import type { SpaceCollabDocumentGroup } from "./types.ts";

/** Single source of truth for Space Collaboration count across SpaceHubHeader and SpaceOverviewDrawer. */
export function resolveSpaceCollaborationTotal(
  summary: Pick<SpaceSummaryResponse, "activeThreadCount" | "openHighlightCount"> | undefined,
): number | undefined {
  if (!summary) return undefined;
  return summary.activeThreadCount + summary.openHighlightCount;
}

const ACTIVE_THREAD_STATUSES = new Set<AdeThreadStatus>(["queued", "running", "waiting_input"]);

interface MutableCollabGroup {
  documentId: DocumentId;
  documentTitle: string;
  documentKind: DocumentKind;
  threads: AdeThreadBinding[];
  highlights: WorkspaceHighlightItem[];
  latestActivityAt: string;
}

/** Group active ADE threads and open highlights inside one Space by document, sorted by recency. */
export function buildCollaborationGroups(params: {
  readonly spaceId: SpaceId;
  readonly spaceDocs: readonly DocumentSummary[];
  readonly pinnedDocuments: readonly DocumentSummary[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly highlights: readonly WorkspaceHighlightItem[];
  readonly untitledFallback: string;
}): readonly SpaceCollabDocumentGroup[] {
  const { spaceId, spaceDocs, pinnedDocuments, bindings, highlights, untitledFallback } = params;

  const docMeta = new Map<DocumentId, { readonly title: string; readonly kind: DocumentKind }>();
  for (const doc of spaceDocs) {
    docMeta.set(doc.id, { title: doc.title || untitledFallback, kind: doc.kind });
  }
  for (const doc of pinnedDocuments) {
    if (!docMeta.has(doc.id)) {
      docMeta.set(doc.id, { title: doc.title || untitledFallback, kind: doc.kind });
    }
  }
  for (const hl of highlights) {
    if (hl.spaceId !== spaceId) continue;
    if (!docMeta.has(hl.documentId)) {
      docMeta.set(hl.documentId, {
        title: hl.documentTitle || untitledFallback,
        kind: hl.documentKind,
      });
    }
  }

  const grouped = new Map<DocumentId, MutableCollabGroup>();
  const ensureGroup = (
    documentId: DocumentId,
    fallbackTitle?: string | null,
    fallbackKind?: DocumentKind,
  ): MutableCollabGroup => {
    const existing = grouped.get(documentId);
    if (existing) return existing;
    const meta = docMeta.get(documentId);
    const created: MutableCollabGroup = {
      documentId,
      documentTitle: meta?.title ?? fallbackTitle ?? untitledFallback,
      documentKind: meta?.kind ?? fallbackKind ?? "article",
      threads: [],
      highlights: [],
      latestActivityAt: "",
    };
    grouped.set(documentId, created);
    return created;
  };

  for (const binding of bindings) {
    if (!ACTIVE_THREAD_STATUSES.has(binding.status)) continue;
    if (!docMeta.has(binding.documentId)) continue;
    const entry = ensureGroup(binding.documentId, binding.documentTitle, "article");
    entry.threads.push(binding);
    const activityAt = binding.lastSyncedAt || binding.createdAt;
    if (activityAt > entry.latestActivityAt) entry.latestActivityAt = activityAt;
  }

  for (const hl of highlights) {
    if (hl.spaceId !== spaceId) continue;
    const entry = ensureGroup(hl.documentId, hl.documentTitle, hl.documentKind);
    entry.highlights.push(hl);
    if (hl.updatedAt > entry.latestActivityAt) entry.latestActivityAt = hl.updatedAt;
  }

  return [...grouped.values()].sort((a, b) => b.latestActivityAt.localeCompare(a.latestActivityAt));
}
