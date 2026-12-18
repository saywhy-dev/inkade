import type { Hono } from "hono";
import { InkadeError } from "@inkade/core";
import { POST_INGEST_AUDIO_ENDPOINT } from "@inkade/core/contracts";
import {
  audioMultipartMetadataSchema,
  audioTranscribeRouteJsonInputSchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { contractJson, parseContractJsonValue, v1Subpath } from "../contract-route.ts";
import { multipartTagsFieldSchema, readMultipartFileOrBase64 } from "../http-io.ts";

function nonEmptyFormString(fd: FormData, key: string): string | undefined {
  const val = fd.get(key);
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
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
      const metaParsed = audioMultipartMetadataSchema.safeParse({
        target: nonEmptyFormString(fd, "target"),
        mode: nonEmptyFormString(fd, "mode"),
        languageHint: nonEmptyFormString(fd, "languageHint"),
        language: nonEmptyFormString(fd, "language"),
        title: nonEmptyFormString(fd, "title"),
        userNotesMarkdown:
          typeof fd.get("userNotesMarkdown") === "string"
            ? (fd.get("userNotesMarkdown") as string)
            : undefined,
        spaceId: nonEmptyFormString(fd, "spaceId"),
        documentId: nonEmptyFormString(fd, "documentId"),
        targetDocumentId: nonEmptyFormString(fd, "targetDocumentId"),
        dailyDate: nonEmptyFormString(fd, "dailyDate"),
        transcriptionModel: nonEmptyFormString(fd, "transcriptionModel"),
        captureSource: nonEmptyFormString(fd, "captureSource"),
        captureOriginUrl: nonEmptyFormString(fd, "captureOriginUrl"),
        captureClient: nonEmptyFormString(fd, "captureClient"),
      });
      if (!metaParsed.success) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid audio transcription multipart fields", {
          issues: metaParsed.error.issues,
        });
      }
      const tags = multipartTagsFieldSchema.parse(fd.get("tags"));
      const meta = metaParsed.data;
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
          ...(tags ? { tags } : {}),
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
