import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import ipaddr from "ipaddr.js";
import { InkadeError, isInkadeError } from "@inkade/core";
import { redactSensitiveSecrets } from "../../lib/redact-secrets.ts";
import { assertNoCloudMetadataAddress, cleanIpLiteral } from "../../lib/ssrf-fetch.ts";
import { resolveAttachmentsRoot } from "../blob-workspace-lock.ts";
import { createLocalBlobObjectStore, type BlobObjectStore } from "./object-store.ts";
import {
  createS3BlobObjectStore,
  type S3ConditionalPutMode,
  type S3FetchFn,
  type S3ObjectStoreOptions,
} from "./s3-object-store.ts";

type BlobStoreDriver = "local" | "s3";

export interface BlobStorePaths {
  readonly dataDir: string;
  readonly dbDir: string;
  readonly attachmentsRoot: string;
  readonly syncStagingDir: string;
  readonly syncLegacyDir: string;
}

interface LocalBlobStoreConfig {
  readonly driver: "local";
  readonly paths: BlobStorePaths;
}

interface S3BlobStoreConfig {
  readonly driver: "s3";
  readonly paths: BlobStorePaths;
  readonly s3: S3ObjectStoreOptions;
}

export type BlobStoreConfig = LocalBlobStoreConfig | S3BlobStoreConfig;

interface ResolveBlobStoreConfigInput {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly dataDir: string;
  readonly dbPath: string;
  readonly attachmentsRoot?: string | undefined;
  readonly syncStagingDir?: string | undefined;
}

const S3_BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const S3_REGION_RE = /^[a-zA-Z0-9._-]+$/;
const IPV4_LITERAL_RE = /^\d+\.\d+\.\d+\.\d+$/;
const DEFAULT_S3_TIMEOUT_MS = 15_000;
const MAX_S3_TIMEOUT_MS = 300_000;
const DEFAULT_S3_REGION = "auto";

function trimOptional(raw: string | undefined): string {
  return raw === undefined ? "" : raw.trim();
}

function parseDriver(raw: string | undefined): BlobStoreDriver {
  const normalized = trimOptional(raw);
  if (normalized.length === 0) return "local";
  if (normalized === "local" || normalized === "s3") return normalized;
  throw new InkadeError(
    "VALIDATION_ERROR",
    'INKADE_BLOB_DRIVER must be either "local" or "s3"',
  );
}

function requireNonEmptyEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string {
  const value = trimOptional(env[key]);
  if (value.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", `${key} is required when INKADE_BLOB_DRIVER=s3`);
  }
  return value;
}

function extractRawAuthority(raw: string): string {
  const schemeEnd = raw.indexOf("://");
  if (schemeEnd < 0) return "";
  const afterScheme = raw.slice(schemeEnd + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  return authorityEnd < 0 ? afterScheme : afterScheme.slice(0, authorityEnd);
}

function parseS3Endpoint(
  raw: string,
  env: Readonly<Record<string, string | undefined>>,
  forcePathStyle: boolean,
): string {
  if (raw.includes("?") || raw.includes("#")) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_BLOB_S3_ENDPOINT must not include a query string or fragment",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_BLOB_S3_ENDPOINT must be a valid http(s) URL",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_BLOB_S3_ENDPOINT must use the http or https scheme",
    );
  }
  if (extractRawAuthority(raw).includes("@") || parsed.username.length > 0 || parsed.password.length > 0) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_BLOB_S3_ENDPOINT must not embed credentials",
    );
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_BLOB_S3_ENDPOINT must not include a query string or fragment",
    );
  }
  if (parsed.hostname.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", "INKADE_BLOB_S3_ENDPOINT must include a hostname");
  }
  assertNoCloudMetadataAddress(parsed.hostname, "S3 endpoint");
  if (!forcePathStyle && ipaddr.isValid(cleanIpLiteral(parsed.hostname))) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_BLOB_S3_ENDPOINT cannot use an IP literal with INKADE_BLOB_S3_FORCE_PATH_STYLE=false",
    );
  }
  if (parsed.protocol === "http:") {
    const nodeEnv = env.NODE_ENV || process.env.NODE_ENV;
    const allowInsecure = trimOptional(env.INKADE_BLOB_S3_ALLOW_INSECURE_HTTP).toLowerCase() === "true";
    if (nodeEnv === "production" && !allowInsecure) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "INKADE_BLOB_S3_ENDPOINT must use https:// in production (or set INKADE_BLOB_S3_ALLOW_INSECURE_HTTP=true)",
      );
    }
  }
  const basePath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${basePath}`;
}

function parseS3Bucket(raw: string): string {
  if (!S3_BUCKET_RE.test(raw)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_BLOB_S3_BUCKET must be 3-63 lowercase letters, digits, dots, or hyphens",
    );
  }
  if (raw.includes("..") || IPV4_LITERAL_RE.test(raw)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_BLOB_S3_BUCKET must not contain consecutive dots or be an IPv4 literal",
    );
  }
  return raw;
}

function hasForbiddenPrefixChar(segment: string): boolean {
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment.charAt(index);
    const code = segment.charCodeAt(index);
    if (
      char === "%" ||
      char === "\\" ||
      code < 0x20 ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      return true;
    }
  }
  return false;
}

function parseS3Prefix(raw: string | undefined): string {
  const trimmed = trimOptional(raw);
  const stripped = trimmed.replace(/^\/+|\/+$/g, "");
  if (stripped.length === 0) return "";
  const segments = stripped.split("/");
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      hasForbiddenPrefixChar(segment)
    ) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "INKADE_BLOB_S3_PREFIX contains an invalid path segment",
      );
    }
  }
  return segments.join("/");
}

function parseBooleanEnv(
  raw: string | undefined,
  key: string,
  defaultValue: boolean,
): boolean {
  if (raw === undefined || raw.trim().length === 0) return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new InkadeError("VALIDATION_ERROR", `${key} must be "true" or "false"`);
}

function parsePositiveIntegerEnv(
  raw: string | undefined,
  key: string,
  defaultValue: number,
  maxValue: number,
): number {
  if (raw === undefined || raw.trim().length === 0) return defaultValue;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new InkadeError("VALIDATION_ERROR", `${key} must be a positive integer`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InkadeError("VALIDATION_ERROR", `${key} must be a positive integer`);
  }
  if (parsed > maxValue) {
    throw new InkadeError("VALIDATION_ERROR", `${key} must be at most ${maxValue}`);
  }
  return parsed;
}

function parseConditionalPut(raw: string | undefined): S3ConditionalPutMode {
  const normalized = trimOptional(raw);
  if (normalized.length === 0) return "if-none-match";
  if (normalized === "if-none-match" || normalized === "head-fallback") return normalized;
  throw new InkadeError(
    "VALIDATION_ERROR",
    'INKADE_BLOB_S3_CONDITIONAL_PUT must be "if-none-match" or "head-fallback"',
  );
}

function stripTrailingSeparator(path: string): string {
  let current = path;
  while (current.length > 1 && current.endsWith(sep)) {
    current = current.slice(0, -1);
  }
  return current;
}

function isSameOrInsidePath(target: string, container: string): boolean {
  const normalizedTarget = stripTrailingSeparator(target);
  const normalizedContainer = stripTrailingSeparator(container);
  if (normalizedTarget === normalizedContainer) return true;
  if (normalizedContainer === sep) return normalizedTarget.startsWith(sep);
  return normalizedTarget.startsWith(`${normalizedContainer}${sep}`);
}

function isSameOrNestedPath(a: string, b: string): boolean {
  return isSameOrInsidePath(a, b) || isSameOrInsidePath(b, a);
}

/**
 * Resolves symlinks in the nearest existing ancestor and re-appends any not-yet-created tail so
 * overlap checks catch symlink aliases (e.g. `link -> attachments/sub`) before directories exist.
 */
function canonicalizeForOverlap(targetPath: string): string {
  let current = resolve(targetPath);
  const missingTail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(current);
      return missingTail.length === 0 ? real : join(real, ...missingTail.reverse());
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw err;
      }
      const parent = dirname(current);
      if (parent === current) {
        return missingTail.length === 0 ? current : join(current, ...missingTail.reverse());
      }
      missingTail.push(basename(current));
      current = parent;
    }
  }
}

function validateBlobStorePaths(paths: BlobStorePaths): void {
  const attachmentsRoot = canonicalizeForOverlap(paths.attachmentsRoot);
  const syncStagingDir = canonicalizeForOverlap(paths.syncStagingDir);
  const syncLegacyDir = canonicalizeForOverlap(paths.syncLegacyDir);
  const dbDir = canonicalizeForOverlap(paths.dbDir);
  const roots: readonly (readonly [string, string])[] = [
    ["attachmentsRoot", attachmentsRoot],
    ["syncStagingDir", syncStagingDir],
    ["syncLegacyDir", syncLegacyDir],
  ];
  for (let left = 0; left < roots.length; left += 1) {
    for (let right = left + 1; right < roots.length; right += 1) {
      const leftEntry = roots[left];
      const rightEntry = roots[right];
      if (leftEntry === undefined || rightEntry === undefined) continue;
      if (isSameOrNestedPath(leftEntry[1], rightEntry[1])) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `${leftEntry[0]} must not overlap ${rightEntry[0]}`,
        );
      }
    }
  }
  for (const [label, root] of roots) {
    if (isSameOrInsidePath(dbDir, root)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `${label} must not equal or contain the database directory`,
      );
    }
  }
}

function parseS3Settings(
  env: Readonly<Record<string, string | undefined>>,
): S3ObjectStoreOptions {
  const forcePathStyle = parseBooleanEnv(
    env.INKADE_BLOB_S3_FORCE_PATH_STYLE,
    "INKADE_BLOB_S3_FORCE_PATH_STYLE",
    true,
  );
  const endpoint = parseS3Endpoint(
    requireNonEmptyEnv(env, "INKADE_BLOB_S3_ENDPOINT"),
    env,
    forcePathStyle,
  );
  const bucket = parseS3Bucket(requireNonEmptyEnv(env, "INKADE_BLOB_S3_BUCKET"));
  const regionRaw = trimOptional(env.INKADE_BLOB_S3_REGION);
  const region = regionRaw.length > 0 ? regionRaw : DEFAULT_S3_REGION;
  if (!S3_REGION_RE.test(region)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_BLOB_S3_REGION must contain only letters, digits, dots, underscores, or hyphens",
    );
  }
  const prefix = parseS3Prefix(env.INKADE_BLOB_S3_PREFIX);
  const accessKeyId = requireNonEmptyEnv(env, "INKADE_BLOB_S3_ACCESS_KEY_ID");
  const secretAccessKey = requireNonEmptyEnv(env, "INKADE_BLOB_S3_SECRET_ACCESS_KEY");
  const conditionalPut = parseConditionalPut(env.INKADE_BLOB_S3_CONDITIONAL_PUT);
  const timeoutMs = parsePositiveIntegerEnv(
    env.INKADE_BLOB_S3_TIMEOUT_MS,
    "INKADE_BLOB_S3_TIMEOUT_MS",
    DEFAULT_S3_TIMEOUT_MS,
    MAX_S3_TIMEOUT_MS,
  );
  return {
    endpoint,
    bucket,
    region,
    prefix,
    accessKeyId,
    secretAccessKey,
    forcePathStyle,
    conditionalPut,
    timeoutMs,
  };
}

/**
 * Resolves and fail-closed validates the blob storage configuration from environment variables.
 * Every thrown error is redacted against the configured S3 access key and secret.
 */
export function resolveBlobStorePathsFromEnv(input: ResolveBlobStoreConfigInput): BlobStorePaths {
  const env = input.env ?? process.env;
  const dataDir = resolve(input.dataDir);
  const dbDir = dirname(resolve(input.dbPath));
  const attachmentsRoot = resolve(
    input.attachmentsRoot ?? resolveAttachmentsRoot(dataDir),
  );
  const stagingOverride = (input.syncStagingDir ?? env.INKADE_SYNC_STAGING_DIR)?.trim();
  const syncStagingDir = resolve(
    stagingOverride !== undefined && stagingOverride.length > 0
      ? stagingOverride
      : join(dataDir, "sync-staging"),
  );
  const syncLegacyDir = resolve(dataDir, "sync-blobs");
  const paths: BlobStorePaths = {
    dataDir,
    dbDir,
    attachmentsRoot,
    syncStagingDir,
    syncLegacyDir,
  };
  validateBlobStorePaths(paths);
  return paths;
}

export function resolveBlobStoreConfigFromEnv(
  input: ResolveBlobStoreConfigInput,
): BlobStoreConfig {
  const env = input.env ?? process.env;
  const knownSecrets = [
    trimOptional(env.INKADE_BLOB_S3_ACCESS_KEY_ID),
    trimOptional(env.INKADE_BLOB_S3_SECRET_ACCESS_KEY),
  ].filter((secret) => secret.length > 0);
  try {
    const driver = parseDriver(env.INKADE_BLOB_DRIVER);
    const paths = resolveBlobStorePathsFromEnv(input);
    if (driver === "local") {
      return { driver: "local", paths };
    }
    return { driver: "s3", paths, s3: parseS3Settings(env) };
  } catch (err) {
    const message = redactSensitiveSecrets(
      err instanceof Error ? err.message : String(err),
      knownSecrets,
    );
    if (isInkadeError(err)) {
      throw new InkadeError(err.code, message, err.details);
    }
    throw new InkadeError("VALIDATION_ERROR", message);
  }
}

/** Creates the single composition-root blob store from a validated config. */
export function createBlobObjectStoreFromConfig(
  config: BlobStoreConfig,
  deps: { readonly fetchFn?: S3FetchFn | undefined } = {},
): BlobObjectStore {
  if (config.driver === "local") {
    return createLocalBlobObjectStore(config.paths.attachmentsRoot);
  }
  return createS3BlobObjectStore(config.s3, deps);
}
