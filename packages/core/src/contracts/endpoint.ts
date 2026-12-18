/**
 * Zod-free endpoint contract descriptors shared by the SDK and server transports.
 *
 * Runtime descriptors hold only `{ method, path, statuses }` constants. Request/response
 * shapes are pure phantom type parameters, so importing this module never evaluates Zod.
 */

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type EndpointContractCategory =
  | "json_contract"
  | "stream_with_json_input"
  | "multipart_or_binary"
  | "internal_or_auth_or_probe";

export interface RouteContractManifestEntry {
  readonly method: HttpMethod;
  readonly path: string;
  readonly category: EndpointContractCategory;
  readonly reason?: string | undefined;
}

export interface EndpointDescriptor<
  Method extends string = string,
  Path extends string = string,
  ReqParams = Record<never, never>,
  ReqQuery = Record<never, never>,
  ReqBody = undefined,
  ResWire = unknown,
  Statuses extends readonly number[] = readonly number[],
> {
  readonly method: Method;
  readonly path: Path;
  readonly statuses: Statuses;
  /** Type-only phantom marker used by `Descriptor*` helpers; never present at runtime. */
  readonly __phantom?: {
    readonly params: ReqParams;
    readonly query: ReqQuery;
    readonly body: ReqBody;
    readonly response: ResWire;
  };
}

/** Variance-safe constraint for generic transport methods accepting any descriptor. */
export type AnyEndpointDescriptor = EndpointDescriptor<
  HttpMethod,
  string,
  unknown,
  unknown,
  unknown,
  unknown,
  readonly number[]
>;

export type DescriptorParams<D> = D extends EndpointDescriptor<
  infer _Method,
  infer _Path,
  infer Params,
  infer _Query,
  infer _Body,
  infer _Response,
  infer _Statuses
>
  ? Params
  : never;

export type DescriptorQuery<D> = D extends EndpointDescriptor<
  infer _Method,
  infer _Path,
  infer _Params,
  infer Query,
  infer _Body,
  infer _Response,
  infer _Statuses
>
  ? Query
  : never;

export type DescriptorBody<D> = D extends EndpointDescriptor<
  infer _Method,
  infer _Path,
  infer _Params,
  infer _Query,
  infer Body,
  infer _Response,
  infer _Statuses
>
  ? Body
  : never;

export type DescriptorWireResponse<D> = D extends EndpointDescriptor<
  infer _Method,
  infer _Path,
  infer _Params,
  infer _Query,
  infer _Body,
  infer Response,
  infer _Statuses
>
  ? Response
  : never;

/**
 * Extracts `:param` placeholders from a path template into a readonly string map.
 */
export type ExtractPathParams<Path extends string> =
  Path extends `${infer _Prefix}:${infer Param}/${infer Rest}`
    ? { readonly [K in Param | keyof ExtractPathParams<Rest>]: string }
    : Path extends `${infer _Prefix}:${infer Param}`
      ? { readonly [K in Param]: string }
      : Record<never, never>;

/**
 * Optionalizes client query/filter fields while admitting explicit `undefined` under
 * `exactOptionalPropertyTypes: true`.
 */
export type ClientQueryInput<T> = {
  readonly [K in keyof T]?: T[K] | undefined;
};

/** Typed request input accepted by the SDK contract transport. */
export type ContractRequestInput<D> = (keyof DescriptorParams<D> extends never
  ? { readonly params?: DescriptorParams<D> | undefined }
  : { readonly params: DescriptorParams<D> }) & {
  readonly query?: DescriptorQuery<D> | undefined;
} & (undefined extends DescriptorBody<D>
    ? { readonly body?: DescriptorBody<D> | undefined }
    : { readonly body: DescriptorBody<D> });

/**
 * Defines a Zod-free endpoint descriptor. Only `{ method, path, statuses }` survive at runtime;
 * `ReqParams` defaults to the path placeholders parsed from `Path`.
 */
export function defineEndpointDescriptor<
  Method extends HttpMethod,
  Path extends string,
  ReqParams extends ExtractPathParams<Path> = ExtractPathParams<Path>,
  ReqQuery = Record<never, never>,
  ReqBody = undefined,
  ResWire = unknown,
  Statuses extends readonly number[] = readonly number[],
>(descriptor: {
  readonly method: Method;
  readonly path: Path;
  readonly statuses: Statuses;
}): EndpointDescriptor<Method, Path, ReqParams, ReqQuery, ReqBody, ResWire, Statuses> {
  return {
    method: descriptor.method,
    path: descriptor.path,
    statuses: descriptor.statuses,
  };
}

/**
 * Derives a `RouteContractManifestEntry` from a runtime descriptor without duplicating `method`/`path`.
 */
export function manifestEntry(
  descriptor: AnyEndpointDescriptor,
  category: EndpointContractCategory = "json_contract",
  reason?: string,
): RouteContractManifestEntry {
  return reason === undefined
    ? { method: descriptor.method, path: descriptor.path, category }
    : { method: descriptor.method, path: descriptor.path, category, reason };
}

const PATH_PARAM_PATTERN = /:([A-Za-z0-9_]+)/g;

/**
 * Interpolates `:param` placeholders with `encodeURIComponent`, throwing on missing values.
 */
export function interpolateEndpointPath(
  path: string,
  params: Readonly<Record<string, string | number | null | undefined>>,
): string {
  return path.replace(PATH_PARAM_PATTERN, (_match, name: string) => {
    const value = params[name];
    if (value === undefined || value === null) {
      throw new Error(`Missing path parameter ":${name}" for endpoint path "${path}"`);
    }
    return encodeURIComponent(String(value));
  });
}
