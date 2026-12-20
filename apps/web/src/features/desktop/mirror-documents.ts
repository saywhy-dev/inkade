import type { DocumentRecord, OutlineNode, Space } from "@inkade/core";
import type { MarkdownMirrorDocument, MarkdownMirrorSpace } from "@inkade/desktop/bridge";
import type { InkadeClient } from "@inkade/sdk";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { DOCUMENT_KINDS } from "@inkade/core";

/** Shared document collector for the desktop mirror runner and the Web snapshot exporter. */
export async function collectMirrorDocuments(
  client: InkadeClient,
  replicaStore?: LocalReplicaStore | null,
): Promise<readonly MarkdownMirrorDocument[]> {
  if (replicaStore) {
    const meta = await replicaStore.getMeta();
    if (meta?.bootstrapComplete) {
      const [docs, nodes] = await Promise.all([
        replicaStore.listEntities<DocumentRecord>("document"),
        replicaStore.listEntities<OutlineNode>("outline_node"),
      ]);
      const nodesByDoc = new Map<string, OutlineNode[]>();
      for (const item of nodes) {
        const list = nodesByDoc.get(item.data.documentId) ?? [];
        list.push(item.data);
        nodesByDoc.set(item.data.documentId, list);
      }
      return docs.map((item) => ({
        id: item.data.id,
        title: item.data.title,
        kind: item.data.kind,
        spaceId: item.data.spaceId,
        status: item.data.trashedAt ? "trashed" : "active",
        deletedAt: item.data.trashedAt,
        tags: item.data.tags,
        contentMarkdown: item.data.contentMarkdown,
        contentText: item.data.contentText,
        outlineNodes: item.data.kind === DOCUMENT_KINDS.byKey.Outline ? (nodesByDoc.get(item.data.id) ?? []) : undefined,
        updatedAt: item.data.updatedAt,
        version: item.data.version,
      }));
    }
  }

  const summaries = [];
  const seenIds = new Set<string>();
  let cursor: string | undefined;
  while (true) {
    const page = await client.documents.listPage({
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });
    for (const summary of page.documents) {
      if (!seenIds.has(summary.id)) {
        seenIds.add(summary.id);
        summaries.push(summary);
      }
    }
    if (!page.hasMore || !page.nextCursor || page.nextCursor === cursor) break;
    cursor = page.nextCursor;
  }
  const results: MarkdownMirrorDocument[] = [];
  for (const summary of summaries) {
    const full = await client.documents.get(summary.id);
    const outlineNodes = full.kind === DOCUMENT_KINDS.byKey.Outline ? await client.outlineNodes.list(full.id) : undefined;
    results.push({
      id: full.id,
      title: full.title,
      kind: full.kind,
      spaceId: full.spaceId,
      status: full.trashedAt ? "trashed" : "active",
      deletedAt: full.trashedAt,
      tags: full.tags,
      contentMarkdown: full.contentMarkdown,
      contentText: full.contentText,
      ...(outlineNodes !== undefined ? { outlineNodes } : {}),
      updatedAt: full.updatedAt,
      version: full.version,
    });
  }
  return results;
}

export function toMirrorSpaces(spaces: readonly Space[]): readonly MarkdownMirrorSpace[] {
  return spaces.map((space) => ({ id: space.id, slug: space.slug, name: space.name }));
}
