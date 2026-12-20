import type { Hono } from "hono";
import {
  InkadeError,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_BLOB_MAX_CHUNKS,
  syncBlobChunkParamsSchema,
  syncChecksumsRequestSchema,
  syncOversizeEntityParamsSchema,
  syncPullRequestSchema,
  syncPushRequestSchema,
} from "@inkade/core";
import {
  GET_SYNC_OVERSIZE_ENTITY_ENDPOINT,
  POST_SYNC_BLOB_CHUNK_ENDPOINT,
  POST_SYNC_CHECKSUMS_ENDPOINT,
  POST_SYNC_PULL_ENDPOINT,
  POST_SYNC_PUSH_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeServices } from "../../services/index.ts";
import {
  assertNonEmptyWritePrincipal,
  resolvePrincipalActorKey,
} from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  parseContractJsonValue,
  v1Subpath,
  validateContractJson,
  validateContractParam,
} from "../contract-route.ts";
import {
  DEFAULT_JSON_BODY_MAX_BYTES,
  readRequestBytesWithLimit,
} from "../http-body-limit.ts";
import { parseJsonBodyOrThrow } from "../http-io.ts";

export function registerSyncRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.post(
    v1Subpath(POST_SYNC_PUSH_ENDPOINT),
    async (c) => {
      // Stream under the 3 MiB HTTP cap and let `pushRaw` measure compact JSON on the raw parsed
      // value so Zod defaults/trimming/stripping cannot misclassify boundary or extra-field bodies.
      const rawBody = await parseJsonBodyOrThrow<unknown>(c.req.raw, DEFAULT_JSON_BODY_MAX_BYTES);
      parseContractJsonValue(POST_SYNC_PUSH_ENDPOINT, syncPushRequestSchema, rawBody);
      const result = await services.syncPush.pushRaw(c.get("principal"), rawBody);
      return contractJson(c, POST_SYNC_PUSH_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_SYNC_PULL_ENDPOINT),
    validateContractJson(POST_SYNC_PULL_ENDPOINT, syncPullRequestSchema),
    async (c) => {
      const result = await services.syncPull.pull(c.get("principal"), c.req.valid("json"));
      return contractJson(c, POST_SYNC_PULL_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_SYNC_CHECKSUMS_ENDPOINT),
    validateContractJson(POST_SYNC_CHECKSUMS_ENDPOINT, syncChecksumsRequestSchema),
    async (c) => {
      const result = await services.syncChecksums.computeChecksums(
        c.get("principal"),
        c.req.valid("json"),
      );
      return contractJson(c, POST_SYNC_CHECKSUMS_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_SYNC_BLOB_CHUNK_ENDPOINT),
    validateContractParam(POST_SYNC_BLOB_CHUNK_ENDPOINT, syncBlobChunkParamsSchema),
    async (c) => {
      const principal = c.get("principal");
      assertNonEmptyWritePrincipal(principal, "upload sync blob chunks");

      const { sha256: rawSha256, index } = c.req.valid("param");
      const sha256 = rawSha256.toLowerCase();
      const rawTotal =
        c.req.query("totalChunks") ?? c.req.header("x-inkade-total-chunks") ?? "1";
      const totalChunks = Number.parseInt(rawTotal, 10);
      if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > SYNC_BLOB_MAX_CHUNKS) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid totalChunks parameter");
      }

      // Stream with a hard byte budget: declared Content-Length and chunked overflow share the
      // same error path so `app.onError` always emits `Connection: close` on early aborts.
      // buffered past the chunk limit before `putChunk` validates it.
      const bytes = await readRequestBytesWithLimit(c.req.raw, SYNC_BLOB_CHUNK_MAX_BYTES);
      const result = await services.syncBlobStore.putChunk(
        {
          workspaceId: principal.workspaceId,
          actorKey: resolvePrincipalActorKey(principal),
          sha256,
        },
        index,
        totalChunks,
        bytes,
      );
      return contractJson(
        c,
        POST_SYNC_BLOB_CHUNK_ENDPOINT,
        result,
        result.complete ? 201 : 200,
      );
    },
  );

  router.get(
    v1Subpath(GET_SYNC_OVERSIZE_ENTITY_ENDPOINT),
    validateContractParam(GET_SYNC_OVERSIZE_ENTITY_ENDPOINT, syncOversizeEntityParamsSchema),
    async (c) => {
      const { entityType, entityId } = c.req.valid("param");
      const result = await services.syncPull.getOversizeEntity(
        c.get("principal"),
        entityType,
        entityId,
      );
      c.header("X-Inkade-Content-Sha256", result.contentSha256);
      c.header("Cache-Control", "no-store");
      return contractJson(c, GET_SYNC_OVERSIZE_ENTITY_ENDPOINT, result);
    },
  );
}
