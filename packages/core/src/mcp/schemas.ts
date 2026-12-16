import { z } from "zod";
import { ID_PREFIXES } from "../ids.ts";
import { documentKindSchema } from "../types/common.ts";

/**
 * Semantic Space reference: accepts an opaque Space ID (`spc_*`), a Space slug
 * (`research`), or a slash path (`research/01-board`).
 */
export const mcpSpaceRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .describe(`Space ID (${ID_PREFIXES.space}_*), slug, or slash path (e.g. 'research/01-board').`);

/**
 * Semantic Document reference: accepts an opaque Document ID (`doc_*`) or
 * `spaceSlug/docSlug` (or bare `docSlug` when unique in scope).
 */
export const mcpDocumentRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .describe(`Document ID (${ID_PREFIXES.document}_*) or 'spaceSlug/docSlug'.`);

export const mcpGenericRecordSchema = z.record(z.string(), z.unknown());

/**
 * Root object builder for MCP 2025/2026 `outputSchema` / `structuredContent`.
 * Keeps schemas compact on the wire while enforcing structural keys and allowing
 * optional piggybacked `_inkadeWakeMessages` for bridge-connected sessions.
 */
export function mcpOutputObject<TShape extends z.ZodRawShape>(shape: TShape) {
  return z.looseObject(shape);
}

export const mcpSpaceOutputSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  slug: z.string(),
  path: z.string(),
  name: z.string(),
  sortOrder: z.number(),
  archivedAt: z.string().nullable(),
  defaultKind: documentKindSchema.optional(),
  icon: z.string().optional(),
  color: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

export const mcpDocumentReceiptOutputSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  kind: documentKindSchema,
  title: z.string(),
  slug: z.string(),
  version: z.number(),
  tags: z.array(z.string()),
  pinned: z.boolean(),
  updatedAt: z.string(),
  uri: z.string(),
  dailyDate: z.string().nullable().optional(),
  sourceUrl: z.string().optional(),
  properties: mcpGenericRecordSchema.nullable().optional(),
  trashedAt: z.string().nullable().optional(),
  contentMarkdown: z.string().optional(),
});

export const mcpDocumentSummaryOutputSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  kind: documentKindSchema,
  title: z.string(),
  slug: z.string(),
  version: z.number(),
  tags: z.array(z.string()),
  pinned: z.boolean(),
  excerpt: z.string(),
  updatedAt: z.string(),
  uri: z.string(),
  dailyDate: z.string().nullable().optional(),
  sourceUrl: z.string().optional(),
  properties: mcpGenericRecordSchema.nullable().optional(),
  lastEditedByType: z.string().optional(),
  unreadAgentUpdate: z.boolean().optional(),
  createdAt: z.string().optional(),
  trashedAt: z.string().nullable().optional(),
  trustTier: z.string().optional(),
});

export const mcpDocumentReadOutputSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  kind: documentKindSchema,
  title: z.string(),
  slug: z.string(),
  version: z.number(),
  tags: z.array(z.string()),
  pinned: z.boolean(),
  contentMarkdown: z.string(),
  updatedAt: z.string(),
  uri: z.string(),
  headings: z
    .array(z.object({ level: z.number(), text: z.string(), slug: z.string() }))
    .optional(),
  truncated: z.boolean().optional(),
  totalChars: z.number().optional(),
  returnedChars: z.number().optional(),
  truncationHint: z.string().optional(),
  dailyDate: z.string().nullable().optional(),
  sourceUrl: z.string().optional(),
  properties: mcpGenericRecordSchema.nullable().optional(),
  createdAt: z.string().optional(),
  trashedAt: z.string().nullable().optional(),
  lastEditedByType: z.string().optional(),
  unreadAgentUpdate: z.boolean().optional(),
  sourceMeta: mcpGenericRecordSchema.nullable().optional(),
  triage: mcpGenericRecordSchema.optional(),
  excerpt: z.string().optional(),
});
