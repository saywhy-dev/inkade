import {
  AUDIO_TRANSCRIBE_MODES,
  AUDIO_TRANSCRIBE_TARGETS,
  buildCaptureSourceMeta,
  createId,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  InkadeError,
  type AttachmentId,
  type AudioTranscribeMode,
  type AudioTranscribeTarget,
  type AuditBatchId,
  type CaptureSource,
  type DocumentAssetId,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type IngestWebhookId,
  type IngestWebhookRecord,
  type OutlineNode,
  type ParsedWebhookIngestPayload,
  type RssFeedId,
  type RssFeedRecord,
  type RssSyncResult,
  type SpaceId,
  ACTOR_TYPES,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { defineCommand } from "../../application/command-contract.ts";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import { spaceEntityChanged } from "../../realtime/entity-events.ts";
import { assertScope, getAllWorkspaceSpaces } from "../scope-guard.ts";
import { extractFeedEntries, safeFetchFeed, type ParsedFeedEntry } from "./feed-parser.ts";
import type { IngestServiceRuntimeDeps } from "./types.ts";

/**
 * Ingest writes record their own per-document audit rows through `DocumentService`. Nested
 * writes therefore run with a sink-less context (so `captureOrRecord` persists each row itself)
 * and the command declares `mutating: false` so the pipeline never appends a duplicate envelope
 * audit on top of them.
 */
function nestedWriteCtx(
  execCtx: ExecutionContext,
  batchId?: AuditBatchId,
): ExecutionContext {
  return createExecutionContext({
    transport: execCtx.transport,
    ...(batchId !== undefined
      ? { batchId }
      : execCtx.batchId !== undefined
        ? { batchId: execCtx.batchId }
        : {}),
    ...(execCtx.executionMode !== undefined ? { executionMode: execCtx.executionMode } : {}),
    ...(execCtx.commandTransport !== undefined
      ? { commandTransport: execCtx.commandTransport }
      : {}),
    ...(execCtx.bridgeContext !== undefined ? { bridgeContext: execCtx.bridgeContext } : {}),
    ...(execCtx.postCommit !== undefined ? { postCommit: execCtx.postCommit } : {}),
  });
}

export interface WebhookIngestInput {
  readonly webhook: IngestWebhookRecord;
  readonly payload: ParsedWebhookIngestPayload;
  readonly batchId: AuditBatchId;
}

export interface WebhookIngestOutput {
  readonly webhookId: IngestWebhookId;
  readonly document: DocumentRecord;
  readonly batchId: AuditBatchId;
}

interface PreparedWebhookIngest {
  readonly webhook: IngestWebhookRecord;
  readonly payload: ParsedWebhookIngestPayload;
  readonly batchId: AuditBatchId;
  readonly title: string;
  readonly kind: DocumentRecord["kind"];
  readonly body: string;
  readonly tags: string[];
  readonly outlineLines: readonly string[];
}

/** `POST /api/v1/ingest/:token`: the payload is already parsed, so prepare only derives intent. */
export function createWebhookIngestCommand(deps: IngestServiceRuntimeDeps) {
  return defineCommand<WebhookIngestInput, PreparedWebhookIngest, WebhookIngestOutput>({
    kind: "ingest.webhook",
    mutating: false,
    mutatesSync: true,
    pokeReason: "ingest",
    prepare: ({ input }) => {
      const { webhook, payload } = input;
      const body = (payload.contentMarkdown ?? payload.text ?? "").trim();
      const title =
        payload.title?.trim() ||
        body.split(/\r?\n/)[0]?.replace(/^#+\s*/, "").trim().slice(0, 120) ||
        payload.url ||
        `Webhook Capture (${webhook.name})`;
      const outlineLines =
        (payload.kind ?? webhook.defaultKind) === DOCUMENT_KINDS.byKey.Outline && body
          ? body
              .split(/\r?\n/)
              .map((line) => line.replace(/^\s*[-*]\s+/, "").trim())
              .filter(Boolean)
              .slice(0, 100)
          : [];
      return {
        webhook,
        payload,
        batchId: input.batchId,
        title,
        kind: payload.kind ?? webhook.defaultKind,
        body,
        tags: [...new Set([...webhook.tags, ...(payload.tags ?? [])])],
        outlineLines,
      };
    },
    commit: async ({ principal, prepared, execCtx }) => {
      const { webhook, payload, batchId, title, kind, body, tags, outlineLines } = prepared;
      const writeCtx = nestedWriteCtx(execCtx, batchId);
      const created = await deps.documentService.createDocument(
        principal,
        {
          spaceId: webhook.targetSpaceId,
          kind,
          title,
          contentMarkdown: kind === DOCUMENT_KINDS.byKey.Outline ? "" : body || title,
          tags,
          sourceUrl: payload.url,
          sourceMeta: {
            ...(payload.sourceMeta ?? {}),
            ingestChannel: "webhook",
            webhookId: webhook.id,
            webhookName: webhook.name,
          },
          properties: payload.properties,
        },
        writeCtx,
      );

      for (const line of outlineLines) {
        await deps.outlineService.createNode(
          principal,
          {
            documentId: created.id,
            parentNodeId: null,
            contentMarkdown: line,
            checked: null,
            collapsed: false,
          },
          writeCtx,
        );
      }

      await deps.kernel.object.touchIngestWebhookLastUsed(
        webhook.id,
        new Date().toISOString(),
      );
      execCtx.postCommit?.enqueueEntityEvent(
        spaceEntityChanged(
          { workspaceId: webhook.workspaceId, actorType: ACTOR_TYPES.byKey.Agent },
          webhook.targetSpaceId,
          {
            documentId: created.id,
            entity: "ingest_webhook",
            action: "ingested",
            entityId: webhook.id,
            relatedDocumentId: created.id,
          },
        ),
      );

      return { webhookId: webhook.id, document: created, batchId };
    },
  });
}

export interface RssSyncInput {
  readonly feedId: RssFeedId;
}

export interface RssSyncOutput {
  readonly result: RssSyncResult;
}

interface PreparedRssSync {
  readonly feed: RssFeedRecord;
  readonly fetchedAt: string;
  readonly notModified: boolean;
  readonly feedTitle: string;
  readonly items: readonly ParsedFeedEntry[];
  readonly skippedCount: number;
  readonly etag: string | null;
  readonly lastModified: string | null;
}

/**
 * RSS sync: the conditional HTTP read and its XML parse stay in `prepare()`; only the surviving
 * (deduplicated) entries reach the short commit that creates documents and updates the channel.
 */
export function createRssSyncCommand(deps: IngestServiceRuntimeDeps) {
  return defineCommand<RssSyncInput, PreparedRssSync, RssSyncOutput>({
    kind: "ingest.rss.sync",
    mutating: false,
    mutatesSync: true,
    pokeReason: "ingest",
    prepare: async ({ kernel, principal, input }) => {
      const feed = await kernel.object.getRssFeedById(principal.workspaceId, input.feedId);
      if (!feed) {
        throw new InkadeError("NOT_FOUND", `RSS feed "${input.feedId}" not found`);
      }
      const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
      assertScope(
        principal.scope,
        "write",
        { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: feed.targetSpaceId },
        allSpaces,
      );

      const headers: Record<string, string> = {};
      if (feed.etag) headers["if-none-match"] = feed.etag;
      if (feed.lastModified) headers["if-modified-since"] = feed.lastModified;

      const fetchedAt = new Date().toISOString();
      const fetched = await safeFetchFeed(deps.transport, feed.url, headers);
      if (fetched.status === 304) {
        return {
          feed,
          fetchedAt,
          notModified: true,
          feedTitle: feed.title,
          items: [],
          skippedCount: 0,
          etag: fetched.etag ?? feed.etag,
          lastModified: fetched.lastModified ?? feed.lastModified,
        };
      }

      const { feedTitle, items } = extractFeedEntries(fetched.text, feed.url);
      const seenUrls = new Set<string>();
      const fresh: ParsedFeedEntry[] = [];
      let skippedCount = 0;
      for (const item of items) {
        const rawUrl = item.url?.trim();
        const urlKey = rawUrl?.toLowerCase();
        if (rawUrl && urlKey) {
          if (seenUrls.has(urlKey)) {
            skippedCount += 1;
            continue;
          }
          seenUrls.add(urlKey);
          const existingDoc = await kernel.proseTree.findDocumentBySourceUrl(
            principal.workspaceId,
            rawUrl,
            { includeTrashed: false, includeSystem: false },
          );
          if (existingDoc) {
            skippedCount += 1;
            continue;
          }
        }
        fresh.push(item);
      }

      return {
        feed,
        fetchedAt,
        notModified: false,
        feedTitle,
        items: fresh,
        skippedCount,
        etag: fetched.etag ?? feed.etag,
        lastModified: fetched.lastModified ?? feed.lastModified,
      };
    },
    commit: async ({ kernel, principal, prepared, execCtx }) => {
      const { feed, fetchedAt } = prepared;
      if (prepared.notModified) {
        const updatedFeed = await kernel.object.updateRssFeed(principal.workspaceId, feed.id, {
          lastFetchedAt: fetchedAt,
          lastError: null,
          ...(prepared.etag ? { etag: prepared.etag } : {}),
          ...(prepared.lastModified ? { lastModified: prepared.lastModified } : {}),
        });
        return {
          result: {
            feed: updatedFeed,
            fetchedCount: 0,
            createdCount: 0,
            skippedCount: 0,
            notModified: true,
            createdDocumentIds: [],
          },
        };
      }

      const writeCtx = nestedWriteCtx(execCtx);
      const createdDocumentIds: DocumentId[] = [];
      for (const item of prepared.items) {
        const created = await deps.documentService.createDocument(
          principal,
          {
            spaceId: feed.targetSpaceId,
            kind: DOCUMENT_KINDS.byKey.Clip,
            title: item.title,
            contentMarkdown: item.markdown,
            tags: ["rss"],
            sourceUrl: item.url ?? undefined,
            sourceMeta: {
              ingestChannel: "rss",
              feedId: feed.id,
              feedTitle: prepared.feedTitle,
              publishedAt: item.publishedAt,
              author: item.author,
            },
          },
          writeCtx,
        );
        createdDocumentIds.push(created.id);
      }

      const updatedFeed = await kernel.object.updateRssFeed(principal.workspaceId, feed.id, {
        title: prepared.feedTitle || feed.title,
        etag: prepared.etag ?? feed.etag,
        lastModified: prepared.lastModified ?? feed.lastModified,
        lastFetchedAt: fetchedAt,
        lastError: null,
      });

      execCtx.postCommit?.enqueueEntityEvent(
        spaceEntityChanged(principal, updatedFeed.targetSpaceId, {
          entity: "rss_feed",
          action: "synced",
          entityId: updatedFeed.id,
        }),
      );

      return {
        result: {
          feed: updatedFeed,
          fetchedCount: prepared.items.length + prepared.skippedCount,
          createdCount: createdDocumentIds.length,
          skippedCount: prepared.skippedCount,
          notModified: false,
          createdDocumentIds,
        },
      };
    },
  });
}

export interface RssSyncFailureInput {
  readonly feedId: RssFeedId;
  readonly message: string;
  readonly fetchedAt: string;
}

/** Failure half of an RSS sync: persists `lastError`/`lastFetchedAt` in its own short commit. */
export function createRssSyncFailureCommand() {
  return defineCommand<RssSyncFailureInput, undefined, RssFeedRecord>({
    kind: "ingest.rss.failure",
    mutating: false,
    mutatesSync: false,
    commit: ({ kernel, principal, input }) =>
      kernel.object.updateRssFeed(principal.workspaceId, input.feedId, {
        lastFetchedAt: input.fetchedAt,
        lastError: input.message,
      }),
  });
}

export interface AudioIngestInput {
  readonly target: AudioTranscribeTarget;
  readonly mode: AudioTranscribeMode;
  readonly documentId?: DocumentId | undefined;
  readonly dailyDate: string;
  readonly nodeMarkdown: string;
  readonly bodyMarkdown: string;
  readonly documentTitle: string;
  readonly documentKind: Exclude<DocumentKind, "outline">;
  readonly spaceId?: SpaceId | undefined;
  readonly tags: readonly string[];
  readonly userNotesPresent: boolean;
  readonly batchId?: AuditBatchId | undefined;
  readonly attachmentId: AttachmentId;
  readonly assetId: DocumentAssetId;
  readonly assetCompanionDocumentId: DocumentId | null;
  readonly language: string | null;
  readonly captureSource?: CaptureSource | undefined;
  readonly captureOriginUrl?: string | undefined;
  readonly captureClient?: string | undefined;
}

export interface AudioIngestOutput {
  readonly document: DocumentRecord | null;
  readonly node: OutlineNode | null;
  readonly batchId?: AuditBatchId | undefined;
}

/**
 * Voice-memo save. Whisper transcription, the AI merge and the attachment blob upload all run
 * before `pipeline.run`, so the short commit only performs the outline/document writes and the
 * asset back-link.
 */
export function createAudioIngestCommand(deps: IngestServiceRuntimeDeps) {
  return defineCommand<AudioIngestInput, undefined, AudioIngestOutput>({
    kind: "ingest.audio",
    mutating: false,
    mutatesSync: true,
    pokeReason: "ingest",
    commit: async ({ principal, input, execCtx }) => {
      const writeCtx = nestedWriteCtx(execCtx, input.batchId);
      const nodeInput = {
        parentNodeId: null,
        contentMarkdown: input.nodeMarkdown,
        checked: null,
        collapsed: false,
      } as const;

      let savedDoc: DocumentRecord | null = null;
      let createdNode: OutlineNode | null = null;
      let batchId = input.batchId;

      if (input.target === AUDIO_TRANSCRIBE_TARGETS.byKey.Daily) {
        const daily = await deps.outlineService.getOrCreateDailyOutline(
          principal,
          input.dailyDate,
          writeCtx,
        );
        createdNode = await deps.outlineService.createNode(
          principal,
          { ...nodeInput, documentId: daily.document.id },
          writeCtx,
        );
        savedDoc = daily.document;
      } else if (input.target === AUDIO_TRANSCRIBE_TARGETS.byKey.Document && input.documentId) {
        const doc = await deps.kernel.proseTree.getDocumentById(
          principal.workspaceId,
          input.documentId,
        );
        if (!doc || doc.trashedAt !== null) {
          throw new InkadeError("NOT_FOUND", `Document "${input.documentId}" not found`);
        }
        if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
          createdNode = await deps.outlineService.createNode(
            principal,
            { ...nodeInput, documentId: doc.id },
            writeCtx,
          );
          savedDoc = doc;
        } else {
          batchId = createId(ID_PREFIXES.auditBatch);
          const existingBody = doc.contentMarkdown.trimEnd();
          const nextMd =
            input.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes && input.userNotesPresent
              ? input.bodyMarkdown
              : existingBody
                ? `${existingBody}\n\n${input.bodyMarkdown}`
                : input.bodyMarkdown;
          savedDoc = await deps.documentService.updateDocument(
            principal,
            doc.id,
            {
              contentMarkdown: nextMd,
              changeSummary:
                input.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes
                  ? "Merged voice recording with shorthand notes"
                  : "Appended voice transcription",
            },
            nestedWriteCtx(execCtx, batchId),
          );
        }
      } else {
        const targetSpaceId = input.spaceId;
        if (!targetSpaceId) {
          throw new Error("Voice memo capture space was not resolved");
        }
        savedDoc = await deps.documentService.createDocument(
          principal,
          {
            spaceId: targetSpaceId,
            kind: input.documentKind,
            title: input.documentTitle,
            contentMarkdown: input.bodyMarkdown,
            tags: [...input.tags],
            sourceMeta: input.captureSource
              ? buildCaptureSourceMeta(
                  {
                    captureSource: input.captureSource,
                    ...(input.captureOriginUrl !== undefined
                      ? { captureOriginUrl: input.captureOriginUrl }
                      : {}),
                    ...(input.captureClient !== undefined
                      ? { captureClient: input.captureClient }
                      : {}),
                  },
                  {
                    ingestChannel: "audio",
                    attachmentId: input.attachmentId,
                    assetId: input.assetId,
                    mode: input.mode,
                    language: input.language,
                  },
                )
              : {
                  ingestChannel: "audio",
                  attachmentId: input.attachmentId,
                  assetId: input.assetId,
                  mode: input.mode,
                  language: input.language,
                },
          },
          writeCtx,
        );
      }

      if (savedDoc && input.assetCompanionDocumentId !== savedDoc.id) {
        await deps.kernel.blob.updateDocumentAsset(principal.workspaceId, input.assetId, {
          companionDocumentId: savedDoc.id,
        });
      }

      return { document: savedDoc, node: createdNode, batchId };
    },
  });
}
