import { z } from "zod";
import { documentIdSchema } from "../ids.ts";

export const bindAttachmentDocumentInputSchema = z.object({
  documentId: documentIdSchema,
});
export type BindAttachmentDocumentInput = z.infer<typeof bindAttachmentDocumentInputSchema>;
