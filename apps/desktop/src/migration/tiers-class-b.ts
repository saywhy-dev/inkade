import {
  asAttachmentId,
  asDocumentId,
  asOutlineNodeId,
  asPdfAnnotationId,
  ASSET_KINDS,
  asTaskId,
  type ArtifactSourceMeta,
  type SyncMutationEnvelope,
} from "@inkade/core";
import { buildSyncMigrationMutationId } from "@inkade/core/pure";
import { pushTierEnvelopes } from "./push.ts";
import { createIdMapper } from "./remap-helpers.ts";
import {
  createSnapshotCheckpoint,
  incrementPushedEntityCount,
  makeEnvelope,
  recordExpectedTargetEntity,
  recordMappedExistingEntity,
} from "./state.ts";
import { LocalToRemoteMigrationError, type MigrationContext } from "./types.ts";

function remapArtifactSources(
  sources: readonly ArtifactSourceMeta[],
  mapId: (raw: string) => string,
): ArtifactSourceMeta[] {
  return sources.map((src) => {
    if (src.kind === "attachment") {
      return { ...src, attachmentId: asAttachmentId(mapId(src.attachmentId)) };
    }
    if (src.kind === "document") {
      return { ...src, documentId: asDocumentId(mapId(src.documentId)) };
    }
    const nextQuery: Record<string, unknown> = { ...src.query };
    if (typeof nextQuery["spaceId"] === "string") nextQuery["spaceId"] = mapId(nextQuery["spaceId"]);
    if (typeof nextQuery["projectId"] === "string") nextQuery["projectId"] = mapId(nextQuery["projectId"]);
    return { ...src, query: nextQuery };
  });
}

export async function pushDocumentArtifactTier(ctx: MigrationContext): Promise<number> {
  const activeArtifacts = ctx.localBundle.documentArtifacts.filter((a) => a.deletedAt === null);
  if (activeArtifacts.length === 0) return 0;

  const artifactsApi = ctx.input.remoteClient.artifacts;
  if (!artifactsApi) {
    throw new LocalToRemoteMigrationError(
      "MIGRATION_STEP_FAILED",
      `Source workspace contains ${activeArtifacts.length} document_artifact(s), but remoteClient.artifacts.create is unavailable.`,
      createSnapshotCheckpoint(ctx.state),
    );
  }

  const mapId = createIdMapper(ctx.state.idMap);
  let migrated = 0;

  for (const artifact of activeArtifacts) {
    const mutId = buildSyncMigrationMutationId({ entityType: "document_artifact", entityId: artifact.id, action: "create" });
    if (ctx.state.completedMutationIds.has(mutId)) {
      recordExpectedTargetEntity(ctx.state, "document_artifact", mapId(artifact.id));
      incrementPushedEntityCount(ctx.state, "document_artifact", 1);
      migrated += 1;
      continue;
    }

    try {
      const created = await artifactsApi.create(asDocumentId(mapId(artifact.documentId)), {
        title: artifact.title,
        htmlSource: artifact.htmlSource,
        capabilities: artifact.capabilities,
        sources: remapArtifactSources(artifact.sources, mapId),
        fallbackMarkdown: artifact.fallbackMarkdown,
        heightPx: artifact.heightPx,
        appendFenceToDocument: false,
      });
      ctx.state.idMap.set(artifact.id, created.artifact.id);
      recordExpectedTargetEntity(ctx.state, "document_artifact", created.artifact.id);
      ctx.state.completedMutationIds.add(mutId);
      incrementPushedEntityCount(ctx.state, "document_artifact", 1);
      migrated += 1;
    } catch (error) {
      throw new LocalToRemoteMigrationError(
        "MIGRATION_STEP_FAILED",
        `Failed migrating document_artifact "${artifact.title}" (${artifact.id}): ${
          error instanceof Error ? error.message : String(error)
        }`,
        createSnapshotCheckpoint(ctx.state),
        error,
      );
    }
  }

  return migrated;
}

type LocalAssetAnnotation = MigrationContext["localBundle"]["documentAssets"][number]["annotations"][number];

export interface DeferredAssetAnnotationInput {
  readonly assetId: MigrationContext["localBundle"]["documentAssets"][number]["id"];
  readonly annotationId: ReturnType<typeof asPdfAnnotationId>;
  readonly rawAnnotationId: string;
  readonly targetDocId: ReturnType<typeof asDocumentId>;
  readonly noteNodeId: ReturnType<typeof asOutlineNodeId> | undefined;
  readonly page: number;
  readonly rects: LocalAssetAnnotation["rects"];
  readonly quote: LocalAssetAnnotation["quote"];
  readonly color: LocalAssetAnnotation["color"];
}

export interface DocumentAssetTierResult {
  readonly migrated: number;
  readonly deferredAnnotations: readonly DeferredAssetAnnotationInput[];
}

export async function flushDeferredAssetAnnotations(
  ctx: MigrationContext,
  annotations: readonly DeferredAssetAnnotationInput[],
): Promise<void> {
  if (annotations.length === 0) return;
  const envelopes: SyncMutationEnvelope[] = annotations.map((ann) =>
    makeEnvelope(
      ctx.state,
      buildSyncMigrationMutationId({ entityType: "document_asset", entityId: `${ann.assetId}_${ann.rawAnnotationId}`, action: "ann" }),
      `doc:${ann.targetDocId}`,
      ctx.nowIso,
      {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: ann.assetId,
        payload: {
          annotationId: ann.annotationId,
          documentId: ann.targetDocId,
          ...(ann.noteNodeId ? { noteNodeId: ann.noteNodeId } : {}),
          page: ann.page,
          rects: ann.rects,
          ...(ann.quote !== undefined ? { quote: ann.quote } : {}),
          ...(ann.color !== undefined ? { color: ann.color } : {}),
          createCompanionNode: false,
        },
      },
    ),
  );
  await pushTierEnvelopes("document_asset", envelopes, ctx.input.remoteClient, ctx.state);
}

function collectDeferredAssetAnnotations(
  asset: MigrationContext["localBundle"]["documentAssets"][number],
  remoteAssetId: DeferredAssetAnnotationInput["assetId"],
  targetDocId: ReturnType<typeof asDocumentId> | undefined,
  mapId: (raw: string) => string,
  out: DeferredAssetAnnotationInput[],
): void {
  if (!targetDocId || asset.annotations.length === 0) return;
  for (const ann of asset.annotations) {
    const mappedNoteNodeId = ann.noteNodeId
      ? asOutlineNodeId(mapId(ann.noteNodeId))
      : undefined;
    out.push({
      assetId: remoteAssetId,
      annotationId: asPdfAnnotationId(mapId(ann.id)),
      rawAnnotationId: ann.id,
      targetDocId,
      noteNodeId: mappedNoteNodeId,
      page: ann.page,
      rects: ann.rects,
      quote: ann.quote,
      color: ann.color,
    });
  }
}

export async function pushDocumentAssetTier(
  ctx: MigrationContext,
  options?: { readonly deferAnnotations?: boolean | undefined },
): Promise<DocumentAssetTierResult> {
  const assets = ctx.localBundle.documentAssets;
  if (assets.length === 0) return { migrated: 0, deferredAnnotations: [] };

  const mapId = createIdMapper(ctx.state.idMap);
  const pdfAssets = assets.filter((a) => a.assetKind === ASSET_KINDS.byKey.Pdf);
  const pdfApi = ctx.input.remoteClient.pdf;
  if (pdfAssets.length > 0 && !pdfApi) {
    throw new LocalToRemoteMigrationError(
      "MIGRATION_STEP_FAILED",
      `Source workspace contains ${pdfAssets.length} PDF document_asset(s), but remoteClient.pdf.upload is unavailable.`,
      createSnapshotCheckpoint(ctx.state),
    );
  }

  let migrated = 0;
  const deferredAnnotations: DeferredAssetAnnotationInput[] = [];

  for (const asset of assets) {
    const mutId = buildSyncMigrationMutationId({ entityType: "document_asset", entityId: asset.id, action: "upload" });
    if (asset.assetKind === ASSET_KINDS.byKey.Audio) {
      recordMappedExistingEntity(ctx.state, "document_asset", mapId(asset.id));
      ctx.warnings.push(
        `Audio document_asset ${asset.id} relies on migrated attachment_meta ${mapId(asset.attachmentId)}.`,
      );
      migrated += 1;
      continue;
    }

    const mappedDocId = asset.companionDocumentId
      ? asDocumentId(mapId(asset.companionDocumentId))
      : undefined;
    const assetDocKey = `asset_doc:${asset.id}`;
    if (ctx.state.completedMutationIds.has(mutId)) {
      const remoteAssetId = mapId(asset.id) as DeferredAssetAnnotationInput["assetId"];
      recordExpectedTargetEntity(ctx.state, "document_asset", remoteAssetId);
      incrementPushedEntityCount(ctx.state, "document_asset", 1);
      migrated += 1;
      // Rebuild deferred annotations on resume so any interruption between asset upload and
      // annotation flush still replays missing annotations idempotently via `completedMutationIds`.
      const cachedDocId = ctx.state.idMap.get(assetDocKey);
      const targetDocId = mappedDocId ?? (cachedDocId ? asDocumentId(cachedDocId) : undefined);
      collectDeferredAssetAnnotations(asset, remoteAssetId, targetDocId, mapId, deferredAnnotations);
      continue;
    }

    try {
      const pdfBytes = await ctx.input.localClient.attachments.download(
        asAttachmentId(asset.attachmentId),
      );
      const copy = new Uint8Array(pdfBytes.byteLength);
      copy.set(pdfBytes);
      const result = await pdfApi!.upload({
        file: new Blob([copy], { type: asset.mimeType ?? "application/pdf" }),
        filename: asset.filename ?? "document.pdf",
        ...(mappedDocId ? { documentId: mappedDocId } : {}),
      });
      ctx.state.idMap.set(asset.id, result.asset.id);
      const targetDocId = mappedDocId ?? result.document.id;
      ctx.state.idMap.set(assetDocKey, targetDocId);
      recordExpectedTargetEntity(ctx.state, "document_asset", result.asset.id);
      ctx.state.completedMutationIds.add(mutId);
      incrementPushedEntityCount(ctx.state, "document_asset", 1);
      migrated += 1;

      collectDeferredAssetAnnotations(asset, result.asset.id, targetDocId, mapId, deferredAnnotations);
    } catch (error) {
      throw new LocalToRemoteMigrationError(
        "MIGRATION_STEP_FAILED",
        `Failed migrating document_asset ${asset.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        createSnapshotCheckpoint(ctx.state),
        error,
      );
    }
  }

  if (!options?.deferAnnotations && deferredAnnotations.length > 0) {
    await flushDeferredAssetAnnotations(ctx, deferredAnnotations);
    return { migrated, deferredAnnotations: [] };
  }
  return { migrated, deferredAnnotations };
}

export async function pushTaskReminderTier(ctx: MigrationContext): Promise<number> {
  const activeReminders = ctx.localBundle.taskReminders.filter((r) => r.firedAt === null);
  if (activeReminders.length === 0) return 0;

  const tasksApi = ctx.input.remoteClient.tasks;
  if (!tasksApi) {
    throw new LocalToRemoteMigrationError(
      "MIGRATION_STEP_FAILED",
      `Source workspace contains ${activeReminders.length} task_reminder(s), but remoteClient.tasks.createReminder is unavailable.`,
      createSnapshotCheckpoint(ctx.state),
    );
  }

  const mapId = createIdMapper(ctx.state.idMap);
  let migrated = 0;

  for (const rem of activeReminders) {
    const mutId = buildSyncMigrationMutationId({ entityType: "task_reminder", entityId: rem.id, action: "create" });
    if (ctx.state.completedMutationIds.has(mutId)) {
      recordExpectedTargetEntity(ctx.state, "task_reminder", mapId(rem.id));
      incrementPushedEntityCount(ctx.state, "task_reminder", 1);
      migrated += 1;
      continue;
    }

    const mappedTaskId = asTaskId(mapId(rem.taskId));
    try {
      const created = await tasksApi.createReminder(mappedTaskId, {
        fireAt: rem.fireAt,
        channel: rem.channel,
      });
      ctx.state.idMap.set(rem.id, created.id);
      recordExpectedTargetEntity(ctx.state, "task_reminder", created.id);
      ctx.state.completedMutationIds.add(mutId);
      incrementPushedEntityCount(ctx.state, "task_reminder", 1);
      migrated += 1;
    } catch (error) {
      throw new LocalToRemoteMigrationError(
        "MIGRATION_STEP_FAILED",
        `Failed migrating task_reminder ${rem.id} for task ${mappedTaskId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        createSnapshotCheckpoint(ctx.state),
        error,
      );
    }
  }

  return migrated;
}
