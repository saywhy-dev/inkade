import {
  evaluateScopeAccess,
  hashTextForEmbedding,
  type DocumentSummary,
  type Space,
  type SpaceId,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import type { ParsedImportDocCandidate } from "./types.ts";

export interface ImportMatchScope {
  readonly principal: Principal;
  readonly allSpaces: readonly Space[];
}

function isDocumentInImportScope(doc: DocumentSummary, scope: ImportMatchScope): boolean {
  return evaluateScopeAccess(
    scope.principal.scope,
    "read",
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      spaceId: doc.spaceId,
      tags: doc.tags,
      trustTier: doc.trustTier,
    },
    scope.allSpaces,
  ).allowed;
}

export type FingerprintMatcher = (fingerprint: string) => Promise<DocumentSummary | null>;

/**
 * Lazily indexes the workspace's existing documents by content fingerprint, so a re-import of
 * unchanged content is detected even when titles were edited. Indexed on first use only, and the
 * build is shared by concurrent callers: a chunk's `prepare` fan-out must not race a half-built
 * index and silently miss a dedupe match.
 */
export function createFingerprintMatcher(
  documentStore: Pick<InkadeDbKernel["proseTree"], "getDocumentById">,
  workspaceId: WorkspaceId,
  existingDocs: readonly DocumentSummary[],
  scope: ImportMatchScope,
): FingerprintMatcher {
  let indexBuild: Promise<Map<string, DocumentSummary>> | null = null;
  const index = (): Promise<Map<string, DocumentSummary>> => {
    indexBuild ??= buildFingerprintIndex(
      documentStore,
      workspaceId,
      existingDocs.filter((doc) => isDocumentInImportScope(doc, scope)),
    );
    return indexBuild;
  };
  return async (fingerprint: string): Promise<DocumentSummary | null> => {
    return (await index()).get(fingerprint) ?? null;
  };
}

async function buildFingerprintIndex(
  documentStore: Pick<InkadeDbKernel["proseTree"], "getDocumentById">,
  workspaceId: WorkspaceId,
  existingDocs: readonly DocumentSummary[],
): Promise<Map<string, DocumentSummary>> {
  const cachedIndex = new Map<string, DocumentSummary>();
  for (const summary of existingDocs) {
    const full = await documentStore.getDocumentById(workspaceId, summary.id);
    if (!full) continue;
    const fp = hashTextForEmbedding(`${full.title}\n${full.contentMarkdown}`);
    if (!cachedIndex.has(fp)) {
      cachedIndex.set(fp, summary);
    }
  }
  return cachedIndex;
}

/**
 * Dedupe match for one candidate: same source URL first, then same title in the target Space,
 * then identical content fingerprint.
 */
export async function findExistingMatch(
  candidate: ParsedImportDocCandidate,
  existingDocs: readonly DocumentSummary[],
  targetSpaceId: SpaceId,
  matchFingerprint: FingerprintMatcher,
  scope: ImportMatchScope,
): Promise<DocumentSummary | null> {
  const visibleDocs = existingDocs.filter((doc) => isDocumentInImportScope(doc, scope));
  const candidateSourceUrl = candidate.sourceUrl;
  if (candidateSourceUrl) {
    const byUrl = visibleDocs.find(
      (d) =>
        d.sourceUrl && d.sourceUrl.trim().toLowerCase() === candidateSourceUrl.toLowerCase(),
    );
    if (byUrl) return byUrl;
  }

  const cleanTitle = candidate.title.trim().toLowerCase();
  const byTitleInSpace = visibleDocs.find(
    (d) => d.spaceId === targetSpaceId && d.title.trim().toLowerCase() === cleanTitle,
  );
  if (byTitleInSpace) return byTitleInSpace;

  return matchFingerprint(candidate.contentFingerprint);
}
