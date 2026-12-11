import { z } from "zod";
import { ID_PREFIXES, highlightIdSchema, threadBindingIdSchema } from "../../ids.ts";
import {
  DOCUMENT_KINDS,
  HIGHLIGHT_ANCHOR_KINDS,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_STATUSES,
  documentKindSchema,
  highlightAnchorKindSchema,
  highlightColorSchema,
} from "../../types/index.ts";
import { mcpDocumentRefSchema, mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition } from "../tool-builder.ts";
import { mcpResponseFormatSchema } from "../toolsets.ts";

const HIGHLIGHT_COLORS_LABEL = HIGHLIGHT_COLORS.map((c) => `'${c}'`).join("|");
const HIGHLIGHT_STATUSES_LABEL = ["'all'", ...HIGHLIGHT_STATUSES.map((s) => `'${s}'`)].join("|");
const DOCUMENT_KINDS_LABEL = DOCUMENT_KINDS.map((k) => `'${k}'`).join("|");

export const HIGHLIGHTS_MCP_TOOL_DEFINITIONS = {
  list_highlights: defineToolDefinition({
    mcpName: "list_highlights",
    title: "List Highlights & Threads",
    toolset: "highlights",
    description:
      "List W3C highlights for one document or across workspace; set `includeComments: true` to include comment threads.",
    whenToUse: "Read highlights, marginalia notes, and open/resolved comment threads.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema.optional(),
      spaceId: mcpSpaceRefSchema.optional(),
      tag: z.string().trim().min(1).max(120).optional().describe("Tag filter (no '#')."),
      color: highlightColorSchema.optional().describe(`${HIGHLIGHT_COLORS_LABEL}.`),
      status: z.enum(["all", ...HIGHLIGHT_STATUSES]).default("all").describe(`${HIGHLIGHT_STATUSES_LABEL}.`),
      kind: documentKindSchema.optional().describe(`${DOCUMENT_KINDS_LABEL}.`),
      query: z.string().trim().max(300).optional().describe("Quote/note substring filter."),
      includeComments: z
        .boolean()
        .default(false)
        .describe("Include comment threads/replies for `documentId`."),
      limit: z.number().int().min(1).max(200).default(50).describe("Page size (1–200; default 50)."),
      offset: z.number().int().min(0).max(50000).default(0).describe("Offset (0-based)."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      highlights: z.array(mcpGenericRecordSchema),
      threads: z.array(mcpGenericRecordSchema).optional(),
      total: z.number().optional(),
      hasMore: z.boolean().optional(),
    },
  }),

  create_highlight: defineToolDefinition({
    mcpName: "create_highlight",
    title: "Create Highlight",
    toolset: "highlights",
    description: "Create a persistent W3C highlight and optional note on an authorized document.",
    whenToUse: "Annotate a verbatim quote in an article or clip.",
    requiredPermission: "append",
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema,
      anchorKind: highlightAnchorKindSchema
        .default("quote")
        .describe(
          `Anchor kind (${HIGHLIGHT_ANCHOR_KINDS.map((k) => `'${k}'`).join("|")}); 'document' attaches a doc-level marginalia discussion without quoting.`,
        ),
      quote: z
        .string()
        .max(4000)
        .default("")
        .describe("Exact verbatim quote (required when anchorKind is 'quote')."),
      prefixContext: z.string().max(1000).default("").describe("Text before quote."),
      suffixContext: z.string().max(1000).default("").describe("Text after quote."),
      color: highlightColorSchema.default("amber").describe(`${HIGHLIGHT_COLORS_LABEL}.`),
      noteMarkdown: z
        .string()
        .max(10000)
        .default("")
        .describe("Marginalia Markdown note (required when anchorKind is 'document')."),
      bindingId: threadBindingIdSchema
        .nullable()
        .optional()
        .describe(`Linked ADE binding ID (${ID_PREFIXES.threadBinding}_*).`),
    },
    refineInput: (schema) =>
      schema.superRefine((data, ctx) => {
        if (data.anchorKind === "quote" && data.quote.trim().length < 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["quote"],
            message: "Quote is required when anchorKind is 'quote'",
          });
        }
        if (data.anchorKind === "document" && data.noteMarkdown.trim().length < 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["noteMarkdown"],
            message: "noteMarkdown is required when anchorKind is 'document'",
          });
        }
      }),
    outputShape: {
      highlight: mcpGenericRecordSchema,
    },
  }),

  reply_comment_thread: defineToolDefinition({
    mcpName: "reply_comment_thread",
    title: "Reply Comment Thread",
    toolset: "highlights",
    description: "Post an agent reply to a highlight comment thread, optionally resolving it.",
    whenToUse: "Answer human marginalia feedback after inspecting or patching the doc.",
    requiredPermission: "append",
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      highlightId: highlightIdSchema.describe(`Highlight ID (${ID_PREFIXES.highlight}_*).`),
      bodyMarkdown: z.string().trim().min(1).max(10000).describe("Reply Markdown."),
      resolve: z.boolean().optional().describe("Resolve thread after replying."),
    },
    outputShape: {
      comment: mcpGenericRecordSchema.optional(),
      highlight: mcpGenericRecordSchema.optional(),
      resolved: z.boolean().optional(),
    },
  }),
} as const;
