import {
  truncateText,
  type DocumentId,
  type DocumentRecord,
  type HumanAgentActorType,
  type OutlineNode,
  type OutlineNodeId,
  type SpaceId,
  type ThreadBindingId,
} from "@inkade/core";
import { truncateAssistantSummary } from "./thread-sync-patch.ts";

const MAX_ARTICLE_TITLE_CHARS = 300;
const DEFAULT_REPLY_NODE_MAX_CHARS = 1_500;

export interface AdeKitReplyPublishStore {
  readonly documents: {
    create(input: {
      readonly spaceId: SpaceId;
      readonly kind: "article";
      readonly title: string;
      readonly contentMarkdown?: string | undefined;
      readonly tags?: readonly string[] | undefined;
      readonly pinned?: boolean | undefined;
    }): Promise<DocumentRecord>;
  };
  readonly outlineNodes: {
    create(input: {
      readonly documentId: DocumentId;
      readonly parentNodeId?: OutlineNodeId | null | undefined;
      readonly contentMarkdown: string;
      readonly checked?: boolean | null | undefined;
      readonly authorType?: HumanAgentActorType | undefined;
      readonly sourceBindingId?: ThreadBindingId | null | undefined;
    }): Promise<OutlineNode>;
  };
}

export interface AppendReplyToOutlineInput {
  readonly documentId: DocumentId;
  readonly parentNodeId?: OutlineNodeId | null | undefined;
  readonly replyMarkdown: string;
  readonly sourceBindingId?: ThreadBindingId | null | undefined;
  readonly maxNodeChars?: number | undefined;
}

/**
 * Formats an agent thread's latest reply and appends it as a child outline node
 * without disturbing sibling nodes or existing `AdeThreadBinding` references.
 */
export async function appendThreadReplyToOutline(
  store: Pick<AdeKitReplyPublishStore, "outlineNodes">,
  input: AppendReplyToOutlineInput,
): Promise<OutlineNode> {
  const cleaned = input.replyMarkdown.trim();
  if (!cleaned) {
    throw new Error("Thread reply content is empty.");
  }

  const maxChars = input.maxNodeChars ?? DEFAULT_REPLY_NODE_MAX_CHARS;
  const compact = truncateText(cleaned, maxChars);

  return store.outlineNodes.create({
    documentId: input.documentId,
    parentNodeId: input.parentNodeId ?? null,
    contentMarkdown: compact,
    checked: null,
    authorType: "agent",
    ...(input.sourceBindingId ? { sourceBindingId: input.sourceBindingId } : {}),
  });
}

export interface SaveReplyAsArticleInput {
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly replyMarkdown: string;
  readonly tags?: readonly string[] | undefined;
  readonly sourceDocumentId?: DocumentId | null | undefined;
  readonly sourceNodeId?: OutlineNodeId | null | undefined;
  readonly sourceBindingId?: ThreadBindingId | null | undefined;
  readonly linkFromOutline?: boolean | undefined;
}

/**
 * Publishes an agent thread's latest reply as a clean Markdown `article` document,
 * and optionally attaches a `[[Title]]` child node back to the originating outline node.
 */
export async function saveThreadReplyAsArticle(
  store: Pick<AdeKitReplyPublishStore, "documents" | "outlineNodes">,
  input: SaveReplyAsArticleInput,
): Promise<{
  readonly document: DocumentRecord;
  readonly linkedNode: OutlineNode | null;
}> {
  const cleaned = input.replyMarkdown.trim();
  if (!cleaned) {
    throw new Error("Thread reply content is empty.");
  }

  const title = truncateText(input.title.trim(), MAX_ARTICLE_TITLE_CHARS, "") || "Thread Research Note";
  const document = await store.documents.create({
    spaceId: input.spaceId,
    kind: "article",
    title,
    contentMarkdown: cleaned,
    ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
  });

  let linkedNode: OutlineNode | null = null;
  if (input.linkFromOutline && input.sourceDocumentId) {
    const summary = truncateAssistantSummary(cleaned, 120);
    const linkMarkdown = summary
      ? `[[${document.title}]] — ${summary}`
      : `[[${document.title}]]`;
    linkedNode = await store.outlineNodes.create({
      documentId: input.sourceDocumentId,
      parentNodeId: input.sourceNodeId ?? null,
      contentMarkdown: linkMarkdown,
      checked: null,
      authorType: "agent",
      ...(input.sourceBindingId ? { sourceBindingId: input.sourceBindingId } : {}),
    });
  }

  return { document, linkedNode };
}
