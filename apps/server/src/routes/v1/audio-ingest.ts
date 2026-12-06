import type { Hono } from "hono";
import { z } from "zod";
import { audioTranscribeJsonInputSchema, InkadeError } from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { readMultipartFileOrBase64 } from "../http-io.ts";
import { multipartTagsFieldSchema } from "./schemas.ts";

const audioMultipartMetadataSchema = z.object({
  target: audioTranscribeJsonInputSchema.shape.target.optional(),
  mode: audioTranscribeJsonInputSchema.shape.mode,
  languageHint: audioTranscribeJsonInputSchema.shape.languageHint,
  language: audioTranscribeJsonInputSchema.shape.language,
  title: audioTranscribeJsonInputSchema.shape.title,
  userNotesMarkdown: audioTranscribeJsonInputSchema.shape.userNotesMarkdown,
  spaceId: audioTranscribeJsonInputSchema.shape.spaceId,
  documentId: audioTranscribeJsonInputSchema.shape.documentId,
  targetDocumentId: audioTranscribeJsonInputSchema.shape.targetDocumentId,
  dailyDate: audioTranscribeJsonInputSchema.shape.dailyDate,
  transcriptionModel: audioTranscribeJsonInputSchema.shape.transcriptionModel,
});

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
  router.post("/ingest/audio", async (c) => {
    const principal = c.get("principal");
    const upload = await readMultipartFileOrBase64(c, {
      defaultFilename: "voice-memo.webm",
      defaultMimeType: "audio/webm",
    });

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
        },
        c.get("execCtx"),
      );
      return c.json(result, 201);
    }

    const parsed = audioTranscribeJsonInputSchema.safeParse(upload.json);
    if (!parsed.success) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid audio transcription payload", {
        issues: parsed.error.issues,
      });
    }
    const result = await services.ingest.transcribeAudioAndSave(
      principal,
      {
        ...parsed.data,
        bytes: upload.bytes,
      },
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });
}
