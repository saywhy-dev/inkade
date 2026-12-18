import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { InkadeError } from "@inkade/core";
import type {
  AnyEndpointDescriptor,
  DescriptorBody,
  DescriptorParams,
  DescriptorQuery,
  DescriptorWireResponse,
} from "@inkade/core/contracts";
import { DEFAULT_JSON_BODY_MAX_BYTES } from "./http-body-limit.ts";
import { parseOptionalJsonBody } from "./http-io.ts";
import { zValidate } from "./validation.ts";

type Primitive = string | number | boolean | bigint | symbol | null | undefined;

/**
 * Recursively normalizes `readonly T[]` tuples/arrays to mutable equivalents while preserving
 * primitives, branded string IDs, functions, binary objects, `Record<string, unknown>`, and unions.
 */
export type DeepMutableArrays<T, Depth extends readonly unknown[] = []> = 0 extends 1 & T
  ? T
  : unknown extends T
    ? T
    : [T] extends [never]
      ? never
      : Depth["length"] extends 10
        ? T
        : T extends Primitive
          ? T
          : T extends (...args: never[]) => unknown
            ? T
            : T extends Blob | Uint8Array | ArrayBuffer | Date | RegExp
              ? T
              : T extends readonly (infer E)[]
                ? number extends T["length"]
                  ? DeepMutableArrays<E, [...Depth, 1]>[]
                  : { -readonly [K in keyof T]: DeepMutableArrays<T[K], [...Depth, 1]> }
                : T extends object
                  ? { [K in keyof T]: DeepMutableArrays<T[K], [...Depth, 1]> }
                  : T;

/** Requires two object boundaries to share the exact same key set (zero missing or extra keys). */
export type ExactKeys<A, B> = [Exclude<keyof A, keyof B>] extends [never]
  ? [Exclude<keyof B, keyof A>] extends [never]
    ? true
    : false
  : false;

interface ContractMismatch<Reason extends string> {
  readonly __inkadeContractMismatch: Reason;
}

type IsObjectBoundary<T> = 0 extends 1 & T
  ? false
  : unknown extends T
    ? false
    : [T] extends [never]
      ? false
      : T extends object
        ? true
        : false;

type ValidParamValue<Expected, Actual> = 0 extends 1 & Actual
  ? false
  : unknown extends Actual
    ? false
    : string extends Expected
      ? Actual extends string | number
        ? true
        : false
      : Actual extends Expected
        ? true
        : false;

type ParamValuesCompatible<P, Out> = false extends {
  [K in keyof P & keyof Out]: ValidParamValue<P[K], Out[K]>;
}[keyof P & keyof Out]
  ? false
  : true;

/** Compile-time binding constraint ensuring a Zod param schema matches `DescriptorParams<D>`. */
export type ContractParamSchema<D, S extends z.ZodType> =
  IsObjectBoundary<z.output<S>> extends false
    ? ContractMismatch<"Param schema output must be an object">
    : ExactKeys<DescriptorParams<D>, z.output<S>> extends false
      ? ContractMismatch<"Param schema keys do not match descriptor params">
      : ParamValuesCompatible<DescriptorParams<D>, z.output<S>> extends false
        ? ContractMismatch<"Param schema value types do not match descriptor params">
        : z.ZodType;

type ValidQueryValue<Expected, Actual> = 0 extends 1 & Actual
  ? false
  : unknown extends Actual
    ? unknown extends Expected
      ? true
      : false
    : Exclude<DeepMutableArrays<Expected>, undefined | null> extends Exclude<
          DeepMutableArrays<Actual>,
          undefined | null
        >
      ? true
      : false;

type QueryValuesCompatible<Q, Out> = false extends {
  [K in keyof Q & keyof Out]: ValidQueryValue<Q[K], Out[K]>;
}[keyof Q & keyof Out]
  ? false
  : true;

/** Compile-time binding constraint ensuring a Zod query schema matches `DescriptorQuery<D>` via `z.output<S>`. */
export type ContractQuerySchema<D, S extends z.ZodType> =
  IsObjectBoundary<z.output<S>> extends false
    ? ContractMismatch<"Query schema output must be an object">
    : ExactKeys<DescriptorQuery<D>, z.output<S>> extends false
      ? ContractMismatch<"Query schema keys do not match descriptor query">
      : QueryValuesCompatible<DescriptorQuery<D>, z.output<S>> extends false
        ? ContractMismatch<"Query schema value types do not match descriptor query">
        : z.ZodType;

type JsonPreprocessValuesCompatible<B, I, O> = false extends {
  [K in keyof B & keyof I & keyof O]: unknown extends I[K]
    ? 0 extends 1 & O[K]
      ? false
      : unknown extends O[K]
        ? unknown extends B[K]
          ? true
          : false
        : Exclude<DeepMutableArrays<B[K]>, undefined | null> extends Exclude<
              DeepMutableArrays<O[K]>,
              undefined | null
            >
          ? true
          : false
    : true;
}[keyof B & keyof I & keyof O]
  ? false
  : true;

/**
 * Compile-time binding constraint ensuring a Zod JSON body schema accepts every valid
 * `DescriptorBody<D>` payload and catches preprocess/coerce output drift.
 */
export type ContractJsonSchema<D, S extends z.ZodType> =
  [NonNullable<DescriptorBody<D>>] extends [never]
    ? ContractMismatch<"Endpoint descriptor has no JSON request body">
    : IsObjectBoundary<NonNullable<z.input<S>>> extends false
      ? ContractMismatch<"JSON schema input must be an object">
      : ExactKeys<NonNullable<DescriptorBody<D>>, NonNullable<z.input<S>>> extends false
        ? ContractMismatch<"JSON schema keys do not match descriptor body">
        : DeepMutableArrays<NonNullable<DescriptorBody<D>>> extends DeepMutableArrays<
              NonNullable<z.input<S>>
            >
          ? JsonPreprocessValuesCompatible<
              NonNullable<DescriptorBody<D>>,
              NonNullable<z.input<S>>,
              NonNullable<z.output<S>>
            > extends true
            ? z.ZodType
            : ContractMismatch<"JSON schema preprocess/coerce field types do not match descriptor body">
          : ContractMismatch<"JSON schema input types do not accept descriptor body">;

interface JsonValidationOptions {
  readonly maxBytes?: number | undefined;
}

function isZodSchema(value: unknown): value is z.ZodType {
  return (
    typeof value === "object" &&
    value !== null &&
    "safeParse" in value &&
    typeof (value as { readonly safeParse?: unknown }).safeParse === "function"
  );
}

function parseJsonContractSchema<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  message = "Request validation failed",
): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new InkadeError("VALIDATION_ERROR", message, {
      target: "json",
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
        code: issue.code,
      })),
    });
  }
  return parsed.data;
}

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

export function validateContractParam<
  D extends AnyEndpointDescriptor,
  S extends z.ZodType,
>(
  descriptor: D,
  schema: S & NoInfer<ContractParamSchema<D, S>>,
): ReturnType<typeof zValidate<S, "param">>;
// Temporary 1-arg overload while Slice B/C migrate in C2/C3; removed in C3.
export function validateContractParam<S extends z.ZodType>(
  schema: S,
): ReturnType<typeof zValidate<S, "param">>;
export function validateContractParam(
  descriptorOrSchema: AnyEndpointDescriptor | z.ZodType,
  maybeSchema?: z.ZodType,
) {
  if (isZodSchema(descriptorOrSchema)) {
    return zValidate("param", descriptorOrSchema);
  }
  if (!maybeSchema || !isZodSchema(maybeSchema)) {
    throw new Error("Expected Zod schema as second argument to validateContractParam");
  }
  return zValidate("param", maybeSchema);
}

export function validateContractQuery<
  D extends AnyEndpointDescriptor,
  S extends z.ZodType,
>(
  descriptor: D,
  schema: S & NoInfer<ContractQuerySchema<D, S>>,
): ReturnType<typeof zValidate<S, "query">>;
// Temporary 1-arg overload while Slice B/C migrate in C2/C3; removed in C3.
export function validateContractQuery<S extends z.ZodType>(
  schema: S,
): ReturnType<typeof zValidate<S, "query">>;
export function validateContractQuery(
  descriptorOrSchema: AnyEndpointDescriptor | z.ZodType,
  maybeSchema?: z.ZodType,
) {
  if (isZodSchema(descriptorOrSchema)) {
    return zValidate("query", descriptorOrSchema);
  }
  if (!maybeSchema || !isZodSchema(maybeSchema)) {
    throw new Error("Expected Zod schema as second argument to validateContractQuery");
  }
  return zValidate("query", maybeSchema);
}

export function validateContractJson<
  D extends AnyEndpointDescriptor,
  S extends z.ZodType,
>(
  descriptor: D,
  schema: S & NoInfer<ContractJsonSchema<D, S>>,
  options?: JsonValidationOptions,
): ReturnType<typeof zValidate<S, "json">>;
// Temporary 1-arg overload while Slice B/C migrate in C2/C3; removed in C3.
export function validateContractJson<S extends z.ZodType>(
  schema: S,
  options?: JsonValidationOptions,
): ReturnType<typeof zValidate<S, "json">>;
export function validateContractJson(
  descriptorOrSchema: AnyEndpointDescriptor | z.ZodType,
  schemaOrOptions?: z.ZodType | JsonValidationOptions,
  maybeOptions?: JsonValidationOptions,
) {
  if (isZodSchema(descriptorOrSchema)) {
    const options =
      schemaOrOptions !== undefined && !isZodSchema(schemaOrOptions)
        ? schemaOrOptions
        : undefined;
    return zValidate("json", descriptorOrSchema, options);
  }
  if (!schemaOrOptions || !isZodSchema(schemaOrOptions)) {
    throw new Error("Expected Zod schema as second argument to validateContractJson");
  }
  return zValidate("json", schemaOrOptions, maybeOptions);
}

/**
 * Parses and validates an optional JSON body (empty body -> `{}`) under the 3 MiB streaming byte
 * cap while binding the Zod schema to `DescriptorBody<D>` at compile time.
 */
export async function parseContractOptionalJson<
  D extends AnyEndpointDescriptor,
  S extends z.ZodType,
>(
  c: Context,
  _descriptor: D,
  schema: S & NoInfer<ContractJsonSchema<D, S>>,
  options?: { readonly maxBytes?: number | undefined; readonly message?: string | undefined },
): Promise<z.output<S>> {
  const rawBody = await parseOptionalJsonBody<unknown>(
    c.req.raw,
    options?.maxBytes ?? DEFAULT_JSON_BODY_MAX_BYTES,
  );
  return parseJsonContractSchema(schema, rawBody, options?.message);
}

/**
 * Validates an already-decoded JSON payload (such as the JSON branch of a dual-mode multipart/JSON
 * endpoint) against a Zod schema bound at compile time to `DescriptorBody<D>`.
 */
export function parseContractJsonValue<
  D extends AnyEndpointDescriptor,
  S extends z.ZodType,
>(
  _descriptor: D,
  schema: S & NoInfer<ContractJsonSchema<D, S>>,
  raw: unknown,
  message?: string,
): z.output<S> {
  return parseJsonContractSchema(schema, raw, message);
}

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
