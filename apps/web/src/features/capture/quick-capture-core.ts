import {
  asSpaceId,
  buildOutlineBatchOpsFromMarkdown,
  deduplicateTags,
  DEFAULT_SPACE_SLUGS,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  extractInlineTags,
  normalizeBaseUrl,
  type OutlineNodeId,
  parseIndentedMarkdownToOutlineEntries,
  parseTagListInput,
  type Space,
  type SpaceId,
  truncateText,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";

export type QuickCaptureGateway = Pick<
  InkadeClient,
  "attachments" | "clips" | "documents" | "ingestAudio" | "outlineNodes" | "pdf" | "threadBindings"
>;

export function parseCaptureTags(rawTags: string, inlineSourceText = ""): string[] {
  const manual = parseTagListInput(rawTags);
  if (!inlineSourceText) return manual;
  return deduplicateTags([...extractInlineTags(inlineSourceText), ...manual]);
}

export function inferCaptureTitle(
  rawContent: string,
  explicitTitle: string | undefined,
  fallbackTitle: string,
  maxLength = 72,
): string {
  const explicit = explicitTitle?.trim();
  if (explicit) return truncateText(explicit, maxLength);
  const firstLine = rawContent.split(/\r?\n/)[0]?.replace(/^#+\s*/, "").trim() || fallbackTitle;
  return truncateText(firstLine, maxLength);
}

export function isCaptureHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function extractUrlHostname(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./i, "") || null;
  } catch {
    return null;
  }
}

export function normalizeCaptureServerUrl(raw: string, fallbackUrl: string): string {
  return normalizeBaseUrl(raw) || fallbackUrl;
}

export function resolveDefaultInboxSpaceId(spaces: readonly Space[]): SpaceId | undefined {
  const active = spaces.filter((s) => s.archivedAt === null);
  return active.find((s) => s.slug === DEFAULT_SPACE_SLUGS.inbox)?.id ?? active[0]?.id;
}

export interface AppendDailyCaptureParams {
  readonly markdown: string;
  readonly dailyDate: string;
  readonly suffixMarkdown?: string | undefined;
  readonly isTodo?: boolean | undefined;
  readonly tempIdPrefix?: string | undefined;
}

export interface AppendDailyCaptureResult {
  readonly documentId: DocumentId;
  readonly dailyDate: string;
  readonly primaryNodeId: OutlineNodeId | null;
  readonly isTodo: boolean;
}

export async function appendDailyOutlineCapture(
  client: QuickCaptureGateway,
  params: AppendDailyCaptureParams,
): Promise<AppendDailyCaptureResult> {
  const trimmed = params.markdown.trim();
  const isTodo = Boolean(params.isTodo);
  const daily = await client.documents.getDaily(params.dailyDate);
  const parsedEntries = parseIndentedMarkdownToOutlineEntries(trimmed);
  const isMultiLineStructured =
    parsedEntries.length > 1 ||
    (parsedEntries.length === 1 &&
      ((parsedEntries[0]?.children.length ?? 0) > 0 || trimmed.includes("\n")));
  const suffix = params.suffixMarkdown ?? "";

  let primaryNodeId: OutlineNodeId | null = null;
  if (isMultiLineStructured) {
    const rawOps = buildOutlineBatchOpsFromMarkdown(trimmed, {
      tempIdPrefix: params.tempIdPrefix ?? "qc_",
    });
    let patchedFirstRoot = false;
    const finalOps = rawOps.map((op) => {
      if (op.op !== "create" || op.parentNodeId !== null || patchedFirstRoot) {
        return op;
      }
      patchedFirstRoot = true;
      return {
        ...op,
        contentMarkdown: `${op.contentMarkdown}${suffix}`,
        ...(isTodo && op.checked === undefined ? { checked: false } : {}),
      };
    });
    const res = await client.outlineNodes.batch({
      documentId: daily.document.id,
      operations: finalOps,
    });
    const firstCreate = finalOps.find((op) => op.op === "create");
    const firstTempId = firstCreate && firstCreate.op === "create" ? firstCreate.tempId : undefined;
    primaryNodeId = firstTempId ? (res.tempIdMap[firstTempId] ?? null) : null;
  } else {
    const node = await client.outlineNodes.create({
      documentId: daily.document.id,
      parentNodeId: null,
      contentMarkdown: `${trimmed}${suffix}`,
      checked: isTodo ? false : null,
    });
    primaryNodeId = node.id;
  }

  return {
    documentId: daily.document.id,
    dailyDate: params.dailyDate,
    primaryNodeId,
    isTodo,
  };
}

export async function createCapturedDocument(
  client: QuickCaptureGateway,
  params: {
    readonly spaceId: SpaceId;
    readonly kind: Extract<DocumentKind, "article" | "clip">;
    readonly title: string;
    readonly contentMarkdown: string;
    readonly tags: readonly string[];
    readonly sourceUrl?: string | undefined;
  },
): Promise<DocumentRecord> {
  return client.documents.create({
    spaceId: params.spaceId,
    kind: params.kind,
    title: params.title,
    contentMarkdown: params.contentMarkdown,
    tags: [...params.tags],
    ...(params.sourceUrl?.trim() ? { sourceUrl: params.sourceUrl.trim() } : {}),
  });
}

export async function lookupCaptureUrlTitle(
  client: Pick<InkadeClient, "clips">,
  url: string,
): Promise<{ readonly title: string } | null> {
  try {
    const lookup = await client.clips.lookup(url);
    return lookup.found && lookup.document?.title ? { title: lookup.document.title } : null;
  } catch (err) {
    console.warn("[quick-capture] URL title lookup failed", err);
    return null;
  }
}

export interface DropIngestContext {
  readonly file: File;
  readonly client: QuickCaptureGateway;
  readonly targetSpaceId: SpaceId | undefined;
  readonly noTargetSpaceError: string;
}

export interface DropIngestStrategy {
  readonly id: string;
  readonly matches: (file: File, lowerName: string, lowerMime: string) => boolean;
  readonly ingest: (ctx: DropIngestContext) => Promise<DocumentId | null>;
}

const AUDIO_FILE_EXT_PATTERN = /\.(mp3|wav|m4a|webm|ogg)$/i;
const IMAGE_FILE_EXT_PATTERN = /\.(png|jpe?g|gif|webp|avif)$/i;
const TEXT_FILE_EXT_PATTERN = /\.(md|markdown|txt)$/i;

export const DROP_INGEST_HANDLERS: readonly DropIngestStrategy[] = [
  {
    id: "pdf",
    matches: (_file, lower, mime) => mime === "application/pdf" || lower.endsWith(".pdf"),
    ingest: async ({ file, client, targetSpaceId }) => {
      const res = await client.pdf.upload({
        file,
        filename: file.name,
        ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
      });
      return res.document.id;
    },
  },
  {
    id: "audio",
    matches: (_file, lower, mime) => mime.startsWith("audio/") || AUDIO_FILE_EXT_PATTERN.test(lower),
    ingest: async ({ file, client, targetSpaceId }) => {
      const res = await client.ingestAudio.transcribe({
        file,
        filename: file.name,
        ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
        target: "clip",
      });
      return res.document?.id ?? null;
    },
  },
  {
    id: "docx",
    matches: (_file, lower) => lower.endsWith(".docx"),
    ingest: async ({ file, client, targetSpaceId }) => {
      const res = await client.documents.importDocx({
        file,
        filename: file.name,
        ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
      });
      return res.document.id;
    },
  },
  {
    id: "image",
    matches: (_file, lower, mime) => mime.startsWith("image/") || IMAGE_FILE_EXT_PATTERN.test(lower),
    ingest: async ({ file, client, targetSpaceId, noTargetSpaceError }) => {
      if (!targetSpaceId) throw new Error(noTargetSpaceError);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const uploaded = await client.attachments.upload({
        filename: file.name,
        mimeType: file.type || "image/png",
        data: bytes,
      });
      const title = file.name.replace(/\.[^.]+$/, "").trim() || file.name;
      const doc = await client.documents.create({
        spaceId: targetSpaceId,
        kind: "clip",
        title,
        contentMarkdown: `![${file.name}](${uploaded.downloadUrl})\n`,
        tags: ["image"],
      });
      return doc.id;
    },
  },
  {
    id: "text",
    matches: (_file, lower, mime) => mime.startsWith("text/") || TEXT_FILE_EXT_PATTERN.test(lower),
    ingest: async ({ file, client, targetSpaceId, noTargetSpaceError }) => {
      if (!targetSpaceId) throw new Error(noTargetSpaceError);
      const rawText = await file.text();
      const title = file.name.replace(TEXT_FILE_EXT_PATTERN, "").trim() || file.name;
      const doc = await client.documents.create({
        spaceId: targetSpaceId,
        kind: "article",
        title,
        contentMarkdown: rawText,
      });
      return doc.id;
    },
  },
];

export async function ingestDroppedFileWithHandlers(
  ctx: DropIngestContext,
  unsupportedTypeError: string,
): Promise<DocumentId | null> {
  const lower = ctx.file.name.toLowerCase();
  const mime = (ctx.file.type || "").toLowerCase();
  const strategy = DROP_INGEST_HANDLERS.find((handler) => handler.matches(ctx.file, lower, mime));
  if (!strategy) {
    throw new Error(unsupportedTypeError);
  }
  return strategy.ingest(ctx);
}

export interface DrawerCaptureSubmission {
  readonly target: "daily" | "inbox" | "space";
  readonly spaceId: string;
  readonly text: string;
  readonly sourceUrl: string;
  readonly tagsText: string;
  readonly captureAsTodo: boolean;
  readonly markForAde: boolean;
}

export async function submitDrawerQuickCapture(
  client: QuickCaptureGateway,
  params: {
    readonly values: DrawerCaptureSubmission;
    readonly defaultInboxSpaceId: SpaceId;
    readonly defaultWritableSpaceId: SpaceId;
    readonly todayDate: string;
    readonly defaultTitle: string;
    readonly emptyErrorMessage: string;
  },
): Promise<{ readonly mode: "daily" | "inbox" | "space"; readonly today: string; readonly isTodo: boolean }> {
  const { values, defaultInboxSpaceId, defaultWritableSpaceId, todayDate, defaultTitle, emptyErrorMessage } = params;
  const trimmed = values.text.trim();
  if (!trimmed) throw new Error(emptyErrorMessage);

  const inlineSet = new Set(parseCaptureTags("", trimmed).map((item) => item.toLowerCase()));
  const manualTags = parseCaptureTags(values.tagsText);
  const extraTagsForDaily = manualTags.filter((tagItem) => !inlineSet.has(tagItem.toLowerCase()));
  const mergedTags = parseCaptureTags(values.tagsText, trimmed);

  if (values.target === "daily") {
    const tagSuffix = extraTagsForDaily.length > 0 ? ` ${extraTagsForDaily.map((i) => `#${i}`).join(" ")}` : "";
    const urlSuffix = values.sourceUrl.trim() ? ` (${values.sourceUrl.trim()})` : "";
    const isTodo = values.captureAsTodo || values.markForAde;
    const capture = await appendDailyOutlineCapture(client, {
      markdown: trimmed,
      dailyDate: todayDate,
      suffixMarkdown: `${urlSuffix}${tagSuffix}`,
      isTodo,
      tempIdPrefix: "qc_",
    });
    if (values.markForAde) {
      const guardedNodeId: OutlineNodeId | null = capture.primaryNodeId ?? null;
      await client.threadBindings.upsert({
        documentId: capture.documentId,
        nodeId: guardedNodeId,
        adeKind: "any",
        externalThreadId: `thr_pending_${Date.now().toString(36)}`,
        title: truncateText(trimmed, 80),
        status: "queued",
        lastSummary: trimmed,
        unreadResult: false,
      });
    }
    return { mode: "daily", today: todayDate, isTodo };
  }

  let targetSpaceId = defaultInboxSpaceId;
  if (values.target === "space") {
    targetSpaceId = values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId;
  }
  const title = inferCaptureTitle(trimmed, undefined, defaultTitle, 72);
  const doc = await createCapturedDocument(client, {
    spaceId: targetSpaceId,
    kind: values.target === "space" ? "article" : "clip",
    title,
    contentMarkdown: trimmed,
    tags: mergedTags,
    sourceUrl: values.sourceUrl,
  });
  if (values.markForAde) {
    await client.threadBindings.upsert({
      documentId: doc.id,
      nodeId: null,
      adeKind: "any",
      externalThreadId: `thr_pending_${Date.now().toString(36)}`,
      title,
      status: "queued",
      lastSummary: truncateText(trimmed, 240),
      unreadResult: false,
    });
  }
  return { mode: values.target, today: todayDate, isTodo: false };
}

export async function uploadQuickCaptureAttachment(
  client: Pick<InkadeClient, "attachments">,
  file: File,
) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return client.attachments.upload({
    filename: file.name || `capture-${Date.now().toString(36)}.png`,
    mimeType: file.type || "application/octet-stream",
    data: bytes,
  });
}
