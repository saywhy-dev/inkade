import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import type { AnyEndpointDescriptor, DescriptorWireResponse } from "@inkade/core/contracts";
import { zValidate } from "./validation.ts";

/**
 * Strips the `/api/v1` mount prefix from an `EndpointDescriptor.path` so modular
 * `register*Routes(router, services)` handlers share the exact same path template as SDK callers.
 */
export function v1Subpath<D extends AnyEndpointDescriptor>(descriptor: D): string {
  const prefix = "/api/v1";
  if (!descriptor.path.startsWith(prefix)) {
    throw new Error(`Expected /api/v1 prefix on endpoint path "${descriptor.path}"`);
  }
  const sub = descriptor.path.slice(prefix.length);
  return sub.length > 0 ? sub : "/";
}

export const validateContractParam = <T extends z.ZodType>(schema: T) => zValidate("param", schema);

export const validateContractQuery = <T extends z.ZodType>(schema: T) => zValidate("query", schema);

export const validateContractJson = <T extends z.ZodType>(
  schema: T,
  options?: { readonly maxBytes?: number | undefined },
) => zValidate("json", schema, options);

/**
 * Type-checks a JSON wire payload against `DescriptorWireResponse<D>` while preserving conditional
 * status codes (`200 | 201`) and headers previously set on `c`.
 */
export function contractJson<D extends AnyEndpointDescriptor>(
  c: Context,
  _descriptor: D,
  payload: DescriptorWireResponse<D>,
  status?: D["statuses"][number] & ContentfulStatusCode,
): Response {
  return status === undefined ? c.json(payload) : c.json(payload, status);
}
