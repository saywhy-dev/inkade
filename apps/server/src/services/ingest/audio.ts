import {
  containsCjk,
  createId,
  ID_PREFIXES,
  InkadeError,
  todayLocalDateString,
  type AudioTranscribeMode,
  type AudioTranscribeResult,
  type AudioTranscribeTarget,
  type AuditBatchId,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import { createExecutionContext, type ExecutionContext } from "../../application/execution-context.ts";
import { normalizeAttachmentFilename } from "../../lib/internal-asset-urls.ts";
import type { Principal } from "../../types.ts";
import {
  buildTransparentVoiceMarkdown,
  extractSuggestedActionItems,
  requestWhisperTranscript,
} from "./audio-whisper.ts";
import {
  MAX_AUDIO_BYTES,
  resolveDefaultCaptureSpaceId,
  type IngestServiceRuntimeDeps,
  type TranscribeAudioInput,
} from "./types.ts";

export async function transcribeAudioAndSaveOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  input: TranscribeAudioInput,
  ctx?: ExecutionContext,
): Promise<AudioTranscribeResult> {
  if (input.bytes.byteLength === 0) {
    throw new InkadeError("VALIDATION_ERROR", "Audio payload is empty");
  }
  if (input.bytes.byteLength > MAX_AUDIO_BYTES) {
    throw new InkadeError("VALIDATION_ERROR", `Audio exceeds maximum ${MAX_AUDIO_BYTES} bytes`);
  }

  const effectiveDocumentId = input.targetDocumentId ?? input.documentId;
  const effectiveMode: AudioTranscribeMode = input.mode ?? "raw_only";
  const resolvedLanguage =
    input.language?.trim() ||
    (input.languageHint === "zh" ? "zh" : input.languageHint === "en" ? "en" : undefined);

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
      ? { bindTarget: { entityType: "document", entityId: effectiveDocumentId, role: "inline" } }
      : {}),
    filename: cleanFilename,
    mimeType: input.mimeType || "audio/webm",
    bytes: input.bytes,
  });
  const asset = await deps.attachmentRepo.createDocumentAsset(principal.workspaceId, {
    attachmentId: uploadRes.attachment.id,
    companionDocumentId: effectiveDocumentId ?? null,
    assetKind: "audio",
    pageCount: 0,
  });

  const userNotes = (input.userNotesMarkdown ?? "").trim();
  const isZh =
    input.languageHint === "zh" ||
    input.languageHint === "zh-en" ||
    containsCjk(`${transcript} ${userNotes}`);
  const suggestedActionItems = extractSuggestedActionItems(transcript);

  let mergedNotesMarkdown: string | undefined;
  if (effectiveMode === "merge_notes" && deps.aiRewriteService && aiEnabled) {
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
      const prepared = await deps.aiRewriteService.prepareRewrite(principal, {
        ...(effectiveDocumentId ? { documentId: effectiveDocumentId } : {}),
        action: "custom",
        docTitle: input.title,
        selectedText: userNotes || transcript,
        prompt: mergePrompt,
        targetLanguage: isZh ? "zh-CN" : "en-US",
      });
      let collected = "";
      for await (const evt of deps.aiRewriteService.streamPreparedRewrite(prepared)) {
        if (evt.type === "done") collected = evt.fullText;
      }
      if (collected.trim()) mergedNotesMarkdown = collected.trim();
    } catch (err) {
      console.warn("Voice memo AI merge failed, falling back to skeleton + transcript:", err);
    }
  }

  const target: AudioTranscribeTarget = input.target ?? (effectiveDocumentId ? "document" : "clip");
  const audioLinkMd = `[${cleanFilename}](${uploadRes.downloadUrl})`;
  const formattedBody = buildTransparentVoiceMarkdown({
    mode: effectiveMode,
    userNotesMarkdown: userNotes,
    transcript,
    audioLinkMd,
    mergedNotesMarkdown,
    isZh,
  });
  let savedDoc: DocumentRecord | null = null;
  let createdNode: OutlineNode | null = null;
  let batchId: AuditBatchId | undefined;

  if (target === "daily") {
    const daily = await deps.outlineService.getOrCreateDailyOutline(
      principal,
      input.dailyDate ?? todayLocalDateString(),
    );
    createdNode = await deps.outlineService.createNode(
      principal,
      {
        documentId: daily.document.id,
        parentNodeId: null,
        contentMarkdown: `${mergedNotesMarkdown || transcript} (${audioLinkMd})`,
        checked: null,
        collapsed: false,
      },
      ctx,
    );
    savedDoc = daily.document;
  } else if (target === "document" && effectiveDocumentId) {
    const doc = await deps.documentRepo.getDocumentById(principal.workspaceId, effectiveDocumentId);
    if (!doc || doc.trashedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Document "${effectiveDocumentId}" not found`);
    }
    if (doc.kind === "outline") {
      createdNode = await deps.outlineService.createNode(
        principal,
        {
          documentId: doc.id,
          parentNodeId: null,
          contentMarkdown: `${mergedNotesMarkdown || transcript} (${audioLinkMd})`,
          checked: null,
          collapsed: false,
        },
        ctx,
      );
      savedDoc = doc;
    } else {
      batchId = createId(ID_PREFIXES.auditBatch);
      const existingBody = doc.contentMarkdown.trimEnd();
      const nextMd =
        effectiveMode === "merge_notes" && userNotes
          ? formattedBody
          : existingBody
            ? `${existingBody}\n\n${formattedBody}`
            : formattedBody;
      savedDoc = await deps.documentService.updateDocument(
        principal,
        doc.id,
        {
          contentMarkdown: nextMd,
          changeSummary:
            effectiveMode === "merge_notes"
              ? "Merged voice recording with shorthand notes"
              : "Appended voice transcription",
        },
        createExecutionContext({
          transport: ctx?.transport ?? "rest",
          batchId,
          executionMode: ctx?.executionMode,
          bridgeContext: ctx?.bridgeContext,
        }),
      );
    }
  } else {
    const targetSpaceId = await resolveDefaultCaptureSpaceId(deps, principal, input.spaceId);
    const docTitle =
      input.title?.trim() ||
      transcript.split(/[。！？.!?\r\n]/)[0]?.trim().slice(0, 80) ||
      `Voice Note (${new Date().toISOString().slice(0, 10)})`;
    savedDoc = await deps.documentService.createDocument(
      principal,
      {
        spaceId: targetSpaceId,
        kind: effectiveMode === "merge_notes" ? "article" : "clip",
        title: docTitle,
        contentMarkdown: formattedBody,
        tags: [...new Set(["voice", ...(input.tags ?? [])])],
        sourceMeta: {
          ingestChannel: "audio",
          attachmentId: uploadRes.attachment.id,
          assetId: asset.id,
          mode: effectiveMode,
          language: typeof detectedLanguage === "string" ? detectedLanguage : (resolvedLanguage ?? null),
        },
      },
      ctx,
    );
  }

  if (savedDoc && asset.companionDocumentId !== savedDoc.id) {
    await deps.attachmentRepo.updateDocumentAsset(principal.workspaceId, asset.id, {
      companionDocumentId: savedDoc.id,
    });
  }

  return {
    text: transcript,
    language: typeof detectedLanguage === "string" ? detectedLanguage : (resolvedLanguage ?? null),
    durationSec: typeof duration === "number" ? duration : null,
    attachmentId: uploadRes.attachment.id,
    assetId: asset.id,
    mode: effectiveMode,
    ...(suggestedActionItems.length > 0 ? { suggestedActionItems } : {}),
    ...(batchId ? { batchId } : {}),
    document: savedDoc,
    node: createdNode,
  };
}
