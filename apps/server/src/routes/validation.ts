import { zValidator as honoZValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import type { z } from "zod";
import { InkadeError } from "@inkade/core";
import {
  DEFAULT_JSON_BODY_MAX_BYTES,
  readRequestTextWithLimit,
} from "./http-body-limit.ts";

const JSON_MEDIA_TYPE_REGEX = /^application\/([\w.-]+\+)?json$/i;

export function zValidate<
  T extends z.ZodType,
  Target extends keyof ValidationTargets,
>(target: Target, schema: T, options?: { readonly maxBytes?: number | undefined }) {
  const validator = honoZValidator(target, schema, (result) => {
    if (!result.success) {
      throw new InkadeError("VALIDATION_ERROR", "Request validation failed", {
        target: result.target,
        issues: result.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
          code: issue.code,
        })),
      });
    }
  });
  if (target !== "json") return validator;

  const maxBytes = options?.maxBytes ?? DEFAULT_JSON_BODY_MAX_BYTES;
  const limitedValidator: typeof validator = async (c, next) => {
    const contentType = c.req.header("content-type") ?? "";
    const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (JSON_MEDIA_TYPE_REGEX.test(mediaType)) {
      // Read the raw stream under a hard byte budget *before* Hono's JSON validator buffers it.
      const text = await readRequestTextWithLimit(c.req.raw, maxBytes);
      if (c.req.method !== "GET" && c.req.method !== "HEAD") {
        c.req.raw = new Request(c.req.raw.url, {
          method: c.req.raw.method,
          headers: c.req.raw.headers,
          body: text,
          // Preserve the transport disconnect signal for downstream SSE routes (/ask, /ai/rewrite/stream).
          signal: c.req.raw.signal,
        });
      }
    }
    await validator(c, next);
  };
  return limitedValidator;
}
