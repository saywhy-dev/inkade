import {
  asAttachmentId,
  asDocumentId,
  asOutlineNodeId,
  asTaskId,
  CORE_ENTITY_TYPES,
  createOrderKeyBetween,
  DOCUMENT_KINDS,
  ignoreExpectedError,
  isPlainRecord,
  isValidOrderKey,
  MOBILE_CAPTURE_MORPH_MODES,
  MOBILE_CAPTURE_TARGETS,
  todayLocalDateString,
  type DocumentId,
  type EntityType,
  type SpaceId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import type { LocalVaultSession } from "../api/local-vault-session.ts";
import { resolveCaptureDocumentKind } from "../lib/capture-intent.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { isStrictHttpUrl } from "../lib/url.ts";
import { useCallback, useMemo } from "react";
import type { Space } from "@inkade/core";
import { selectActiveSpaces } from "../lib/view-models.ts";
import {
  ensureLocalVaultDefaultSpace,
  readLocalVaultDailyOutline,
  readLocalVaultSpaces,
  readLocalVaultTasks,
  useLocalVaultReplicaValue,
} from "../shell/local-vault-queries.ts";
import type { useAppStore } from "../store/app-store.ts";
import {
  formatCaptureMediaMarkdown,
  type CaptureUploadedAttachment,
  type PhotoCaptureResult,
} from "./capture-media-executors.ts";
import type { CaptureSubmitOutcome } from "./capture-submit-runner.ts";
import {
  CaptureMediaTooLargeError,
  MAX_CAPTURE_MEDIA_BYTES,
  type CaptureFileAdapter,
  type CapturePhotoAdapter,
  type NativeMediaAsset,
} from "./native-media-adapter.ts";
import type { CaptureFormState } from "./useCaptureFormState.ts";

let localCaptureSeq = 0;
const MAX_CAPTURE_MEDIA_MB = Math.round(MAX_CAPTURE_MEDIA_BYTES / (1024 * 1024));
const dailyAppendTails = new WeakMap<LocalVaultSession, Map<string, Promise<void>>>();

function nextLocalEntityId(prefix: string): string {
  localCaptureSeq += 1;
  return `${prefix}_local_${Date.now().toString(36)}_${localCaptureSeq}`;
}

function enqueueDailyAppend<T>(
  session: LocalVaultSession,
  date: string,
  task: () => Promise<T>,
): Promise<T> {
  let byDate = dailyAppendTails.get(session);
  if (!byDate) {
    byDate = new Map();
    dailyAppendTails.set(session, byDate);
  }
  const prev = byDate.get(date) ?? Promise.resolve();
  const next = prev.then(task, task);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  byDate.set(date, settled);
  return next.finally(() => {
    if (byDate.get(date) === settled) {
      byDate.delete(date);
    }
  });
}

function pickMaxValidOrderKey(orderKeys: readonly string[]): string | null {
  let maxKey: string | null = null;
  for (const key of orderKeys) {
    if (!isValidOrderKey(key)) continue;
    if (maxKey === null || key > maxKey) {
      maxKey = key;
    }
  }
  return maxKey;
}

export function appendLocalVaultDailyNote(params: {
  readonly session: LocalVaultSession;
  readonly date: string;
  readonly contentMarkdown: string;
  readonly defaultSpaceName: string;
}): Promise<DocumentId> {
  const { session, date, contentMarkdown, defaultSpaceName } = params;
  return enqueueDailyAppend(session, date, async () => {
    const existing = await readLocalVaultDailyOutline(session.observedReplicaStore, date);
    const space = existing
      ? null
      : await ensureLocalVaultDefaultSpace(session, defaultSpaceName);
    const documentId = existing?.document.id ?? asDocumentId(`doc_daily_${date}`);
    const nowIso = new Date().toISOString();

    if (!existing && space) {
      await session.writer.upsertDocument({
        id: documentId,
        spaceId: space.id,
        kind: DOCUMENT_KINDS.byKey.Outline,
        title: date,
        dailyDate: date,
        contentMarkdown: "",
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const existingNodeEntities = await session.observedReplicaStore.listEntities(
      CORE_ENTITY_TYPES.byKey.OutlineNode,
      {
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: documentId,
      },
    );
    const orderKeys: string[] = [];
    for (const entity of existingNodeEntities) {
      if (isPlainRecord(entity.data) && typeof entity.data["orderKey"] === "string") {
        orderKeys.push(entity.data["orderKey"]);
      }
    }
    const orderKey = createOrderKeyBetween(pickMaxValidOrderKey(orderKeys), null);
    await session.writer.patchOutlineNodes(documentId, [
      {
        op: "upsert",
        node: {
          id: asOutlineNodeId(nextLocalEntityId("onode")),
          parentNodeId: null,
          orderKey,
          contentMarkdown,
          noteMarkdown: "",
          checked: null,
          collapsed: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      },
    ]);
    return documentId;
  });
}

export async function putLocalVaultCaptureAttachment(params: {
  readonly session: LocalVaultSession;
  readonly attachmentId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly documentId?: string | null | undefined;
}): Promise<string> {
  const record = await params.session.blobs.putBlob({
    attachmentId: params.attachmentId,
    documentId: params.documentId ?? null,
    filename: params.filename,
    mimeType: params.mimeType,
    bytes: params.bytes,
  });
  return record.attachmentId;
}

async function readNativeMediaBytes(asset: NativeMediaAsset): Promise<Uint8Array> {
  if (asset.byteSize > MAX_CAPTURE_MEDIA_BYTES) {
    throw new CaptureMediaTooLargeError(asset.byteSize);
  }
  if (asset.data instanceof Uint8Array) {
    if (asset.data.byteLength > MAX_CAPTURE_MEDIA_BYTES) {
      throw new CaptureMediaTooLargeError(asset.data.byteLength);
    }
    return asset.data;
  }
  if (asset.data instanceof Blob) {
    const buffer = await asset.data.arrayBuffer();
    if (buffer.byteLength > MAX_CAPTURE_MEDIA_BYTES) {
      throw new CaptureMediaTooLargeError(buffer.byteLength);
    }
    return new Uint8Array(buffer);
  }
  const fs = await import("expo-file-system");
  const file = new fs.File(asset.uri);
  const bytes = await file.bytes();
  if (bytes.byteLength > MAX_CAPTURE_MEDIA_BYTES) {
    throw new CaptureMediaTooLargeError(bytes.byteLength);
  }
  return bytes;
}

function formatMediaFailureToastMessage(
  kind: "photo" | "file",
  err: unknown,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  const baseKey =
    kind === "photo" ? "mobile.capture.mediaPhotoFailed" : "mobile.capture.mediaFileFailed";
  if (err instanceof CaptureMediaTooLargeError) {
    return `${t(baseKey)} (>${MAX_CAPTURE_MEDIA_MB} MB)`;
  }
  return t(baseKey);
}

export async function pickLocalVaultMediaAttachment(params: {
  readonly kind: "photo" | "file";
  readonly adapter: CapturePhotoAdapter | CaptureFileAdapter;
  readonly session: LocalVaultSession;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<PhotoCaptureResult> {
  if (!params.adapter.isAvailable) {
    params.showToast({
      message: params.t("mobile.capture.mediaUnavailable"),
      tone: "warning",
    });
    return { ok: false, cancelled: false };
  }
  let asset: NativeMediaAsset | null = null;
  try {
    asset =
      params.kind === "photo"
        ? await (params.adapter as CapturePhotoAdapter).pickPhoto()
        : await (params.adapter as CaptureFileAdapter).pickFile();
    if (!asset) return { ok: false, cancelled: true };
    const bytes = await readNativeMediaBytes(asset);
    const attachmentId = asAttachmentId(nextLocalEntityId("att"));
    await putLocalVaultCaptureAttachment({
      session: params.session,
      attachmentId,
      filename: asset.filename,
      mimeType: asset.mimeType,
      bytes,
      documentId: null,
    });
    const downloadUrl = `local-att://${attachmentId}`;
    const markdown = formatCaptureMediaMarkdown(asset.filename, asset.mimeType, downloadUrl);
    return {
      ok: true,
      markdown,
      attachment: {
        attachmentId,
        filename: asset.filename,
        mimeType: asset.mimeType,
        downloadUrl,
      },
    };
  } catch (err) {
    if (!(err instanceof CaptureMediaTooLargeError)) {
      console.warn("[local-vault-capture] Failed importing media attachment:", err);
    }
    params.showToast({
      message: formatMediaFailureToastMessage(params.kind, err, params.t),
      tone: "error",
    });
    return { ok: false, cancelled: false };
  } finally {
    if (asset?.cleanup) {
      try {
        await asset.cleanup();
      } catch (cleanupErr) {
        ignoreExpectedError(cleanupErr, "cleanup_best_effort");
      }
    }
  }
}

async function bindLocalVaultPendingAttachments(
  session: LocalVaultSession,
  entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">,
  entityId: string | undefined,
  pendingAttachments: readonly CaptureUploadedAttachment[] | undefined,
): Promise<void> {
  if (!entityId || !pendingAttachments || pendingAttachments.length === 0) return;
  for (const attachment of pendingAttachments) {
    await session.blobs.bindBlobToEntity(attachment.attachmentId, entityType, entityId);
  }
}

export async function runLocalVaultCaptureSubmit(params: {
  readonly session: LocalVaultSession;
  readonly form: CaptureFormState;
  readonly cleanContent: string;
  readonly tags: readonly string[];
  readonly selectedSpaceId: SpaceId | undefined;
  readonly pendingAttachments?: readonly CaptureUploadedAttachment[] | undefined;
  readonly hapticsEnabled: boolean;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<CaptureSubmitOutcome> {
  const {
    session,
    form,
    cleanContent,
    tags,
    selectedSpaceId,
    hapticsEnabled,
    showToast,
    t,
  } = params;

  const defaultSpaceName = t("mobile.localVault.defaultSpaceName");
  const defaultSpace = selectedSpaceId
    ? { id: selectedSpaceId }
    : await ensureLocalVaultDefaultSpace(session, defaultSpaceName);
  const nowIso = new Date().toISOString();

  if (form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Task) {
    const taskId = asTaskId(nextLocalEntityId("tsk"));
    const trimmedTitle = form.title.trim();
    const title = trimmedTitle || cleanContent.split("\n")[0]?.trim() || cleanContent;
    const descriptionMarkdown = trimmedTitle ? cleanContent : "";
    const existingTasks = await readLocalVaultTasks(session.observedReplicaStore, {
      spaceId: defaultSpace.id,
      includeCompleted: true,
    });
    const orderKey = createOrderKeyBetween(
      pickMaxValidOrderKey(existingTasks.map((task) => task.orderKey)),
      null,
    );
    await session.writer.upsertTask({
      id: taskId,
      spaceId: defaultSpace.id,
      title,
      descriptionMarkdown,
      tags,
      statusId: "todo",
      priority: "none",
      orderKey,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await bindLocalVaultPendingAttachments(session, "task", taskId, params.pendingAttachments);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.capture.createdTaskToast"), tone: "success" });
    return { done: true, taskId };
  }

  if (
    form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Article ||
    form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Outline
  ) {
    const kind = resolveCaptureDocumentKind(form.mode);
    const documentId = asDocumentId(nextLocalEntityId("doc"));
    const trimmedUrl = form.url.trim();
    const safeUrl = isStrictHttpUrl(trimmedUrl) ? trimmedUrl : null;
    const title = form.title.trim() || cleanContent.split("\n")[0]?.trim() || t("document.untitledPlaceholder");
    await session.writer.upsertDocument({
      id: documentId,
      spaceId: defaultSpace.id,
      kind,
      title,
      contentMarkdown: kind === DOCUMENT_KINDS.byKey.Article ? cleanContent : "",
      sourceUrl: safeUrl,
      tags,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    if (kind === DOCUMENT_KINDS.byKey.Outline) {
      const lines = cleanContent
        .split("\n")
        .map((line) => line.replace(/^[-*]\s+/, "").trim())
        .filter((line) => line.length > 0);
      await session.writer.patchOutlineNodes(
        documentId,
        lines.map((line, index) => ({
          op: "upsert" as const,
          node: {
            id: asOutlineNodeId(nextLocalEntityId("onode")),
            parentNodeId: null,
            orderKey: `a${String(index).padStart(4, "0")}`,
            contentMarkdown: line,
            noteMarkdown: "",
            checked: null,
            collapsed: false,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        })),
      );
    }
    await bindLocalVaultPendingAttachments(session, "document", documentId, params.pendingAttachments);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({
      message: t(
        kind === DOCUMENT_KINDS.byKey.Article
          ? "mobile.capture.createdArticleToast"
          : "mobile.capture.createdOutlineToast",
      ),
      tone: "success",
    });
    return { done: true, documentId };
  }

  if (form.target === MOBILE_CAPTURE_TARGETS.byKey.Daily) {
    const today = todayLocalDateString();
    const dailyDocId = await appendLocalVaultDailyNote({
      session,
      date: today,
      contentMarkdown: cleanContent,
      defaultSpaceName,
    });
    await bindLocalVaultPendingAttachments(session, "document", dailyDocId, params.pendingAttachments);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.capture.savedDailyToast"), tone: "success" });
    return { done: true, bindDocumentId: dailyDocId };
  }

  const documentId = asDocumentId(nextLocalEntityId("doc"));
  const trimmedUrl = form.url.trim();
  const safeUrl = isStrictHttpUrl(trimmedUrl) ? trimmedUrl : null;
  const title = form.title.trim() || cleanContent.split("\n")[0]?.trim() || t("document.untitledPlaceholder");
  await session.writer.upsertDocument({
    id: documentId,
    spaceId: defaultSpace.id,
    kind: DOCUMENT_KINDS.byKey.Article,
    title,
    contentMarkdown: cleanContent,
    sourceUrl: safeUrl,
    tags,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  await bindLocalVaultPendingAttachments(session, "document", documentId, params.pendingAttachments);
  void triggerOutcomeHaptic(hapticsEnabled, "success");
  showToast({ message: t("mobile.capture.savedInboxToast"), tone: "success" });
  return { done: true, bindDocumentId: documentId };
}

export function useLocalVaultCaptureBridge(params: {
  readonly localVaultSession: LocalVaultSession | null;
  readonly isLocalOnly: boolean;
  readonly remoteSpaces: readonly Space[];
}) {
  const { localVaultSession, isLocalOnly, remoteSpaces } = params;
  const localSpacesReader = useCallback(
    (replica: LocalVaultSession["observedReplicaStore"]) =>
      readLocalVaultSpaces(replica, { includeArchived: false }),
    [],
  );
  const localSpaces = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly,
    localSpacesReader,
    [],
    "capture-spaces",
  );
  const visibleSpaces = useMemo(
    () => selectActiveSpaces(isLocalOnly ? localSpaces.data : remoteSpaces),
    [isLocalOnly, localSpaces.data, remoteSpaces],
  );
  return { visibleSpaces };
}

export async function handleLocalVaultCaptureSubmit(params: {
  readonly session: LocalVaultSession | null;
  readonly form: CaptureFormState;
  readonly tagsRaw: string;
  readonly selectedSpaceId: SpaceId | null;
  readonly pendingAttachments?: readonly CaptureUploadedAttachment[] | undefined;
  readonly clipUrlMode: boolean;
  readonly hapticsEnabled: boolean;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly onOpenConnect: () => void;
  readonly onGuardClip: (capability: string, opts: { readonly t: ReturnType<typeof useInkadeTranslation>["t"]; readonly onOpenConnect: () => void }) => boolean;
  readonly onDone: () => void | Promise<void>;
  readonly formatError: (error: unknown) => string;
}): Promise<void> {
  if (params.clipUrlMode) {
    params.onGuardClip("web_clip_ingest", { t: params.t, onOpenConnect: params.onOpenConnect });
    return;
  }
  const cleanLocal = params.form.content.trim();
  const hasTaskTitle =
    params.form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Task &&
    params.form.title.trim().length > 0;
  if ((!cleanLocal && !hasTaskTitle) || !params.session) {
    params.showToast({ message: params.t("mobile.capture.emptyError"), tone: "warning" });
    return;
  }
  let outcome: CaptureSubmitOutcome;
  try {
    outcome = await runLocalVaultCaptureSubmit({
      session: params.session,
      form: params.form,
      cleanContent: cleanLocal,
      tags: params.tagsRaw.split(",").map((s) => s.trim()).filter(Boolean),
      selectedSpaceId: params.selectedSpaceId ?? undefined,
      pendingAttachments: params.pendingAttachments,
      hapticsEnabled: params.hapticsEnabled,
      showToast: params.showToast,
      t: params.t,
    });
  } catch (error) {
    params.showToast({ message: params.formatError(error), tone: "error" });
    return;
  }
  if (outcome.done) {
    await params.onDone();
  }
}
