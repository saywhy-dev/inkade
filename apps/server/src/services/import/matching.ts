import {
  hashTextForEmbedding,
  type DocumentSummary,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type { DocumentRepo } from "@inkade/db";
import type { ParsedImportDocCandidate } from "./types.ts";

type FingerprintMatcher = (fingerprint: string) => Promise<DocumentSummary | null>;

/**
 * Lazily indexes the workspace's existing documents by content fingerprint, so a re-import of
 * unchanged content is detected even when titles were edited. Indexed on first use only.
 */
export function createFingerprintMatcher(
  documentRepo: Pick<DocumentRepo, "getDocumentById">,
  workspaceId: WorkspaceId,
  existingDocs: readonly DocumentSummary[],
): FingerprintMatcher {
  let cachedIndex: Map<string, DocumentSummary> | null = null;
  return async (fingerprint: string): Promise<DocumentSummary | null> => {
    if (!cachedIndex) {
      cachedIndex = new Map<string, DocumentSummary>();
      for (const summary of existingDocs) {
        const full = await documentRepo.getDocumentById(workspaceId, summary.id);
        if (!full) continue;
        const fp = hashTextForEmbedding(`${full.title}\n${full.contentMarkdown}`);
        if (!cachedIndex.has(fp)) {
          cachedIndex.set(fp, summary);
        }
      }
    }
    return cachedIndex.get(fingerprint) ?? null;
  };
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
): Promise<DocumentSummary | null> {
  const candidateSourceUrl = candidate.sourceUrl;
  if (candidateSourceUrl) {
    const byUrl = existingDocs.find(
      (d) =>
        d.sourceUrl && d.sourceUrl.trim().toLowerCase() === candidateSourceUrl.toLowerCase(),
    );
    if (byUrl) return byUrl;
  }

  const cleanTitle = candidate.title.trim().toLowerCase();
  const byTitleInSpace = existingDocs.find(
    (d) => d.spaceId === targetSpaceId && d.title.trim().toLowerCase() === cleanTitle,
  );
  if (byTitleInSpace) return byTitleInSpace;

  return matchFingerprint(candidate.contentFingerprint);
}
