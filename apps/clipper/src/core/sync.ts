import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import type {
  AdeKind,
  AdeThreadBinding,
  DocumentHighlight,
  DocumentId,
  DocumentRecord,
  HighlightColor,
  OutlineNode,
  SpaceId,
} from "@inkade/core";
import type { FetchLike, InkadeClient } from "@inkade/sdk";
import { syncClipPage } from "./clip-sync.ts";
import {
  appendClipToDailySafely,
  lookupClipState,
  resolveTargetSpaceId,
} from "./connection.ts";
import { inferClipImageFilename } from "./image-mirror.ts";

export { inferClipImageFilename };

export interface SyncHighlightInput {
  readonly url: string;
  readonly title?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly extracted?: ExtractedArticle | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly mirrorImages?: boolean | undefined;
  readonly saveHtmlSnapshot?: boolean | undefined;
  readonly compressWebp?: boolean | undefined;
  readonly anchor: {
    readonly quote: string;
    readonly prefixContext?: string | undefined;
    readonly suffixContext?: string | undefined;
  };
  readonly color?: HighlightColor | undefined;
  readonly noteMarkdown?: string | undefined;
}

export interface SyncHighlightResult {
  readonly document: DocumentRecord;
  readonly highlight: DocumentHighlight;
  readonly createdClip: boolean;
}

export interface DispatchClipToAdeInput {
  readonly url: string;
  readonly title?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly extracted?: ExtractedArticle | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly adeKind: AdeKind;
  readonly prompt: string;
  readonly selectionAnchor?:
    | {
        readonly quote: string;
        readonly prefixContext?: string | undefined;
        readonly suffixContext?: string | undefined;
      }
    | undefined;
  readonly appendToDaily?: boolean | undefined;
}

export interface DispatchClipToAdeResult {
  readonly document: DocumentRecord;
  readonly binding: AdeThreadBinding;
  readonly highlight?: DocumentHighlight | undefined;
  readonly dailyNode?: OutlineNode | undefined;
}

/**
 * Syncs a W3C-anchored page highlight to Inkade, automatically creating the parent clip
 * document via `/api/v1/clips/lookup` deduplication if the URL has not been clipped yet.
 */
export async function syncHighlightToInkade(
  client: InkadeClient,
  input: SyncHighlightInput,
): Promise<SyncHighlightResult> {
  let targetDoc: DocumentRecord | null = null;
  let createdClip = false;

  if (input.existingDocumentId) {
    targetDoc = await client.documents.get(input.existingDocumentId);
  } else {
    const existing = await lookupClipState(client, input.url);
    targetDoc = existing.document;
  }

  if (!targetDoc) {
    if (input.extracted) {
      const clipped = await syncClipPage(client, {
        extracted: input.extracted,
        spaceId: input.spaceId,
        title: input.title,
        tags: input.tags,
        mode: "client-dom",
        mirrorImages: input.mirrorImages ?? false,
        saveHtmlSnapshot: input.saveHtmlSnapshot ?? false,
        compressWebp: input.compressWebp,
      });
      targetDoc = clipped.document;
    } else {
      const spaceId = await resolveTargetSpaceId(client, input.spaceId);
      const fallbackTitle = input.title?.trim() || input.url;
      targetDoc = await client.documents.create({
        spaceId,
        kind: "clip",
        title: fallbackTitle,
        contentMarkdown: `> ${input.anchor.quote.replace(/\n/g, "\n> ")}`,
        tags: [...(input.tags ?? [])],
        sourceUrl: input.url,
        sourceMeta: {
          extractor: "extension-highlight",
        },
        pinned: false,
      });
    }
    createdClip = true;
  }

  const highlight = await client.highlights.create(targetDoc.id, {
    quote: input.anchor.quote,
    prefixContext: input.anchor.prefixContext ?? "",
    suffixContext: input.anchor.suffixContext ?? "",
    color: input.color ?? "amber",
    noteMarkdown: input.noteMarkdown ?? "",
  });

  return {
    document: targetDoc,
    highlight,
    createdClip,
  };
}

/**
 * Saves a single right-clicked image directly as an attachment-backed Clip document.
 */
export async function saveImageClipToInkade(
  client: InkadeClient,
  input: {
    readonly imageUrl: string;
    readonly pageUrl: string;
    readonly pageTitle?: string | undefined;
    readonly spaceId?: SpaceId | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly fetchFn?: FetchLike | typeof fetch | undefined;
  },
): Promise<{ readonly document: DocumentRecord; readonly uploaded: boolean }> {
  const spaceId = await resolveTargetSpaceId(client, input.spaceId);
  const domain = (() => {
    try {
      return new URL(input.pageUrl).hostname;
    } catch {
      return "image";
    }
  })();

  const title = input.pageTitle?.trim()
    ? `${input.pageTitle.trim()} — Image`
    : `Image from ${domain}`;

  const doc = await client.documents.create({
    spaceId,
    kind: "clip",
    title,
    contentMarkdown: `![Saved image](${input.imageUrl})\n\nSource: [${input.pageUrl}](${input.pageUrl})`,
    tags: [...(input.tags ?? [])],
    sourceUrl: input.pageUrl,
    sourceMeta: {
      domain,
      extractor: "extension-image",
      imageUrl: input.imageUrl,
    },
    pinned: false,
  });

  const fetchImpl =
    input.fetchFn ?? ((u: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(u, init));
  try {
    const res = await fetchImpl(input.imageUrl, { method: "GET" });
    if (res.ok) {
      const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
      if (mimeType.startsWith("image/")) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength > 0) {
          const uploaded = await client.attachments.upload({
            documentId: doc.id,
            filename: inferClipImageFilename(input.imageUrl, mimeType, 0),
            mimeType,
            data: bytes,
          });
          const updated = await client.documents.update(doc.id, {
            expectedVersion: doc.version,
            contentMarkdown: `![Saved image](${uploaded.downloadUrl})\n\nSource: [${input.pageUrl}](${input.pageUrl})`,
            changeSummary: "Mirrored single clipped image",
          });
          return { document: updated, uploaded: true };
        }
      }
    }
  } catch {
    // Keep original image URL if fetch fails
  }

  return { document: doc, uploaded: false };
}

/**
 * Clips only the user's selected passage (Markdown) without saving the rest of the page.
 */
export async function syncSelectionClipToInkade(
  client: InkadeClient,
  input: {
    readonly url: string;
    readonly title: string;
    readonly selectionMarkdown: string;
    readonly spaceId?: SpaceId | undefined;
    readonly tags?: readonly string[] | undefined;
  },
): Promise<DocumentRecord> {
  const spaceId = await resolveTargetSpaceId(client, input.spaceId);
  const body = `${input.selectionMarkdown.trim()}\n\n---\nSource: [${input.url}](${input.url})`;
  return client.documents.create({
    spaceId,
    kind: "clip",
    title: input.title.trim() || input.url,
    contentMarkdown: body,
    tags: [...(input.tags ?? [])],
    sourceUrl: input.url,
    sourceMeta: {
      extractor: "extension-selection",
    },
    pinned: false,
  });
}

let pendingThreadCounter = 0;

function createPendingThreadId(): string {
  const unique =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : (++pendingThreadCounter).toString(36);
  return `thr_pending_${Date.now().toString(36)}_${unique}`;
}

/**
 * Creates an Inkade clip (if needed), optional highlight, optional Daily node,
 * and a queued `AdeThreadBinding` so BB / Paseo / Cindy can claim and execute it immediately.
 */
export async function dispatchClipToAde(
  client: InkadeClient,
  input: DispatchClipToAdeInput,
): Promise<DispatchClipToAdeResult> {
  let doc: DocumentRecord | null = null;
  if (input.existingDocumentId) {
    doc = await client.documents.get(input.existingDocumentId);
  } else {
    const lookup = await lookupClipState(client, input.url);
    doc = lookup.document;
  }

  if (!doc) {
    if (input.extracted) {
      const clipped = await syncClipPage(client, {
        extracted: input.extracted,
        spaceId: input.spaceId,
        title: input.title,
        tags: input.tags,
        mode: "client-dom",
        mirrorImages: false,
        saveHtmlSnapshot: false,
      });
      doc = clipped.document;
    } else {
      const spaceId = await resolveTargetSpaceId(client, input.spaceId);
      const quoteBlock = input.selectionAnchor?.quote
        ? `\n\n> ${input.selectionAnchor.quote.replace(/\n/g, "\n> ")}`
        : "";
      doc = await client.documents.create({
        spaceId,
        kind: "clip",
        title: input.title?.trim() || input.url,
        contentMarkdown: `Source: [${input.url}](${input.url})${quoteBlock}`,
        tags: [...(input.tags ?? [])],
        sourceUrl: input.url,
        sourceMeta: { extractor: "extension-ade-dispatch" },
        pinned: false,
      });
    }
  }

  let highlight: DocumentHighlight | undefined;
  if (input.selectionAnchor?.quote.trim()) {
    highlight = await client.highlights.create(doc.id, {
      quote: input.selectionAnchor.quote.trim(),
      prefixContext: input.selectionAnchor.prefixContext ?? "",
      suffixContext: input.selectionAnchor.suffixContext ?? "",
      color: "blue",
      noteMarkdown: input.prompt.trim(),
    });
  }

  const dailyNode = input.appendToDaily
    ? await appendClipToDailySafely(client, {
        title: doc.title,
        url: input.url,
        documentId: doc.id,
        customMarkdown: `[[${doc.title}]] — ${input.prompt.trim()}`,
      })
    : undefined;

  const binding = await client.threadBindings.upsert({
    documentId: doc.id,
    nodeId: dailyNode?.id ?? null,
    ...(input.selectionAnchor?.quote.trim()
      ? { selectionAnchor: { quote: input.selectionAnchor.quote.trim() } }
      : {}),
    adeKind: input.adeKind,
    externalThreadId: createPendingThreadId(),
    title: input.prompt.trim().slice(0, 280) || doc.title,
    status: "queued",
    lastSummary: input.prompt.trim(),
  });

  return {
    document: doc,
    binding,
    ...(highlight ? { highlight } : {}),
    ...(dailyNode ? { dailyNode } : {}),
  };
}
