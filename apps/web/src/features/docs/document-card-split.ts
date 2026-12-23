import {
  CORE_ENTITY_TYPES,
  ignoreExpectedError,
  sha256Hex,
  type DocumentId,
  type DocumentRecord,
  type SpaceId,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";

export type CardSplitDecisionKind = "skip" | "create" | "merge";

export interface CardSplitCandidate {
  readonly id: string;
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly fingerprint: string;
  readonly idempotencyKey: string;
}

export interface CardSplitMatchHint {
  readonly documentId: DocumentId;
  readonly title: string;
  readonly snippet: string;
  readonly source: "fts" | "semantic";
  readonly isDuplicate: boolean;
}

export interface CardSplitDecision {
  readonly action: CardSplitDecisionKind;
  readonly targetDocumentId?: DocumentId | undefined;
}

export interface CardSplitItemOutcome {
  readonly candidateId: string;
  readonly title: string;
  readonly status: "created" | "merged" | "already_merged" | "skipped" | "conflict" | "failed";
  readonly documentId?: DocumentId | undefined;
  readonly error?: string | undefined;
}

export interface CardSplitExecutionSummary {
  readonly outcomes: readonly CardSplitItemOutcome[];
  readonly createdCount: number;
  readonly mergedCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
}

const HEADING_LINE_RE = /^(#{1,3})\s+(.+?)\s*$/;
const MAX_SPLIT_CANDIDATES = 20;

export function buildCardSplitMergeMarker(sourceDocId: DocumentId, fingerprint: string): string {
  return `<!-- inkade-card-split:${sourceDocId}:${fingerprint.slice(0, 12)} -->`;
}

function escapeWikilinkTitle(title: string): string {
  return title.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

function buildSourceBacklinkLine(sourceDocTitle: string): string {
  const trimmedTitle = sourceDocTitle.trim();
  const safeTitle = trimmedTitle.length > 0 ? escapeWikilinkTitle(trimmedTitle) : "Untitled";
  return `---\n\nSource: [[${safeTitle}]]`;
}

function normalizeTitleForDuplicateCheck(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function createCandidate(params: {
  readonly index: number;
  readonly sourceDocId: DocumentId;
  readonly splitSessionKey: string;
  readonly title: string;
  readonly bodyMarkdown: string;
}): CardSplitCandidate | null {
  const title = params.title.trim().slice(0, 120);
  const bodyMarkdown = params.bodyMarkdown.trim();
  if (!title || !bodyMarkdown) return null;
  const fingerprint = sha256Hex(`${title}\n\n${bodyMarkdown}`);
  const idempotencyKey = `split:${params.sourceDocId}:${params.splitSessionKey}:${params.index}:${fingerprint.slice(0, 16)}`;
  return {
    id: `cand_${params.index}_${fingerprint.slice(0, 8)}`,
    title,
    bodyMarkdown,
    fingerprint,
    idempotencyKey,
  };
}

function splitByHeadings(
  markdown: string,
  sourceDocId: DocumentId,
  splitSessionKey: string,
): CardSplitCandidate[] {
  const lines = markdown.split(/\r?\n/);
  const sections: Array<{ title: string; lines: string[] }> = [];
  let current: { title: string; lines: string[] } | null = null;

  for (const line of lines) {
    const headingMatch = HEADING_LINE_RE.exec(line);
    if (headingMatch?.[2]) {
      if (current) sections.push(current);
      current = { title: headingMatch[2], lines: [] };
      continue;
    }
    if (current) {
      current.lines.push(line);
    }
  }
  if (current) sections.push(current);

  const candidates: CardSplitCandidate[] = [];
  for (let i = 0; i < sections.length && candidates.length < MAX_SPLIT_CANDIDATES; i += 1) {
    const section = sections[i];
    if (!section) continue;
    const candidate = createCandidate({
      index: i + 1,
      sourceDocId,
      splitSessionKey,
      title: section.title,
      bodyMarkdown: section.lines.join("\n"),
    });
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

function splitByParagraphs(
  markdown: string,
  sourceDocId: DocumentId,
  sourceDocTitle: string,
  splitSessionKey: string,
): CardSplitCandidate[] {
  const blocks = markdown
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length >= 24);

  const candidates: CardSplitCandidate[] = [];
  for (let i = 0; i < blocks.length && candidates.length < MAX_SPLIT_CANDIDATES; i += 1) {
    const body = blocks[i];
    if (!body) continue;
    const firstLine = body.split(/\r?\n/, 1)[0]?.replace(/^[-*#>\s]+/, "").trim();
    const derivedTitle =
      firstLine && firstLine.length > 0
        ? firstLine.slice(0, 48)
        : `${sourceDocTitle} (${i + 1})`;
    const candidate = createCandidate({
      index: i + 1,
      sourceDocId,
      splitSessionKey,
      title: derivedTitle,
      bodyMarkdown: body,
    });
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

/**
 * Pure local candidate extractor for long-doc card splitting. Never mutates the source document
 * and never requires an LLM connection.
 */
export function extractCardCandidatesFromMarkdown(params: {
  readonly sourceDocId: DocumentId;
  readonly sourceDocTitle: string;
  readonly markdown: string;
  readonly splitSessionKey?: string | undefined;
}): CardSplitCandidate[] {
  const trimmed = params.markdown.trim();
  if (!trimmed) return [];
  const splitSessionKey =
    params.splitSessionKey?.trim() || sha256Hex(trimmed).slice(0, 12);

  const headingCandidates = splitByHeadings(trimmed, params.sourceDocId, splitSessionKey);
  if (headingCandidates.length >= 2) {
    return headingCandidates;
  }
  return splitByParagraphs(trimmed, params.sourceDocId, params.sourceDocTitle, splitSessionKey);
}

/**
 * FTS5-first duplicate and related-note lookup for one card candidate. Optional semantic hits
 * are merged when available, strictly bounded by server-side fail-closed SQL Scope.
 */
export async function checkCardDuplicatesAndRelated(params: {
  readonly client: InkadeClient;
  readonly candidate: CardSplitCandidate;
  readonly sourceDocId: DocumentId;
  readonly limit?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<readonly CardSplitMatchHint[]> {
  const limit = params.limit ?? 5;
  const query = params.candidate.title.trim();
  if (!query) return [];

  const hintsById = new Map<DocumentId, CardSplitMatchHint>();
  const normalizedTitle = normalizeTitleForDuplicateCheck(query);

  try {
    const ftsPage = await params.client.search.query(
      { q: query, entityType: CORE_ENTITY_TYPES.byKey.Document, limit },
      params.signal ? { signal: params.signal } : undefined,
    );
    for (const hit of ftsPage.hits) {
      if (hit.entityType !== CORE_ENTITY_TYPES.byKey.Document) continue;
      const docId = hit.entityId as DocumentId;
      if (docId === params.sourceDocId) continue;
      const hitTitleNorm = normalizeTitleForDuplicateCheck(hit.title);
      const isDuplicate =
        hitTitleNorm === normalizedTitle ||
        hitTitleNorm.includes(normalizedTitle) ||
        normalizedTitle.includes(hitTitleNorm);
      hintsById.set(docId, {
        documentId: docId,
        title: hit.title,
        snippet: typeof hit.snippet === "string" ? hit.snippet : "",
        source: "fts",
        isDuplicate,
      });
    }
  } catch (err) {
    ignoreExpectedError(err, "network_offline");
  }

  try {
    const semanticRes = await params.client.search.semantic(
      { q: query, mode: "hybrid", entityType: CORE_ENTITY_TYPES.byKey.Document, limit },
      params.signal ? { signal: params.signal } : undefined,
    );
    for (const hit of semanticRes.hits) {
      if (hit.entityType !== CORE_ENTITY_TYPES.byKey.Document) continue;
      const docId = hit.entityId as DocumentId;
      if (docId === params.sourceDocId || hintsById.has(docId)) continue;
      const hitTitleNorm = normalizeTitleForDuplicateCheck(hit.title);
      hintsById.set(docId, {
        documentId: docId,
        title: hit.title,
        snippet: typeof hit.snippet === "string" ? hit.snippet : "",
        source: "semantic",
        isDuplicate: hitTitleNorm === normalizedTitle,
      });
    }
  } catch (err) {
    ignoreExpectedError(err, "unsupported_platform");
  }

  return [...hintsById.values()];
}

async function ensureIdempotentDerivedLink(params: {
  readonly client: InkadeClient;
  readonly srcDocId: DocumentId;
  readonly dstDocId: DocumentId;
  readonly idempotencyKey: string;
}): Promise<void> {
  let existing: Awaited<ReturnType<InkadeClient["links"]["listOutgoing"]>> = [];
  try {
    existing = await params.client.links.listOutgoing(
      CORE_ENTITY_TYPES.byKey.Document,
      params.srcDocId,
      "derived_from",
    );
  } catch (err) {
    ignoreExpectedError(err, "not_found");
  }
  if (
    existing.some(
      (link) =>
        link.dstType === CORE_ENTITY_TYPES.byKey.Document && link.dstId === params.dstDocId,
    )
  ) {
    return;
  }
  await params.client.links.create(
    {
      srcType: CORE_ENTITY_TYPES.byKey.Document,
      srcId: params.srcDocId,
      dstType: CORE_ENTITY_TYPES.byKey.Document,
      dstId: params.dstDocId,
      relationKind: "derived_from",
    },
    { idempotencyKey: `link:${params.idempotencyKey}` },
  );
}

function isVersionConflictError(err: unknown): boolean {
  if (typeof err === "object" && err !== null && "status" in err) {
    return Reflect.get(err, "status") === 409;
  }
  return err instanceof Error && /409|conflict|version/i.test(err.message);
}

/**
 * Executes explicit per-card user decisions (`skip` / `create` / `merge`) idempotently.
 * Source document content is NEVER mutated.
 */
export async function executeCardSplitDecisions(params: {
  readonly client: InkadeClient;
  readonly sourceDoc: Pick<DocumentRecord, "id" | "title" | "spaceId">;
  readonly targetSpaceId: SpaceId;
  readonly candidates: readonly CardSplitCandidate[];
  readonly decisions: Readonly<Record<string, CardSplitDecision>>;
}): Promise<CardSplitExecutionSummary> {
  const outcomes: CardSplitItemOutcome[] = [];
  let createdCount = 0;
  let mergedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  const backlinkLine = buildSourceBacklinkLine(params.sourceDoc.title);

  for (const candidate of params.candidates) {
    const decision = params.decisions[candidate.id] ?? { action: "skip" };
    if (decision.action === "skip") {
      skippedCount += 1;
      outcomes.push({ candidateId: candidate.id, title: candidate.title, status: "skipped" });
      continue;
    }

    try {
      if (decision.action === "create") {
        const created = await params.client.documents.create(
          {
            spaceId: params.targetSpaceId,
            kind: "article",
            title: candidate.title,
            contentMarkdown: `${candidate.bodyMarkdown}\n\n${backlinkLine}`,
          },
          { idempotencyKey: candidate.idempotencyKey },
        );
        await ensureIdempotentDerivedLink({
          client: params.client,
          srcDocId: created.id,
          dstDocId: params.sourceDoc.id,
          idempotencyKey: candidate.idempotencyKey,
        });
        createdCount += 1;
        outcomes.push({
          candidateId: candidate.id,
          title: candidate.title,
          status: "created",
          documentId: created.id,
        });
        continue;
      }

      if (!decision.targetDocumentId) {
        skippedCount += 1;
        outcomes.push({ candidateId: candidate.id, title: candidate.title, status: "skipped" });
        continue;
      }

      const targetDoc = await params.client.documents.get(decision.targetDocumentId);
      const marker = buildCardSplitMergeMarker(params.sourceDoc.id, candidate.fingerprint);
      if (targetDoc.contentMarkdown.includes(marker)) {
        await ensureIdempotentDerivedLink({
          client: params.client,
          srcDocId: targetDoc.id,
          dstDocId: params.sourceDoc.id,
          idempotencyKey: candidate.idempotencyKey,
        });
        skippedCount += 1;
        outcomes.push({
          candidateId: candidate.id,
          title: candidate.title,
          status: "already_merged",
          documentId: targetDoc.id,
        });
        continue;
      }

      const appended = [
        targetDoc.contentMarkdown.trimEnd(),
        "",
        marker,
        `## ${candidate.title}`,
        "",
        candidate.bodyMarkdown,
        "",
        backlinkLine,
      ].join("\n");

      await params.client.documents.update(targetDoc.id, {
        contentMarkdown: appended,
        expectedVersion: targetDoc.version,
      });
      await ensureIdempotentDerivedLink({
        client: params.client,
        srcDocId: targetDoc.id,
        dstDocId: params.sourceDoc.id,
        idempotencyKey: candidate.idempotencyKey,
      });
      mergedCount += 1;
      outcomes.push({
        candidateId: candidate.id,
        title: candidate.title,
        status: "merged",
        documentId: targetDoc.id,
      });
    } catch (err) {
      failedCount += 1;
      const conflict = isVersionConflictError(err);
      outcomes.push({
        candidateId: candidate.id,
        title: candidate.title,
        status: conflict ? "conflict" : "failed",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { outcomes, createdCount, mergedCount, skippedCount, failedCount };
}
