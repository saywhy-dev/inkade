import type { Hono } from "hono";
import {
  contextualRelatedInputSchema,
  semanticSearchInputSchema,
} from "@inkade/core";
import { searchRouteQuerySchema } from "@inkade/core/validators";
import {
  GET_SEARCH_ENDPOINT,
  GET_SEARCH_INDEX_STATUS_ENDPOINT,
  POST_SEARCH_CONTEXTUAL_RELATED_ENDPOINT,
  POST_SEARCH_REINDEX_ENDPOINT,
  POST_SEARCH_SEMANTIC_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeDbKernel } from "@inkade/db";
import { defineCommand } from "../../application/command-contract.ts";
import { annotateHitsWithTrust } from "../../lib/trust.ts";
import type { ServerLogger } from "../../logger.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractQuery,
} from "../contract-route.ts";

/**
 * Search is a read surface: every handler queries typed services directly. Only the admin
 * reindex trigger writes, so only that route enters the command pipeline.
 */
export function registerSearchRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  kernel: Pick<InkadeDbKernel, "proseTree">,
  logger?: ServerLogger,
): void {
  // Workspace-wide reindexing performs OpenAI/Ollama embedding HTTP calls per chunk: it must never
  // hold `BEGIN IMMEDIATE`, so the command owns its own short transactions (`openTx: false`) while
  // the pipeline still records the audited decision and the command label.
  const reindexCommand = defineCommand<
    Record<string, never>,
    undefined,
    Awaited<ReturnType<InkadeServices["semanticSearch"]["reindexWorkspace"]>>
  >({
    kind: "search.reindex",
    auditAction: "reindex_workspace",
    mutating: true,
    mutatesSync: false,
    openTx: false,
    commit: ({ principal }) => services.semanticSearch.reindexWorkspace(principal),
  });

  router.get(
    v1Subpath(GET_SEARCH_ENDPOINT),
    validateContractQuery(GET_SEARCH_ENDPOINT, searchRouteQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const page = await services.search.searchPage(c.get("principal"), {
        q: query.q,
        spaceId: query.spaceId,
        projectId: query.projectId,
        entityType: query.entityType,
        kind: query.kind,
        tag: query.tag,
        allowedTrustTiers: query.allowedTrustTiers,
        cursor: query.cursor,
        limit: query.limit ?? 25,
      });
      const annotated = await annotateHitsWithTrust(
        kernel.proseTree,
        c.get("principal"),
        page.hits,
        logger,
      );
      return contractJson(c, GET_SEARCH_ENDPOINT, {
        ...annotated,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      });
    },
  );

  router.post(
    v1Subpath(POST_SEARCH_SEMANTIC_ENDPOINT),
    validateContractJson(POST_SEARCH_SEMANTIC_ENDPOINT, semanticSearchInputSchema),
    async (c) => {
      const input = c.req.valid("json");
      const result = await services.semanticSearch.hybridSearch(
        c.get("principal"),
        {
          q: input.q,
          spaceId: input.spaceId,
          projectId: input.projectId,
          entityType: input.entityType,
          kind: input.kind,
          tag: input.tag,
          allowedTrustTiers: input.allowedTrustTiers,
          limit: input.limit ?? 20,
          mode: input.mode ?? "hybrid",
        },
        c.get("execCtx"),
      );
      const hits = result.hits.map((hit) => ({
        ...hit,
        documentId: hit.documentId ?? null,
      }));
      const annotated = await annotateHitsWithTrust(
        kernel.proseTree,
        c.get("principal"),
        hits,
        logger,
      );
      return contractJson(c, POST_SEARCH_SEMANTIC_ENDPOINT, { ...result, ...annotated });
    },
  );

  router.post(
    v1Subpath(POST_SEARCH_CONTEXTUAL_RELATED_ENDPOINT),
    validateContractJson(POST_SEARCH_CONTEXTUAL_RELATED_ENDPOINT, contextualRelatedInputSchema),
    async (c) => {
      const result = await services.semanticSearch.findContextualRelated(
        c.get("principal"),
        c.req.valid("json"),
      );
      return contractJson(c, POST_SEARCH_CONTEXTUAL_RELATED_ENDPOINT, result);
    },
  );

  router.get(v1Subpath(GET_SEARCH_INDEX_STATUS_ENDPOINT), async (c) => {
    const status = await services.semanticSearch.getIndexStatus(c.get("principal"));
    return contractJson(c, GET_SEARCH_INDEX_STATUS_ENDPOINT, { status });
  });

  router.post(v1Subpath(POST_SEARCH_REINDEX_ENDPOINT), async (c) => {
    const result = await services.commandPipeline.run(
      reindexCommand,
      c.get("principal"),
      {},
      c.get("execCtx"),
    );
    return contractJson(c, POST_SEARCH_REINDEX_ENDPOINT, result);
  });
}
