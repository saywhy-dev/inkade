import {
  AUDIO_LANGUAGE_HINTS,
  AUDIO_TRANSCRIBE_MODES,
  AUDIO_TRANSCRIBE_TARGETS,
  containsCjk,
  DOCUMENT_KINDS,
  InkadeError,
  todayLocalDateString,
  validateControlledCaptureSourceMetaRecord,
  type AudioTranscribeMode,
  type AudioTranscribeResult,
  type AudioTranscribeTarget,
  type DocumentId,
  type SpaceId,
  AI_REWRITE_ACTIONS,
  ASSET_KINDS,
  CORE_ENTITY_TYPES,
  OBJECT_BLOB_ROLES,
} from "@inkade/core";
import { createExecutionContext, type ExecutionContext } from "../../application/execution-context.ts";
import { normalizeAttachmentFilename } from "../../lib/internal-asset-urls.ts";
import type { Principal } from "../../types.ts";
import { assertScope, getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  buildTransparentVoiceMarkdown,
  extractSuggestedActionItems,
  requestWhisperTranscript,
} from "./audio-whisper.ts";
import { createAudioIngestCommand } from "./commands.ts";
import {
  MAX_AUDIO_BYTES,
  resolveDefaultCaptureSpaceId,
  type IngestServiceRuntimeDeps,
  type TranscribeAudioInput,
} from "./types.ts";

async function resolveAudioTargetWriteAccess(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  target: AudioTranscribeTarget,
  effectiveDocumentId: DocumentId | undefined,
  requestedSpaceId: SpaceId | undefined,
  dailyDate: string,
  hasExplicitDailyDate: boolean,
): Promise<SpaceId | undefined> {
  if (
    target === AUDIO_TRANSCRIBE_TARGETS.byKey.Daily ||
    (target === AUDIO_TRANSCRIBE_TARGETS.byKey.Transcript && hasExplicitDailyDate && !requestedSpaceId)
  ) {
    await deps.outlineService.assertDailyWriteAccess(principal, dailyDate);
    return undefined;
  }
  if (target === AUDIO_TRANSCRIBE_TARGETS.byKey.Document && effectiveDocumentId) {
    const doc = await deps.kernel.proseTree.getDocumentById(
      principal.workspaceId,
      effectiveDocumentId,
    );
    if (!doc || doc.trashedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Document "${effectiveDocumentId}" not found`);
    }
    const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
    assertScope(
      principal.scope,
      doc.kind === DOCUMENT_KINDS.byKey.Outline ? "append" : "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entitySubtype: doc.kind,
        spaceId: doc.spaceId,
        tags: doc.tags,
        trustTier: doc.trustTier,
      },
      allSpaces,
    );
    return undefined;
  }
  return resolveDefaultCaptureSpaceId(deps, principal, requestedSpaceId);
}

interface NormalizedAudioTranscribeRequest {
  readonly effectiveDocumentId: DocumentId | undefined;
  readonly effectiveMode: AudioTranscribeMode;
  readonly target: AudioTranscribeTarget;
  readonly dailyDate: string;
  readonly resolvedLanguage: string | undefined;
}

function normalizeAudioTranscribeRequest(
  input: TranscribeAudioInput,
): NormalizedAudioTranscribeRequest {
  const effectiveDocumentId = input.targetDocumentId ?? input.documentId;
  const effectiveMode: AudioTranscribeMode = input.mode ?? "raw_only";
  const target: AudioTranscribeTarget = input.target ?? (effectiveDocumentId ? "document" : "clip");
  const dailyDate = input.dailyDate ?? todayLocalDateString();
  const resolvedLanguage =
    input.language?.trim() ||
    (input.languageHint === AUDIO_LANGUAGE_HINTS.byKey.Zh ? "zh" : input.languageHint === AUDIO_LANGUAGE_HINTS.byKey.En ? "en" : undefined);
  return { effectiveDocumentId, effectiveMode, target, dailyDate, resolvedLanguage };
}

async function mergeVoiceTranscriptWithAi(params: {
  readonly deps: IngestServiceRuntimeDeps;
  readonly principal: Principal;
  readonly input: TranscribeAudioInput;
  readonly effectiveDocumentId: DocumentId | undefined;
  readonly effectiveMode: AudioTranscribeMode;
  readonly aiEnabled: boolean;
  readonly transcript: string;
  readonly userNotes: string;
  readonly isZh: boolean;
}): Promise<string | undefined> {
  const {
    deps,
    principal,
    input,
    effectiveDocumentId,
    effectiveMode,
    aiEnabled,
    transcript,
    userNotes,
    isZh,
  } = params;
  const aiRewriteService = deps.aiRewriteService;
  if (effectiveMode !== AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes || !aiRewriteService || !aiEnabled) {
    return undefined;
  }
  try {
    const mergePrompt = [
      "Merge the voice transcript into clean, structured Markdown notes.",
      userNotes
        ? "CRITICAL: Preserve the user's shorthand skeleton, section order, and personal phrasing intact. Only expand and enrich points with concrete details from the transcript without fabricating facts."
        : "Organize the transcript into clear headings and bullet points strictly grounded in what was spoken.",
      "Do NOT include the raw full transcript (it will be appended inside a collapsible block automatically).",
      "Return ONLY the merged Markdown body.",
      "",
      `Voice transcript:\n${transcript}`,
    ].join("\n");
    const prepared = await aiRewriteService.prepareRewrite(principal, {
      ...(effectiveDocumentId ? { documentId: effectiveDocumentId } : {}),
      action: AI_REWRITE_ACTIONS.byKey.Custom,
      docTitle: input.title,
      selectedText: userNotes || transcript,
      prompt: mergePrompt,
      targetLanguage: isZh ? "zh-CN" : "en-US",
    });
    let collected = "";
    for await (const evt of aiRewriteService.streamPreparedRewrite(prepared)) {
      if (evt.type === "done") collected = evt.fullText;
    }
    return collected.trim() || undefined;
  } catch (err) {
    console.warn("Voice memo AI merge failed, falling back to skeleton + transcript:", err);
    return undefined;
  }
}

function resolveVoiceNoteDocumentTitle(
  inputTitle: string | undefined,
  transcript: string,
  today: string,
): string {
  return (
    inputTitle?.trim() ||
    transcript.split(/[。！？.!?\r\n]/)[0]?.trim().slice(0, 80) ||
    `Voice Note (${today})`
  );
}

function validateAudioInputAndCaptureMeta(input: TranscribeAudioInput) {
  if (input.bytes.byteLength === 0) {
    throw new InkadeError("VALIDATION_ERROR", "Audio payload is empty");
  }
  if (input.bytes.byteLength > MAX_AUDIO_BYTES) {
    throw new InkadeError("VALIDATION_ERROR", `Audio exceeds maximum ${MAX_AUDIO_BYTES} bytes`);
  }
  const hasCaptureFields =
    input.captureSource !== undefined ||
    input.captureOriginUrl !== undefined ||
    input.captureClient !== undefined;
  if (!hasCaptureFields) return null;
  const captureCheck = validateControlledCaptureSourceMetaRecord({
    ...(input.captureSource !== undefined ? { captureSource: input.captureSource } : {}),
    ...(input.captureOriginUrl !== undefined ? { captureOriginUrl: input.captureOriginUrl } : {}),
    ...(input.captureClient !== undefined ? { captureClient: input.captureClient } : {}),
  });
  if (!captureCheck.ok) {
    throw new InkadeError("VALIDATION_ERROR", captureCheck.message, { field: captureCheck.field });
  }
  return captureCheck.metadata;
}

function pickOptionalAudioCaptureFields(
  metadata: ReturnType<typeof validateAudioInputAndCaptureMeta>,
) {
  if (!metadata) return {};
  return {
    captureSource: metadata.captureSource,
    ...(metadata.captureOriginUrl !== undefined
      ? { captureOriginUrl: metadata.captureOriginUrl }
      : {}),
    ...(metadata.captureClient !== undefined ? { captureClient: metadata.captureClient } : {}),
  };
}

export async function transcribeAudioAndSaveOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  input: TranscribeAudioInput,
  ctx?: ExecutionContext,
): Promise<AudioTranscribeResult> {
  const normalizedCapture = validateAudioInputAndCaptureMeta(input);

  const { effectiveDocumentId, effectiveMode, target, dailyDate, resolvedLanguage } =
    normalizeAudioTranscribeRequest(input);

  // Authorize the write target BEFORE any outbound URL/DNS validation or Whisper request, so an
  // out-of-scope token fails closed with 403 instead of triggering resolver lookups.
  const captureSpaceId = await resolveAudioTargetWriteAccess(
    deps,
    principal,
    target,
    effectiveDocumentId,
    input.spaceId,
    dailyDate,
    Boolean(input.dailyDate),
  );

  const cleanFilename = normalizeAttachmentFilename(input.filename, "voice-memo.webm");
  const { transcript, detectedLanguage, duration, aiEnabled } = await requestWhisperTranscript({
    deps,
    principal,
    cleanFilename,
    input,
    resolvedLanguage,
  });

  const uploadRes = await deps.attachmentService.uploadAttachment(principal, {
    ...(effectiveDocumentId
      ? { bindTarget: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: effectiveDocumentId, role: OBJECT_BLOB_ROLES.byKey.Inline } }
      : {}),
    filename: cleanFilename,
    mimeType: input.mimeType || "audio/webm",
    bytes: input.bytes,
  });

  // Bounded, lock-free audio derivative persistence (metadata + transcript when available).
  await deps.blobProcessors!.processBlob({
    workspaceId: principal.workspaceId,
    blobId: uploadRes.attachment.id,
    mimeType: input.mimeType || "audio/webm",
    bytes: input.bytes,
    principal,
    audioTranscript: transcript,
    metadata: {
      ...(typeof detectedLanguage === "string" ? { language: detectedLanguage } : {}),
      ...(typeof duration === "number" ? { durationSec: duration } : {}),
    },
  });

  const userNotes = (input.userNotesMarkdown ?? "").trim();
  const isZh =
    input.languageHint === AUDIO_LANGUAGE_HINTS.byKey.Zh ||
    input.languageHint === AUDIO_LANGUAGE_HINTS.byKey.ZhEn ||
    containsCjk(`${transcript} ${userNotes}`);
  const suggestedActionItems = extractSuggestedActionItems(transcript);
  const mergedNotesMarkdown = await mergeVoiceTranscriptWithAi({
    deps,
    principal,
    input,
    effectiveDocumentId,
    effectiveMode,
    aiEnabled,
    transcript,
    userNotes,
    isZh,
  });

  const audioLinkMd = `[${cleanFilename}](${uploadRes.downloadUrl})`;
  const formattedBody = buildTransparentVoiceMarkdown({
    mode: effectiveMode,
    userNotesMarkdown: userNotes,
    transcript,
    audioLinkMd,
    mergedNotesMarkdown,
    isZh,
  });
  const resolvedDetectedLanguage =
    typeof detectedLanguage === "string" ? detectedLanguage : (resolvedLanguage ?? null);
  if (target === AUDIO_TRANSCRIBE_TARGETS.byKey.Transcript) {
    // Keep the uploaded attachment in draft lifecycle (no document_assets row with null companion)
    // so orphan GC can reclaim it cleanly if the composer draft is discarded.
    return {
      text: transcript,
      language: resolvedDetectedLanguage,
      durationSec: typeof duration === "number" ? duration : null,
      attachmentId: uploadRes.attachment.id,
      assetId: null,
      mode: effectiveMode,
      formattedMarkdown: formattedBody,
      downloadUrl: uploadRes.downloadUrl,
      ...(suggestedActionItems.length > 0 ? { suggestedActionItems } : {}),
      document: null,
      node: null,
    };
  }
  const asset = await deps.kernel.blob.createDocumentAsset(principal.workspaceId, {
    attachmentId: uploadRes.attachment.id,
    companionDocumentId: effectiveDocumentId ?? null,
    assetKind: ASSET_KINDS.byKey.Audio,
    pageCount: 0,
  });
  const today = todayLocalDateString();
  const nodeMarkdown = `${mergedNotesMarkdown || transcript} (${audioLinkMd})`;
  const documentTitle = resolveVoiceNoteDocumentTitle(input.title, transcript, today);
  const targetSpaceId =
    target === AUDIO_TRANSCRIBE_TARGETS.byKey.Daily ||
    (target === AUDIO_TRANSCRIBE_TARGETS.byKey.Document && effectiveDocumentId)
      ? undefined
      : captureSpaceId;

  const output = await deps.commandPipeline.run(
    createAudioIngestCommand(deps),
    principal,
    {
      target,
      mode: effectiveMode,
      ...(effectiveDocumentId !== undefined ? { documentId: effectiveDocumentId } : {}),
      dailyDate,
      nodeMarkdown,
      bodyMarkdown: formattedBody,
      documentTitle,
      documentKind: effectiveMode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes ? "article" : "clip",
      ...(targetSpaceId !== undefined ? { spaceId: targetSpaceId } : {}),
      tags: [...new Set(["voice", ...(input.tags ?? [])])],
      userNotesPresent: userNotes.length > 0,
      attachmentId: uploadRes.attachment.id,
      assetId: asset.id,
      assetCompanionDocumentId: asset.companionDocumentId,
      language:
        typeof detectedLanguage === "string" ? detectedLanguage : (resolvedLanguage ?? null),
      ...pickOptionalAudioCaptureFields(normalizedCapture),
    },
    createExecutionContext({
      transport: ctx?.transport ?? "system",
      commandTransport: ctx?.commandTransport ?? "system",
      ...(ctx?.bridgeContext !== undefined ? { bridgeContext: ctx.bridgeContext } : {}),
    }),
  );

  return {
    text: transcript,
    language: typeof detectedLanguage === "string" ? detectedLanguage : (resolvedLanguage ?? null),
    durationSec: typeof duration === "number" ? duration : null,
    attachmentId: uploadRes.attachment.id,
    assetId: asset.id,
    mode: effectiveMode,
    ...(suggestedActionItems.length > 0 ? { suggestedActionItems } : {}),
    ...(output.batchId ? { batchId: output.batchId } : {}),
    document: output.document,
    node: output.node,
  };
}
