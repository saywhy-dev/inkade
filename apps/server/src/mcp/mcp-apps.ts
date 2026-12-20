import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  AUDIT_PRINCIPAL_KINDS,
  InkadeError,
  isPlainRecord,
  resolveDocumentDisplayTitle,
  type DocumentId,
} from "@inkade/core";
import type { EmbedTicketManager } from "../auth/embed-ticket.ts";
import { EphemeralTicketStore } from "../lib/ephemeral-ticket-store.ts";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";
import {
  buildMcpAppsCardHtml,
  type BuildMcpAppsCardHtmlOptions,
} from "./mcp-apps-template.ts";
import {
  buildInkadeViewUrls,
  buildMcpAppsUiMeta,
  MCP_APPS_READY_TIMEOUT_MS,
  resolveInkadeViewRoute,
  showInkadeViewInputSchema,
  showInkadeViewInputShape,
} from "./mcp-apps-urls.ts";

export { type BuildMcpAppsCardHtmlOptions };

export const MCP_APPS_UI_EXTENSION = "io.modelcontextprotocol/ui" as const;
const MCP_APP_RESOURCE_MIME_TYPE = "text/html;profile=mcp-app" as const;
export const SHOW_INKADE_VIEW_TOOL_NAME = "show_inkade_view" as const;

function isCapabilityEntryEnabled(value: unknown): boolean {
  if (value === true) return true;
  if (isPlainRecord(value)) {
    return value.enabled !== false;
  }
  return false;
}

/**
 * Detects whether an MCP client advertised support for `io.modelcontextprotocol/ui`
 * in its initialize capabilities (under `experimental`, `extensions`, or top-level).
 */
export function supportsMcpAppsUi(capabilities: unknown): boolean {
  if (!isPlainRecord(capabilities)) {
    return false;
  }
  if (isCapabilityEntryEnabled(capabilities[MCP_APPS_UI_EXTENSION])) {
    return true;
  }
  if (
    isPlainRecord(capabilities.experimental) &&
    isCapabilityEntryEnabled(capabilities.experimental[MCP_APPS_UI_EXTENSION])
  ) {
    return true;
  }
  if (
    isPlainRecord(capabilities.extensions) &&
    isCapabilityEntryEnabled(capabilities.extensions[MCP_APPS_UI_EXTENSION])
  ) {
    return true;
  }
  return false;
}



export interface McpAppCardEntry {
  readonly cardId: string;
  readonly uri: string;
  readonly html: string;
  readonly meta: Record<string, unknown>;
  readonly principalKey: string;
}

const DEFAULT_MAX_CARDS = 500;
const DEFAULT_CARD_TTL_MS = 5 * 60_000;

export class McpAppsCardStore {
  private readonly cards: EphemeralTicketStore<McpAppCardEntry>;

  constructor(options?: { readonly maxCards?: number; readonly ttlMs?: number }) {
    this.cards = new EphemeralTicketStore<McpAppCardEntry>({
      maxEntries: Math.max(1, options?.maxCards ?? DEFAULT_MAX_CARDS),
      ttlMs: Math.max(1_000, options?.ttlMs ?? DEFAULT_CARD_TTL_MS),
      pruneThrottleMs: 0,
    });
  }

  save(entry: McpAppCardEntry): McpAppCardEntry {
    this.cards.set(entry.cardId, entry);
    return entry;
  }

  get(cardId: string, principalKey: string): McpAppCardEntry | null {
    const entry = this.cards.get(cardId);
    if (!entry || entry.principalKey !== principalKey) {
      return null;
    }
    return entry;
  }
}

export function principalKeyOf(principal: Principal): string {
  return principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token
    ? `tok:${principal.workspaceId}:${principal.tokenId}`
    : `usr:${principal.workspaceId}:${principal.userId}`;
}

export interface RegisterMcpAppsOptions {
  readonly server: McpServer;
  readonly principal: Principal;
  readonly services: InkadeServices;
  readonly embedTickets: EmbedTicketManager;
  readonly baseUrl: string;
  readonly cardStore: McpAppsCardStore;
  readonly wrapToolError: (error: unknown) => {
    readonly isError: true;
    readonly content: { readonly type: "text"; readonly text: string }[];
  };
}

/**
 * Registers `show_inkade_view` tool and `ui://inkade/view/{cardId}` resource template
 * exclusively for MCP clients that advertise `io.modelcontextprotocol/ui`.
 */
export function registerMcpAppsExtension(options: RegisterMcpAppsOptions): void {
  const { server, principal, services, embedTickets, baseUrl, cardStore, wrapToolError } = options;
  const principalKey = principalKeyOf(principal);

  server.registerResource(
    "inkade-view-card",
    new ResourceTemplate("ui://inkade/view/{cardId}", {
      list: undefined,
    }),
    {
      title: "Inkade Interactive View Card",
      description: "MCP Apps inline HTML card embedding a scoped Inkade view.",
      mimeType: MCP_APP_RESOURCE_MIME_TYPE,
      _meta: buildMcpAppsUiMeta({ baseUrl }),
    },
    (uri, variables) => {
      const rawCardId = variables.cardId;
      const cardId = Array.isArray(rawCardId) ? rawCardId[0] : rawCardId;
      if (!cardId) {
        throw new InkadeError("NOT_FOUND", "Missing MCP App card id");
      }
      const card = cardStore.get(cardId, principalKey);
      if (!card) {
        throw new InkadeError("NOT_FOUND", `MCP App card "${cardId}" not found or expired`);
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: MCP_APP_RESOURCE_MIME_TYPE,
            text: card.html,
            _meta: card.meta,
          },
        ],
      };
    },
  );

  server.registerTool(
    SHOW_INKADE_VIEW_TOOL_NAME,
    {
      description:
        "Render an inline interactive Inkade view card (Daily, Document, Tasks, Diff, or Inbox) with a single-use 60s embedTicket for MCP Apps UI hosts.",
      inputSchema: showInkadeViewInputShape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: buildMcpAppsUiMeta({ baseUrl }),
    },
    async (args) => {
      try {
        const parsed = showInkadeViewInputSchema.parse(args);
        const resolved = resolveInkadeViewRoute(parsed);

        let cardTitle = resolved.label;
        if (parsed.target === "document" || parsed.target === "diff") {
          const doc = await services.document.getDocument(
            principal,
            parsed.documentId as DocumentId,
          );
          const resolvedTitle = resolveDocumentDisplayTitle(doc);
          cardTitle =
            parsed.target === "diff" ? `${resolvedTitle} — Revision Diff` : resolvedTitle;
        }

        const issued = await embedTickets.issueTicket(principal);
        const urls = buildInkadeViewUrls({
          baseUrl,
          routePath: resolved.routePath,
          queryParams: resolved.queryParams,
          embedTicket: issued.ticket,
        });

        const cardId = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
        const resourceUri = `ui://inkade/view/${cardId}`;
        const meta = buildMcpAppsUiMeta({
          baseUrl,
          resourceUri,
          embedUrl: urls.embedUrl,
          browserUrl: urls.browserUrl,
          target: parsed.target,
          expiresAt: issued.expiresAt,
          embedSessionId: issued.embedSessionId,
        });

        const html = buildMcpAppsCardHtml({
          title: cardTitle,
          target: parsed.target,
          embedUrl: urls.embedUrl,
          browserUrl: urls.browserUrl,
          expectedOrigin: urls.expectedOrigin,
          expiresAt: issued.expiresAt,
          readyTimeoutMs: MCP_APPS_READY_TIMEOUT_MS,
        });

        cardStore.save({
          cardId,
          uri: resourceUri,
          html,
          meta,
          principalKey,
        });

        return {
          _meta: meta,
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  ok: true,
                  target: parsed.target,
                  title: cardTitle,
                  routePath: resolved.routePath,
                  resourceUri,
                  embedUrl: urls.embedUrl,
                  browserUrl: urls.browserUrl,
                  ttlSeconds: issued.ttlSeconds,
                  expiresAt: issued.expiresAt,
                  embedSessionId: issued.embedSessionId,
                },
                null,
                2,
              ),
            },
            {
              type: "resource" as const,
              resource: {
                uri: resourceUri,
                mimeType: MCP_APP_RESOURCE_MIME_TYPE,
                text: html,
                _meta: meta,
              },
            },
          ],
        };
      } catch (error) {
        // intentional-fallback: convert the tool error into a structured MCP error response
        return wrapToolError(error);
      }
    },
  );
}
