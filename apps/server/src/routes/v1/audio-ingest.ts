import type { Hono } from "hono";
import { POST_INGEST_AUDIO_ENDPOINT } from "@inkade/core/contracts";
import {
  audioMultipartMetadataSchema,
  audioTranscribeRouteJsonInputSchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { contractJson, parseContractJsonValue, v1Subpath } from "../contract-route.ts";
import { readMultipartFileOrBase64, safeParseMultipartFields } from "../http-io.ts";

function optionalFormField(fd: FormData, key: string): unknown {
  const val = fd.get(key);
  if (val === null) return undefined;
  if (typeof val !== "string") return val;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function rawOptionalFormField(fd: FormData, key: string): unknown {
  const val = fd.get(key);
  return val === null ? undefined : val;
}

export function registerAudioIngestRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.post(v1Subpath(POST_INGEST_AUDIO_ENDPOINT), async (c) => {
    const principal = c.get("principal");
    const upload = await readMultipartFileOrBase64(c, {
      defaultFilename: "voice-memo.webm",
      defaultMimeType: "audio/webm",
    });

    // Dual-mode route: multipart/form-data validates FormData fields via `audioMultipartMetadataSchema`
    // outside single-branch `validateContractJson`; the JSON branch below binds to the endpoint contract.
    if (upload.kind === "multipart") {
      const fd = upload.formData;
      const meta = safeParseMultipartFields(
        audioMultipartMetadataSchema,
        {
          target: optionalFormField(fd, "target"),
          mode: optionalFormField(fd, "mode"),
          languageHint: optionalFormField(fd, "languageHint"),
          language: optionalFormField(fd, "language"),
          title: optionalFormField(fd, "title"),
          userNotesMarkdown: rawOptionalFormField(fd, "userNotesMarkdown"),
          spaceId: optionalFormField(fd, "spaceId"),
          documentId: optionalFormField(fd, "documentId"),
          targetDocumentId: optionalFormField(fd, "targetDocumentId"),
          dailyDate: optionalFormField(fd, "dailyDate"),
          tags: fd.get("tags"),
          transcriptionModel: optionalFormField(fd, "transcriptionModel"),
          captureSource: optionalFormField(fd, "captureSource"),
          captureOriginUrl: optionalFormField(fd, "captureOriginUrl"),
          captureClient: optionalFormField(fd, "captureClient"),
        },
        "Invalid audio transcription multipart fields",
      );
      const result = await services.ingest.transcribeAudioAndSave(
        principal,
        {
          filename: upload.file.filename,
          mimeType: upload.file.mimeType,
          bytes: upload.file.bytes,
          mode: meta.mode,
          ...(meta.target ? { target: meta.target } : {}),
          ...(meta.languageHint ? { languageHint: meta.languageHint } : {}),
          ...(meta.userNotesMarkdown !== undefined
            ? { userNotesMarkdown: meta.userNotesMarkdown }
            : {}),
          ...(meta.language ? { language: meta.language } : {}),
          ...(meta.title ? { title: meta.title } : {}),
          ...(meta.spaceId ? { spaceId: meta.spaceId } : {}),
          ...(meta.documentId ? { documentId: meta.documentId } : {}),
          ...(meta.targetDocumentId ? { targetDocumentId: meta.targetDocumentId } : {}),
          ...(meta.dailyDate ? { dailyDate: meta.dailyDate } : {}),
          ...(meta.tags ? { tags: meta.tags } : {}),
          ...(meta.transcriptionModel ? { transcriptionModel: meta.transcriptionModel } : {}),
          ...(meta.captureSource ? { captureSource: meta.captureSource } : {}),
          ...(meta.captureOriginUrl ? { captureOriginUrl: meta.captureOriginUrl } : {}),
          ...(meta.captureClient ? { captureClient: meta.captureClient } : {}),
        },
        c.get("execCtx"),
      );
      return contractJson(c, POST_INGEST_AUDIO_ENDPOINT, result, 201);
    }

    const parsed = parseContractJsonValue(
      POST_INGEST_AUDIO_ENDPOINT,
      audioTranscribeRouteJsonInputSchema,
      upload.json,
      "Invalid audio transcription payload",
    );
    const result = await services.ingest.transcribeAudioAndSave(
      principal,
      {
        ...parsed,
        bytes: upload.bytes,
      },
      c.get("execCtx"),
    );
    return contractJson(c, POST_INGEST_AUDIO_ENDPOINT, result, 201);
  });
}
