import { isPlainRecord, type DocumentKind } from "@inkade/core";
import type {
  DeadLetterRecord,
  SyncSearchHit,
  SyncSearchQueryOptions,
} from "@inkade/sync-engine";
import type {
  SqliteFtsSearchIndex,
  SqliteReplicaStore,
} from "@inkade/sync-engine/sqlite-adapter";

export interface MobileOfflineSearchStores {
  readonly replicaStore: SqliteReplicaStore;
  readonly searchIndex: SqliteFtsSearchIndex;
}

export interface MobileOfflineSearchResult extends SyncSearchHit {
  readonly title: string;
  readonly slug: string;
  readonly kind: DocumentKind;
  readonly excerpt: string;
  readonly tags: readonly string[];
}

function parseDocumentKindSafe(raw: unknown): DocumentKind {
  if (raw === "outline" || raw === "article" || raw === "clip") {
    return raw;
  }
  return "article";
}

/**
 * Executes 0ms airplane-mode local search directly over native SQLite FTS5 (`local_replica_fts`),
 * enriching matching hits with title/kind/excerpt/tags from `replicaStore`.
 */
export async function queryMobileOfflineSearch(
  stores: MobileOfflineSearchStores,
  query: string,
  options?: SyncSearchQueryOptions,
): Promise<MobileOfflineSearchResult[]> {
  const hits = await stores.searchIndex.search(query, options);
  if (hits.length === 0) return [];

  return Promise.all(
    hits.map(async (hit): Promise<MobileOfflineSearchResult> => {
      const entity = await stores.replicaStore.getEntity<Record<string, unknown>>(
        "document",
        hit.id,
      );
      const data = isPlainRecord(entity?.data) ? entity.data : null;
      const title = data && typeof data.title === "string" ? data.title : "";
      const slug = data && typeof data.slug === "string" ? data.slug : "";
      let excerpt = "";
      if (data && typeof data.excerpt === "string") {
        excerpt = data.excerpt;
      } else if (data && typeof data.contentText === "string") {
        excerpt = data.contentText.slice(0, 240);
      }
      const tags =
        data && Array.isArray(data.tags)
          ? data.tags.filter((tag): tag is string => typeof tag === "string")
          : [];
      return {
        ...hit,
        title,
        slug,
        kind: parseDocumentKindSafe(data?.kind),
        excerpt,
        tags,
      };
    }),
  );
}

const MAX_DEAD_LETTER_MARKDOWN_CHARS = 64_000;

function appendObjectUpsertDeadLetterLines(
  op: Extract<DeadLetterRecord["op"], { readonly op: "object.upsert" }>,
  record: DeadLetterRecord,
  errHeader: string,
  lines: string[],
): void {
  if (op.entityType === "document") {
    lines.push(`# ${op.payload.title || op.entityId}`, "");
    lines.push(`- Document ID: ${op.entityId}`);
    lines.push(`- Kind: ${op.payload.kind}`);
    lines.push(`- Space: ${op.payload.spaceId}`);
    if (op.payload.tags && op.payload.tags.length > 0) {
      lines.push(`- Tags: ${op.payload.tags.map((tag) => `#${tag}`).join(" ")}`);
    }
    if (op.payload.sourceUrl) {
      lines.push(`- Source: ${op.payload.sourceUrl}`);
    }
    lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
    if (op.payload.contentMarkdown !== undefined) {
      lines.push(op.payload.contentMarkdown);
    } else if (op.payload.contentBlobSha256 !== undefined) {
      lines.push(`> Oversize body stored in local blob (sha256: ${op.payload.contentBlobSha256}).`);
    }
    return;
  }
  if (op.entityType === "task") {
    lines.push(`# ${op.payload.title || op.entityId}`, "");
    lines.push(`- Task ID: ${op.entityId}`);
    lines.push(`- Space: ${op.payload.spaceId}`);
    lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
    if (op.payload.descriptionMarkdown) {
      lines.push(op.payload.descriptionMarkdown);
    }
    return;
  }
  lines.push(`# Sync Mutation (${op.op}:${op.entityType})`, "");
  lines.push(`- Mutation ID: ${record.mutationId}`);
  lines.push(`- Partition: ${record.partitionKey}`);
  lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
  lines.push("```json", JSON.stringify(op, null, 2), "```");
}

function appendRelationDeadLetterLines(
  op: Extract<DeadLetterRecord["op"], { readonly op: "relation.mutate" }>,
  record: DeadLetterRecord,
  errHeader: string,
  lines: string[],
): void {
  if (op.relation === "entity_comment" && op.action === "create") {
    lines.push(`# Comment (${op.entityId})`, "");
    lines.push(`- Target: ${op.targetType}:${op.targetId}`);
    lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
    if (op.input.anchor?.quote) {
      lines.push(`> ${op.input.anchor.quote}`, "");
    }
    if (op.input.bodyMarkdown) {
      lines.push(op.input.bodyMarkdown);
    }
    return;
  }
  lines.push(`# Sync Mutation (${op.relation}.${op.action})`, "");
  lines.push(`- Mutation ID: ${record.mutationId}`);
  lines.push(`- Partition: ${record.partitionKey}`);
  lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
  lines.push("```json", JSON.stringify(op, null, 2), "```");
}

/**
 * Formats a dead-letter sync mutation record into portable Markdown for user export or rescue.
 */
export function formatSyncDeadLetterAsMarkdown(record: DeadLetterRecord): string {
  const errHeader = `${record.errorCode} · ${record.errorMessage}`;
  const op = record.op;
  const lines: string[] = [];

  switch (op.op) {
    case "object.upsert": {
      appendObjectUpsertDeadLetterLines(op, record, errHeader, lines);
      break;
    }
    case "prose.patch": {
      lines.push(`# Update ${op.documentId}`, "");
      lines.push(`- Document ID: ${op.documentId}`);
      lines.push(`- Base Version: v${op.baseVersion}`);
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      if (op.contentMarkdown !== undefined) {
        lines.push(op.contentMarkdown);
      } else if (typeof op.contentBlobSha256 === "string") {
        lines.push(`> Oversize body stored in local blob (sha256: ${op.contentBlobSha256}).`);
      }
      break;
    }
    case "daily.append": {
      lines.push(`# Daily ${op.date}`, "");
      lines.push(`- Node ID: ${op.nodeId}`);
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      lines.push(op.input.contentMarkdown);
      break;
    }
    case "outline.batch": {
      lines.push(`# Outline Batch (${op.entityId})`, "");
      lines.push(`- Document ID: ${op.entityId}`);
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      for (const subOp of op.operations) {
        const content =
          "contentMarkdown" in subOp && typeof subOp.contentMarkdown === "string"
            ? subOp.contentMarkdown
            : JSON.stringify(subOp);
        lines.push(`- [${subOp.op}] ${content}`);
      }
      break;
    }
    case "object.patch": {
      lines.push(`# Patch ${op.entityType} (${op.entityId})`, "");
      lines.push(`- Entity ID: ${op.entityId}`);
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      lines.push("```json", JSON.stringify(op.patch, null, 2), "```");
      break;
    }
    case "relation.mutate": {
      appendRelationDeadLetterLines(op, record, errHeader, lines);
      break;
    }
    case "object.lifecycle": {
      lines.push(`# Sync Mutation (${op.transition}:${op.entityType})`, "");
      lines.push(`- Mutation ID: ${record.mutationId}`);
      lines.push(`- Partition: ${record.partitionKey}`);
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      lines.push("```json", JSON.stringify(op, null, 2), "```");
      break;
    }
  }

  const rendered = lines.join("\n").trimEnd();
  if (rendered.length <= MAX_DEAD_LETTER_MARKDOWN_CHARS) {
    return rendered;
  }
  let cut = MAX_DEAD_LETTER_MARKDOWN_CHARS;
  const lastCode = rendered.charCodeAt(cut - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    cut -= 1;
  }
  return `${rendered.slice(0, cut)}\n\n> [truncated at ${cut} chars for mobile clipboard safety]`;
}
