import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { todayLocalDateString } from "@inkade/core";

/**
 * Registers reusable workflow MCP Prompts so hosts and agents can invoke standardized
 * multi-step Inkade playbooks without re-prompting rules from scratch.
 */
export function registerInkadeMcpPrompts(server: McpServer): void {
  server.registerPrompt(
    "sync_research_round",
    {
      title: "Sync Research Round to Inkade",
      description:
        "Idempotently ensure target research Space path, inspect Space Schema, upsert master overview and round summary docs, and return a verification summary.",
      argsSchema: {
        spacePath: z
          .string()
          .optional()
          .describe("Slash-delimited target Space path (e.g. 'research/03-latest-rounds')."),
        roundLabel: z
          .string()
          .optional()
          .describe("Round identifier or title (e.g. 'r74-workflow-audit')."),
        summary: z
          .string()
          .optional()
          .describe("Optional high-signal takeaways to include in the sync."),
      },
    },
    ({ spacePath, roundLabel, summary }) => {
      const targetPath = spacePath?.trim() || "research";
      const round = roundLabel?.trim() || "latest-round";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Sync research round "${round}" into Inkade Space path "${targetPath}":`,
                "1. Call `ensure_space_path` once with the target path segments to guarantee the Space hierarchy exists.",
                "2. Call `get_space_schema` on the leaf Space to inspect typed properties (score, tier, status, verdict) and select options.",
                "3. Call `upsert_document` with a stable `slug` for the round conclusion and any updated handbooks/overview (or `patch_document_section` for surgical edits to existing long docs).",
                "4. Keep raw JSON/scrape dumps out of Inkade — sync only high-signal decisions, structured properties, and actionable manuals.",
                summary ? `Key takeaways to reflect:\n${summary}` : "",
              ]
                .filter(Boolean)
                .join("\n"),
            },
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "daily_triage_and_plan",
    {
      title: "Daily Outline Triage & Plan",
      description:
        "Review today's Daily outline and open tasks, organize priorities, and append structured plan items without overwriting existing bullets.",
      argsSchema: {
        date: z
          .string()
          .optional()
          .describe("Target date in YYYY-MM-DD format (defaults to today)."),
      },
    },
    ({ date }) => {
      const targetDate = date?.trim() || todayLocalDateString();
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Prepare the Daily triage & plan for ${targetDate}:`,
                `1. Call \`get_daily_outline({ date: "${targetDate}" })\` to inspect existing bullets and node IDs.`,
                "2. Call `list_tasks({ status: \"open\", limit: 50 })` to check overdue, scheduled, and high-priority items.",
                "3. Use `append_outline_node` or `batch_mutate_outline` (never overwrite the full document) to organize today's top priorities and reschedule stale tasks via `upsert_task`.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "review_document_marginalia",
    {
      title: "Review Document Highlights & Marginalia",
      description:
        "Inspect a document and its open highlight comment threads, apply targeted section patches, and reply/resolve addressed threads.",
      argsSchema: {
        documentId: z
          .string()
          .describe("Target document ID (`doc_*`) or `spaceSlug/docSlug`."),
      },
    },
    ({ documentId }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Review open marginalia on document "${documentId}":`,
              `1. Call \`get_document({ documentId: "${documentId}" })\` to inspect current version and headings.`,
              `2. Call \`list_highlights({ documentId: "${documentId}", status: "open", includeComments: true })\` to read every open quote and comment thread.`,
              "3. Apply surgical edits via `patch_document_section` with `expectedVersion` and a clear `changeSummary`.",
              "4. Reply to each addressed thread with `reply_comment_thread({ highlightId, bodyMarkdown, resolve: true })`.",
            ].join("\n"),
          },
        },
      ],
    }),
  );
}
