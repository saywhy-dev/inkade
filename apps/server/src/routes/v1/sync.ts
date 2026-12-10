import type { Hono } from "hono";
import {
  InkadeError,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  syncBlobChunkParamsSchema,
  syncChecksumsRequestSchema,
  syncOversizeEntityParamsSchema,
  syncPullRequestSchema,
  syncPushRequestSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import {
  assertNonEmptyWritePrincipal,
  resolvePrincipalActorKey,
} from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { readRequestBytesWithLimit } from "../http-body-limit.ts";
import { zValidate } from "../validation.ts";

export function registerSyncRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.post("/sync/push", zValidate("json", syncPushRequestSchema), async (c) => {
    const result = await services.syncPush.push(c.get("principal"), c.req.valid("json"));
    return c.json(result);
  });

  router.post("/sync/pull", zValidate("json", syncPullRequestSchema), async (c) => {
    const result = await services.syncPull.pull(c.get("principal"), c.req.valid("json"));
    return c.json(result);
  });

  router.post("/sync/checksums", zValidate("json", syncChecksumsRequestSchema), async (c) => {
    const result = await services.syncChecksums.computeChecksums(
      c.get("principal"),
      c.req.valid("json"),
    );
    return c.json(result);
  });

  router.post(
    "/sync/blobs/:sha256/chunks/:index",
    zValidate("param", syncBlobChunkParamsSchema),
    async (c) => {
      const principal = c.get("principal");
      assertNonEmptyWritePrincipal(principal, "upload sync blob chunks");

      const { sha256, index } = c.req.valid("param");
      const rawTotal =
        c.req.query("totalChunks") ?? c.req.header("x-inkade-total-chunks") ?? "1";
      const totalChunks = Number.parseInt(rawTotal, 10);
      if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 4096) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid totalChunks parameter");
      }

      const contentLengthHeader = c.req.header("content-length");
      if (contentLengthHeader) {
        const declared = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(declared) && declared > SYNC_BLOB_CHUNK_MAX_BYTES) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            `Chunk exceeds maximum size of ${SYNC_BLOB_CHUNK_MAX_BYTES} bytes`,
          );
        }
      }

      // Stream with a hard byte budget: a chunked request without Content-Length must not be
      // buffered past the chunk limit before `putChunk` validates it.
      const bytes = await readRequestBytesWithLimit(c.req.raw, SYNC_BLOB_CHUNK_MAX_BYTES);
      const result = await services.syncBlobStore.putChunk(
        principal.workspaceId,
        sha256,
        index,
        totalChunks,
        bytes,
        { principalKey: resolvePrincipalActorKey(principal) },
      );
      return c.json(result, result.complete ? 201 : 200);
    },
  );

  router.get(
    "/sync/entities/:entityType/:entityId",
    zValidate("param", syncOversizeEntityParamsSchema),
    async (c) => {
      const { entityType, entityId } = c.req.valid("param");
      const result = await services.syncPull.getOversizeEntity(
        c.get("principal"),
        entityType,
        entityId,
      );
      c.header("X-Inkade-Content-Sha256", result.contentSha256);
      c.header("Cache-Control", "no-store");
      return c.json(result);
    },
  );
}
