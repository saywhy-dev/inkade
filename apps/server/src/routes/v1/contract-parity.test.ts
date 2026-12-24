import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ID_PREFIXES, createClientDeterministicId, sha256Hex } from "@inkade/core";
import * as contracts from "@inkade/core/contracts";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  KNOWLEDGE_ROUTE_CONTRACT_MANIFEST,
  WORK_COLLAB_ROUTE_CONTRACT_MANIFEST,
  WORKSPACE_SYSTEM_ROUTE_CONTRACT_MANIFEST,
  type EndpointContractCategory,
  type RouteContractManifestEntry,
} from "@inkade/core/contracts";
import { createInkadeApp } from "../../app.ts";

const ALLOWED_CATEGORIES: readonly EndpointContractCategory[] = [
  "json_contract",
  "stream_with_json_input",
  "multipart_or_binary",
  "internal_or_auth_or_probe",
];

const MANIFEST_SOURCES = [
  { name: "KNOWLEDGE_ROUTE_CONTRACT_MANIFEST", entries: KNOWLEDGE_ROUTE_CONTRACT_MANIFEST },
  { name: "WORK_COLLAB_ROUTE_CONTRACT_MANIFEST", entries: WORK_COLLAB_ROUTE_CONTRACT_MANIFEST },
  {
    name: "WORKSPACE_SYSTEM_ROUTE_CONTRACT_MANIFEST",
    entries: WORKSPACE_SYSTEM_ROUTE_CONTRACT_MANIFEST,
  },
] as const;

const ALL_MANIFEST_ENTRIES: readonly RouteContractManifestEntry[] = MANIFEST_SOURCES.flatMap(
  (source) => source.entries,
);

/** Non-descriptor SSE stream is documented in the manifest and covered by REST_ROUTE_MCP_COVERAGE. */
const NON_DESCRIPTOR_MANIFEST_ROUTES: ReadonlySet<string> = new Set(["GET /api/v1/events"]);

/**
 * Compile-time-verified subset of `*_ENDPOINT` descriptors whose `DescriptorBody<D>` is `undefined`.
 * Adding any body-carrying descriptor to `BODYLESS_JSON_WRITE_DESCRIPTORS` fails `tsc`.
 */
type BodylessWriteDescriptorName = {
  [K in keyof typeof contracts]: (typeof contracts)[K] extends contracts.AnyEndpointDescriptor
    ? contracts.DescriptorBody<(typeof contracts)[K]> extends undefined
      ? K & `${string}_ENDPOINT`
      : never
    : never;
}[keyof typeof contracts];

/** Genuinely bodyless `json_contract` POST/PUT/PATCH routes exempt from JSON body validation. */
const BODYLESS_JSON_WRITE_DESCRIPTORS: ReadonlySet<string> = new Set<BodylessWriteDescriptorName>([
  "CALENDAR_FEED_TOKEN_CREATE_ENDPOINT",
  "CALENDAR_SUBSCRIPTIONS_REFRESH_ENDPOINT",
  "ENSURE_DAILY_DOCUMENT_ENDPOINT",
  "HARD_DELETE_OBJECT_ENDPOINT",
  "ISSUE_ARTIFACT_SANDBOX_TICKET_ENDPOINT",
  "POST_API_TOKEN_REVOKE_ENDPOINT",
  "POST_AUDIT_LOG_ROLLBACK_ENDPOINT",
  "POST_AUTH_EMBED_TICKET_ENDPOINT",
  "POST_BRIEFING_RUN_DISMISS_ENDPOINT",
  "POST_PROJECT_ARCHIVE_ENDPOINT",
  "POST_RSS_FEEDS_SYNC_ALL_ENDPOINT",
  "POST_RSS_FEED_SYNC_ENDPOINT",
  "POST_SEARCH_REINDEX_ENDPOINT",
  "POST_SPACE_ARCHIVE_ENDPOINT",
  "POST_TOKEN_SELF_REVOKE_ENDPOINT",
  "POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT",
  "READ_AGENT_UPDATE_DOCUMENT_ENDPOINT",
  "RESTORE_DOCUMENT_ENDPOINT",
  "RESTORE_OBJECT_ENDPOINT",
  "TASKS_RESTORE_ENDPOINT",
  "THREAD_BINDINGS_ARCHIVE_ENDPOINT",
  "THREAD_BINDINGS_COMPLETE_ENDPOINT",
  "THREAD_BINDINGS_RETRY_ENDPOINT",
  "THREAD_BINDINGS_UNDO_APPROVAL_ENDPOINT",
  "TRASH_DOCUMENT_ENDPOINT",
]);

/** Every manifest entry that must be backed by an exported runtime endpoint descriptor. */
const DESCRIPTOR_BACKED_MANIFEST_ENTRIES: readonly RouteContractManifestEntry[] =
  ALL_MANIFEST_ENTRIES.filter((entry) => !NON_DESCRIPTOR_MANIFEST_ROUTES.has(routeKey(entry)));

/** Inline Zod construction anywhere in a route module bypasses the contract SSOT. */
const ZOD_FACTORY_CALL_RE =
  /\bz\.(?:coerce|object|strictObject|looseObject|enum|nativeEnum|union|discriminatedUnion|intersection|preprocess|string|number|boolean|array|record|tuple|literal|custom|any|unknown|date|bigint|file|stringbool|iso|templateLiteral|codec)\s*(?:\(|\.)/;

/** Static, dynamic (including template literal), and CommonJS Zod module access. */
const ZOD_MODULE_REFERENCE_RE =
  /from\s+["']zod["']|import\(\s*["'`]zod["'`]\s*\)|require\(\s*["'`]zod["'`]\s*\)/;

/** Concrete non-`/api/v1/` mounts registered by `createInkadeApp({ localAutoAuth: true })`. */
const EXPECTED_NON_V1_CONCRETE_ROUTES = [
  "GET /internal/worker/blobs/:workspaceId/:blobId",
  "GET /internal/worker/documents/:workspaceId/:entityType/:entityId",
  "GET /sandbox/:ticket",
  "GET /site/:slug/feed.xml",
  "POST /internal/worker/claim",
  "POST /internal/worker/jobs/complete",
  "POST /internal/worker/jobs/fail",
  "POST /internal/worker/jobs/heartbeat",
] as const;

/** Full non-`/api/v1/` mount table, including wildcard auth/SPA/MCP middleware mounts. */
const EXPECTED_NON_V1_RAW_ROUTES = [
  "ALL /*",
  "ALL /api/auth/*",
  "ALL /internal/worker/*",
  "ALL /mcp",
  "ALL /sandbox/*",
  "GET /*",
  "GET /api/auth/*",
  "GET /sandbox/:ticket",
  "GET /site/:slug/feed.xml",
  "POST /api/auth/*",
  "POST /api/auth/sign-up/*",
  "GET /internal/worker/blobs/:workspaceId/:blobId",
  "GET /internal/worker/documents/:workspaceId/:entityType/:entityId",
  "POST /internal/worker/claim",
  "POST /internal/worker/jobs/complete",
  "POST /internal/worker/jobs/fail",
  "POST /internal/worker/jobs/heartbeat",
] as const;

interface RuntimeDescriptor {
  readonly method: string;
  readonly path: string;
  readonly statuses: readonly number[];
}

function isRuntimeDescriptor(value: unknown): value is RuntimeDescriptor {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<RuntimeDescriptor>;
  return (
    typeof candidate.method === "string" &&
    typeof candidate.path === "string" &&
    Array.isArray(candidate.statuses)
  );
}

function routeKey(entry: { readonly method: string; readonly path: string }): string {
  return `${entry.method} ${entry.path}`;
}

function collectExportedDescriptors(): ReadonlyMap<string, RuntimeDescriptor> {
  const byName = new Map<string, RuntimeDescriptor>();
  for (const [name, value] of Object.entries(contracts)) {
    if (name.endsWith("_ENDPOINT") && isRuntimeDescriptor(value)) {
      byName.set(name, value);
    }
  }
  return byName;
}

async function withDisposableApp<T>(
  run: (instance: ReturnType<typeof createInkadeApp>) => Promise<T> | T,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "inkade-contract-parity-"));
  let instance: ReturnType<typeof createInkadeApp> | undefined;
  try {
    instance = createInkadeApp({
      dbPath: join(dir, "db.sqlite"),
      dataDir: dir,
      localAutoAuth: true,
    });
    await instance.ready;
    return await run(instance);
  } finally {
    instance?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

interface RouteSourceFile {
  readonly file: string;
  readonly source: string;
}

/** Strips JS/TS `//` and `/* ... *\/` comments while preserving string and template literals. */
function stripJsComments(source: string): string {
  let out = "";
  let quote: string | null = null;
  let escaped = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";
    if (quote !== null) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i += 1;
      if (i < source.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    }
    out += ch;
  }
  return out;
}

async function loadRouteSourceFiles(): Promise<readonly RouteSourceFile[]> {
  const routeDir = import.meta.dir;
  const entries = readdirSync(routeDir)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .sort()
    .map((file) => ({ file, path: join(routeDir, file) }));
  // The `/api/v1` mount file registers routes itself (`POST /embed/command`), so a scan limited to
  // `routes/v1/*.ts` would let a top-level file bypass the zero-Zod and route-hygiene guards.
  entries.push({ file: "api-v1.ts", path: join(routeDir, "..", "api-v1.ts") });
  return Promise.all(
    entries.map(async ({ file, path }) => ({
      file,
      source: stripJsComments(await Bun.file(path).text()),
    })),
  );
}

function collectCallText(source: string, openParenIndex: number): string {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let index = openParenIndex; index < source.length; index += 1) {
    const ch = source[index];
    if (quote !== null) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(openParenIndex + 1, index);
    }
  }
  throw new Error("Unbalanced router registration call");
}

interface RouteRegistrationScan {
  readonly file: string;
  readonly method: string;
  readonly path: string;
  readonly descriptorName: string | null;
  readonly callText: string;
  /** Manifest-comparable route key, with the `/api/v1` mount prefix applied to literal paths. */
  readonly key: string;
}

/** Literal registration paths are relative to the `/api/v1` mount; descriptors already carry it. */
function toManifestRouteKey(method: string, path: string): string {
  const upperMethod = method.toUpperCase();
  if (path.startsWith("/api/v1")) return `${upperMethod} ${path}`;
  return `${upperMethod} /api/v1${path}`;
}

function scanRouteRegistrations(
  files: readonly RouteSourceFile[],
  descriptors: ReadonlyMap<string, RuntimeDescriptor>,
): { readonly registrations: readonly RouteRegistrationScan[]; readonly unresolved: readonly string[] } {
  const registrations: RouteRegistrationScan[] = [];
  const unresolved: string[] = [];
  for (const { file, source } of files) {
    const pattern = /\brouter\.(get|post|put|patch|delete|all)\s*\(/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) {
      const openParenIndex = (match.index ?? 0) + match[0].lastIndexOf("(");
      const callText = collectCallText(source, openParenIndex);
      const firstArg = (callText.split(",")[0] ?? "").trim();
      const descriptorMatch = /v1Subpath\(\s*([A-Za-z0-9_]+)\s*\)/.exec(firstArg);
      const descriptorName = descriptorMatch?.[1] ?? null;
      let path = "";
      if (descriptorName !== null) {
        const descriptor = descriptors.get(descriptorName);
        if (!descriptor) {
          unresolved.push(`${file}: unknown contract descriptor "${descriptorName}"`);
          path = `<missing:${descriptorName}>`;
        } else {
          path = descriptor.path;
        }
      } else {
        const literalMatch = /["'`]([^"'`]+)["'`]/.exec(firstArg);
        path = literalMatch?.[1] ?? firstArg;
      }
      const method = match[1] ?? "";
      registrations.push({
        file,
        method,
        path,
        descriptorName,
        callText,
        key: toManifestRouteKey(method, path),
      });
    }
  }
  return { registrations, unresolved };
}

function responseErrorBody(body: unknown): {
  readonly code?: string | undefined;
  readonly target?: string | undefined;
  readonly issuePaths: readonly string[];
} {
  if (typeof body !== "object" || body === null) return { issuePaths: [] };
  const error = (body as { readonly error?: unknown }).error;
  if (typeof error !== "object" || error === null) return { issuePaths: [] };
  const errorRecord = error as {
    readonly code?: unknown;
    readonly details?: { readonly target?: unknown; readonly issues?: readonly unknown[] };
  };
  const issues = Array.isArray(errorRecord.details?.issues) ? errorRecord.details.issues : [];
  const issuePaths = issues.flatMap((issue) => {
    if (typeof issue !== "object" || issue === null) return [];
    const path = (issue as { readonly path?: unknown }).path;
    return typeof path === "string" ? [path] : [];
  });
  return {
    code: typeof errorRecord.code === "string" ? errorRecord.code : undefined,
    target: typeof errorRecord.details?.target === "string" ? errorRecord.details.target : undefined,
    issuePaths,
  };
}

describe("Contract SSOT route parity guards", () => {
  test("mounted /api/v1 routes match the three manifests 1:1 with no rogue non-v1 mounts", async () => {
    await withDisposableApp((instance) => {
      const rawRoutes = [
        ...new Set(instance.app.routes.map((route) => `${route.method} ${route.path}`)),
      ].sort();
      const concreteRoutes = instance.app.routes.filter(
        (route) => !["ALL", "USE"].includes(route.method) && !route.path.includes("*"),
      );
      const concreteKeys = [
        ...new Set(concreteRoutes.map((route) => `${route.method} ${route.path}`)),
      ];
      const mountedV1 = concreteKeys
        .filter((key) => key.includes(" /api/v1/"))
        .sort();
      const mountedNonV1Concrete = concreteKeys
        .filter((key) => !key.includes(" /api/v1/"))
        .sort();
      const mountedNonV1Raw = rawRoutes.filter((key) => !key.includes(" /api/v1")).sort();

      expect(mountedNonV1Concrete).toEqual([...EXPECTED_NON_V1_CONCRETE_ROUTES].sort());
      expect(mountedNonV1Raw).toEqual([...EXPECTED_NON_V1_RAW_ROUTES].sort());

      const seenKeys = new Map<string, string[]>();
      for (const source of MANIFEST_SOURCES) {
        for (const entry of source.entries) {
          const key = routeKey(entry);
          const owners = seenKeys.get(key) ?? [];
          owners.push(source.name);
          seenKeys.set(key, owners);
        }
      }
      const duplicates = [...seenKeys.entries()]
        .filter(([, owners]) => owners.length > 1)
        .map(([key, owners]) => `${key} (${owners.join(", ")})`);
      expect(duplicates).toEqual([]);

      const invalidEntries = ALL_MANIFEST_ENTRIES.filter(
        (entry) => !ALLOWED_CATEGORIES.includes(entry.category) || !entry.path.startsWith("/api/v1/"),
      ).map((entry) => routeKey(entry));
      expect(invalidEntries).toEqual([]);

      const uncategorizedNonJson = ALL_MANIFEST_ENTRIES.filter(
        (entry) => entry.category !== "json_contract" && !(entry.reason ?? "").trim(),
      ).map((entry) => `${routeKey(entry)} (${entry.category})`);

      const manifestKeys = ALL_MANIFEST_ENTRIES.map(routeKey);
      const manifestKeySet = new Set(manifestKeys);
      const mountedV1Set = new Set(mountedV1);
      expect({
        missingMountedRoutes: mountedV1.filter((key) => !manifestKeySet.has(key)),
        staleManifestEntries: manifestKeys.filter((key) => !mountedV1Set.has(key)),
        uncategorizedNonJson,
      }).toEqual({ missingMountedRoutes: [], staleManifestEntries: [], uncategorizedNonJson: [] });
    });
  });

  test("exported endpoint descriptors stay Zod-free and match every descriptor-backed manifest entry", () => {
    const camelCaseEndpointExports = Object.keys(contracts).filter((name) =>
      name.endsWith("Endpoint"),
    );
    expect(camelCaseEndpointExports).toEqual([]);

    const descriptors = collectExportedDescriptors();
    expect(descriptors.size).toBeGreaterThanOrEqual(DESCRIPTOR_BACKED_MANIFEST_ENTRIES.length);

    const problems: string[] = [];
    const descriptorKeys = new Set<string>();
    for (const [name, descriptor] of descriptors) {
      const keys = Object.keys(descriptor).sort();
      if (JSON.stringify(keys) !== JSON.stringify(["method", "path", "statuses"])) {
        problems.push(`${name}: unexpected runtime keys [${keys.join(", ")}]`);
      }
      if (
        descriptor.statuses.length === 0 ||
        descriptor.statuses.some((status) => !Number.isInteger(status))
      ) {
        problems.push(`${name}: invalid statuses ${JSON.stringify(descriptor.statuses)}`);
      }
      const serialized = JSON.stringify(descriptor);
      for (const marker of ["_zod", "ZodError", "ZodType", "safeParse"]) {
        if (serialized.includes(marker)) problems.push(`${name}: leaked Zod marker "${marker}"`);
      }
      descriptorKeys.add(routeKey(descriptor));
    }
    expect(problems).toEqual([]);

    const missingDescriptors = ALL_MANIFEST_ENTRIES.filter(
      (entry) => !NON_DESCRIPTOR_MANIFEST_ROUTES.has(routeKey(entry)) && !descriptorKeys.has(routeKey(entry)),
    ).map(routeKey);
    expect(missingDescriptors).toEqual([]);
  });

  test("route modules stay zod-free and validate every parameterized or streaming route", async () => {
    const files = await loadRouteSourceFiles();
    expect(files.length).toBeGreaterThan(30);

    const zodViolations: string[] = [];
    for (const { file, source } of files) {
      if (ZOD_MODULE_REFERENCE_RE.test(source)) {
        zodViolations.push(`${file}: imports zod`);
      }
      if (ZOD_FACTORY_CALL_RE.test(source)) {
        zodViolations.push(`${file}: declares local z.* schema`);
      }
      if (/\bzValidate\s*\(/.test(source)) {
        zodViolations.push(`${file}: calls raw zValidate() instead of validateContract*`);
      }
      if (/\bparseOptionalJsonBody\s*\(/.test(source)) {
        zodViolations.push(`${file}: calls raw parseOptionalJsonBody() instead of parseContractOptionalJson`);
      }
      if (/\bc\.req\.json\s*\(/.test(source)) {
        zodViolations.push(`${file}: calls raw c.req.json() instead of validateContractJson/parseContract*`);
      }
      if (
        /\b(?:parseJsonBodyOrThrow|readMultipartFileOrBase64)\s*\(/.test(source) &&
        !/\bparseContractJsonValue\s*\(/.test(source)
      ) {
        zodViolations.push(`${file}: decodes raw JSON body without parseContractJsonValue() binding`);
      }
    }
    expect(zodViolations).toEqual([]);

    const descriptors = collectExportedDescriptors();
    const { registrations, unresolved } = scanRouteRegistrations(files, descriptors);
    expect(unresolved).toEqual([]);
    expect(registrations.length).toBeGreaterThanOrEqual(DESCRIPTOR_BACKED_MANIFEST_ENTRIES.length);

    const descriptorNameByKey = new Map<string, string>();
    for (const [name, descriptor] of descriptors) descriptorNameByKey.set(routeKey(descriptor), name);

    // Every descriptor-backed manifest entry must be registered by a v1 module or the mount file,
    // so deleting a route without its manifest entry (or vice versa) cannot silently pass.
    const registeredKeys = new Set(registrations.map((registration) => registration.key));
    const missingRegistrations = DESCRIPTOR_BACKED_MANIFEST_ENTRIES.filter(
      (entry) => !registeredKeys.has(routeKey(entry)),
    ).map(routeKey);
    expect(missingRegistrations).toEqual([]);

    const missingParamValidation = registrations
      .filter(
        (registration) =>
          registration.path.includes("/:") &&
          !/validateContractParam\s*\(/.test(registration.callText),
      )
      .map((registration) => `${registration.file}: ${registration.method} ${registration.path}`);
    expect(missingParamValidation).toEqual([]);

    // Every compile-time binding helper inside a descriptor-backed route registration must reference
    // the exact same `*_ENDPOINT` descriptor as `v1Subpath(...)` so validators cannot cross-wire
    // against a sibling endpoint's contract.
    const bindingMismatches: string[] = [];
    const validateCallRe = /\bvalidateContract(?:Param|Query|Json)\s*\(\s*([A-Za-z0-9_]+)/g;
    const parseOptionalCallRe = /\bparseContractOptionalJson\s*\(\s*[^,]+,\s*([A-Za-z0-9_]+)/g;
    const parseValueCallRe = /\bparseContractJsonValue\s*\(\s*([A-Za-z0-9_]+)/g;
    const contractJsonCallRe = /\bcontractJson\s*\(\s*[^,]+,\s*([A-Za-z0-9_]+)/g;
    for (const registration of registrations) {
      if (registration.descriptorName === null) continue;
      const checkBindingPattern = (label: string, regex: RegExp): void => {
        regex.lastIndex = 0;
        let boundMatch: RegExpExecArray | null;
        while ((boundMatch = regex.exec(registration.callText)) !== null) {
          const boundDescriptor = boundMatch[1] ?? "";
          if (boundDescriptor !== registration.descriptorName) {
            bindingMismatches.push(
              `${registration.file} (${registration.descriptorName}): ${label} bound to "${boundDescriptor}"`,
            );
          }
        }
      };
      checkBindingPattern("validateContract*", validateCallRe);
      checkBindingPattern("parseContractOptionalJson", parseOptionalCallRe);
      checkBindingPattern("parseContractJsonValue", parseValueCallRe);
      checkBindingPattern("contractJson", contractJsonCallRe);
    }
    // Helper-level `parseContractJsonValue(...)` calls (e.g. dual-mode multipart/JSON parsers)
    // must also pass a real exported `*_ENDPOINT` descriptor.
    for (const { file, source } of files) {
      parseValueCallRe.lastIndex = 0;
      let helperMatch: RegExpExecArray | null;
      while ((helperMatch = parseValueCallRe.exec(source)) !== null) {
        const boundDescriptor = helperMatch[1] ?? "";
        if (!descriptors.has(boundDescriptor)) {
          bindingMismatches.push(
            `${file}: parseContractJsonValue bound to unknown descriptor "${boundDescriptor}"`,
          );
        }
      }
    }
    expect(bindingMismatches).toEqual([]);

    // Every `json_contract` POST/PUT/PATCH route with a declared request body must attach a
    // contract-bound JSON validator (`validateContractJson`, `parseContractOptionalJson`, or
    // `parseContractJsonValue`), so silently deleting a body validator fails this parity gate.
    const jsonContractWriteKeys = new Set(
      ALL_MANIFEST_ENTRIES.filter(
        (entry) =>
          entry.category === "json_contract" &&
          (entry.method === "POST" || entry.method === "PUT" || entry.method === "PATCH"),
      ).map(routeKey),
    );
    const missingJsonBodyValidation = registrations
      .filter((registration) => {
        if (registration.descriptorName === null) return false;
        if (!jsonContractWriteKeys.has(registration.key)) return false;
        if (BODYLESS_JSON_WRITE_DESCRIPTORS.has(registration.descriptorName)) return false;
        return !/\b(?:validateContractJson|parseContractOptionalJson|parseContractJsonValue)\s*\(/.test(
          registration.callText,
        );
      })
      .map(
        (registration) =>
          `${registration.file}: ${registration.descriptorName} (${registration.key})`,
      );
    expect(missingJsonBodyValidation).toEqual([]);

    const streamEntries = ALL_MANIFEST_ENTRIES.filter(
      (entry) => entry.category === "stream_with_json_input",
    );
    expect(streamEntries.length).toBeGreaterThan(0);
    const streamValidationProblems: string[] = [];
    for (const entry of streamEntries) {
      const descriptorName = descriptorNameByKey.get(routeKey(entry));
      if (!descriptorName) {
        streamValidationProblems.push(`${routeKey(entry)}: missing descriptor`);
        continue;
      }
      const registration = registrations.find((item) => item.descriptorName === descriptorName);
      if (!registration) {
        streamValidationProblems.push(`${routeKey(entry)}: missing route registration`);
        continue;
      }
      if (!/validateContract(?:Param|Query|Json)|zValidate\(/.test(registration.callText)) {
        streamValidationProblems.push(`${routeKey(entry)}: missing input validation middleware`);
      }
    }
    expect(streamValidationProblems).toEqual([]);
  });

  test("streaming routes and JSON defaults/coerce/enum boundaries enforce validation over HTTP", async () => {
    await withDisposableApp(async (instance) => {
      const request = (method: string, path: string, body?: unknown): Promise<Response> => {
        const headers = body === undefined ? undefined : { "content-type": "application/json" };
        return Promise.resolve(
          instance.app.request(`http://localhost${path}`, {
            method,
            ...(headers ? { headers } : {}),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        );
      };

      const feedInvalid = await request(
        "GET",
        "/api/v1/calendar/feed.ics?includeCompleted=yes",
      );
      expect(feedInvalid.status).toBe(400);
      const feedError = responseErrorBody(await feedInvalid.json());
      expect(feedError.code).toBe("VALIDATION_ERROR");
      expect(feedError.target).toBe("query");

      const exportInvalid = await request(
        "GET",
        "/api/v1/documents/doc_1/export?format=invalid_fmt",
      );
      expect(exportInvalid.status).toBe(400);
      const exportError = responseErrorBody(await exportInvalid.json());
      expect(exportError.code).toBe("VALIDATION_ERROR");
      expect(exportError.issuePaths).toContain("format");

      const overviewInvalid = await request(
        "GET",
        "/api/v1/calendar/schedule-overview?start=2026-01-01&end=2026-01-31&includeCompleted=yes",
      );
      expect(overviewInvalid.status).toBe(400);
      expect(responseErrorBody(await overviewInvalid.json()).issuePaths).toContain("includeCompleted");

      for (const includeCompleted of ["true", "false"]) {
        const overviewValid = await request(
          "GET",
          `/api/v1/calendar/schedule-overview?start=2026-01-01&end=2026-01-31&includeCompleted=${includeCompleted}`,
        );
        expect(overviewValid.status).toBe(200);
      }

      const objectsLimitInvalid = await request("GET", "/api/v1/objects?limit=0");
      expect(objectsLimitInvalid.status).toBe(400);
      expect(responseErrorBody(await objectsLimitInvalid.json()).issuePaths).toContain("limit");

      const objectsBooleanInvalid = await request("GET", "/api/v1/objects?includeTrashed=maybe");
      expect(objectsBooleanInvalid.status).toBe(400);
      expect(responseErrorBody(await objectsBooleanInvalid.json()).issuePaths).toContain(
        "includeTrashed",
      );

      // Empty body is accepted by validation (defaults completed=true); missing task is a 404.
      const completeEmptyBody = await request("POST", "/api/v1/tasks/tsk_1/complete", {});
      expect(completeEmptyBody.status).not.toBe(400);
      expect(responseErrorBody(await completeEmptyBody.json()).code).toBe("NOT_FOUND");

      const completeInvalidBody = await request("POST", "/api/v1/tasks/tsk_1/complete", {
        completed: "yes",
      });
      expect(completeInvalidBody.status).toBe(400);
      expect(responseErrorBody(await completeInvalidBody.json()).code).toBe("VALIDATION_ERROR");

      const cancelEmptyReason = await request(
        "POST",
        "/api/v1/thread-bindings/bnd_1/cancel",
        { reason: "" },
      );
      expect(cancelEmptyReason.status).toBe(400);
      expect(responseErrorBody(await cancelEmptyReason.json()).issuePaths).toContain("reason");

      const cancelValid = await request("POST", "/api/v1/thread-bindings/bnd_1/cancel", {
        reason: "stop",
        lastSummary: "done",
        force: true,
      });
      expect(cancelValid.status).not.toBe(400);
      expect(responseErrorBody(await cancelValid.json()).code).toBe("NOT_FOUND");

      const replyEmptyBody = await request("POST", "/api/v1/comments/cmt_1/replies", {
        bodyMarkdown: "",
      });
      expect(replyEmptyBody.status).toBe(400);
      expect(responseErrorBody(await replyEmptyBody.json()).issuePaths).toContain("bodyMarkdown");

      const replyValid = await request("POST", "/api/v1/comments/cmt_1/replies", {
        bodyMarkdown: "reply text",
        mentionBindingId: "bnd_1",
        bridgeSessionId: "bgs_1",
      });
      expect(replyValid.status).not.toBe(400);
      expect(responseErrorBody(await replyValid.json()).code).toBe("NOT_FOUND");

      const replyInvalidBinding = await request("POST", "/api/v1/comments/cmt_1/replies", {
        bodyMarkdown: "reply text",
        mentionBindingId: "invalid",
        bridgeSessionId: "invalid",
      });
      expect(replyInvalidBinding.status).toBe(400);
      const replyInvalidError = responseErrorBody(await replyInvalidBinding.json());
      expect(replyInvalidError.issuePaths).toContain("mentionBindingId");
      expect(replyInvalidError.issuePaths).toContain("bridgeSessionId");

      // P1-1 regression: GET /api/v1/workspace/graph accepts CSV and single-value entityTypes.
      for (const query of ["entityTypes=document", "entityTypes=document,task"]) {
        const graphValid = await request("GET", `/api/v1/workspace/graph?${query}`);
        expect(graphValid.status).toBe(200);
      }
      const graphInvalid = await request("GET", "/api/v1/workspace/graph?entityTypes=bogus_type");
      expect(graphInvalid.status).toBe(400);
      expect(responseErrorBody(await graphInvalid.json()).issuePaths).toContain("entityTypes.0");

      // P1-3 regression: GET /api/v1/audit-logs accepts custom:* OpenEntityType values.
      const auditCustomValid = await request("GET", "/api/v1/audit-logs?entityType=custom:widgets");
      expect(auditCustomValid.status).toBe(200);
      const auditInvalid = await request("GET", "/api/v1/audit-logs?entityType=bogus");
      expect(auditInvalid.status).toBe(400);

      // P1-2 regression: optional JSON body routes enforce the streaming JSON byte cap via c.req.raw.
      const oversizedPayload = JSON.stringify({ pad: "x".repeat(3_200_000) });
      for (const path of ["/api/v1/audit/batches/bat_1/rollback", "/api/v1/briefings/jobs/brj_1/run"]) {
        const oversizedRes = await instance.app.request(`http://localhost${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: oversizedPayload,
        });
        expect(oversizedRes.status).toBe(413);
        expect(responseErrorBody(await oversizedRes.json()).code).toBe("PAYLOAD_TOO_LARGE");
      }

      // Bug 3 regression: POST /api/v1/thread-bindings/request-decision accepts custom:* OpenEntityType via REST validator.
      const decisionInvalidType = await request("POST", "/api/v1/thread-bindings/request-decision", {
        targetType: "bogus_entity",
        targetId: "obj_missing",
        question: "Proceed?",
      });
      expect(decisionInvalidType.status).toBe(400);
      expect(responseErrorBody(await decisionInvalidType.json()).issuePaths).toContain("targetType");

      const decisionMissingTarget = await request(
        "POST",
        "/api/v1/thread-bindings/request-decision",
        { question: "Proceed without target or binding?" },
      );
      expect(decisionMissingTarget.status).toBe(400);
      expect(responseErrorBody(await decisionMissingTarget.json()).code).toBe("VALIDATION_ERROR");

      const createTypeRes = await request("POST", "/api/v1/object-types", {
        typeId: "custom:decision_item",
        name: "Decision Item",
        pluralName: "Decision Items",
      });
      expect(createTypeRes.status).toBe(201);

      const createObjRes = await request("POST", "/api/v1/objects", {
        typeId: "custom:decision_item",
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Custom Object For Decision",
      });
      expect(createObjRes.status).toBe(201);
      const createdObjBody = (await createObjRes.json()) as { readonly object: { readonly id: string } };

      const customDecisionRes = await request("POST", "/api/v1/thread-bindings/request-decision", {
        targetType: "custom:decision_item",
        targetId: createdObjBody.object.id,
        question: "Approve custom entity change?",
        options: ["Approve", "Reject"],
        urgency: "high",
      });
      expect(customDecisionRes.status).toBe(201);
      const customDecisionBody = (await customDecisionRes.json()) as {
        readonly binding: {
          readonly status: string;
          readonly target: { readonly entityType: string; readonly entityId: string };
        };
        readonly questionId: string;
      };
      expect(customDecisionBody.binding.status).toBe("waiting_input");
      expect(customDecisionBody.binding.target).toEqual({
        entityType: "custom:decision_item",
        entityId: createdObjBody.object.id,
      });
      expect(typeof customDecisionBody.questionId).toBe("string");

      // Bug 4 regression: POST /api/v1/attachments JSON upload validates and honors id & sha256.
      const attachmentBytes = new TextEncoder().encode("json attachment parity payload");
      const attachmentSha = sha256Hex(attachmentBytes);
      const attachmentId = createClientDeterministicId(ID_PREFIXES.attachment);
      const attachmentBase64 = Buffer.from(attachmentBytes).toString("base64");

      const jsonUploadRes = await request("POST", "/api/v1/attachments", {
        id: attachmentId,
        sha256: attachmentSha,
        documentId: null,
        filename: "parity.txt",
        mimeType: "text/plain",
        contentBase64: attachmentBase64,
      });
      expect(jsonUploadRes.status).toBe(201);
      const jsonUploadBody = (await jsonUploadRes.json()) as {
        readonly attachment: { readonly id: string; readonly sha256: string };
      };
      expect(jsonUploadBody.attachment.id).toBe(attachmentId);
      expect(jsonUploadBody.attachment.sha256).toBe(attachmentSha);

      const badAttachmentIdRes = await request("POST", "/api/v1/attachments", {
        id: "bad_att_id",
        filename: "parity.txt",
        mimeType: "text/plain",
        contentBase64: attachmentBase64,
      });
      expect(badAttachmentIdRes.status).toBe(400);
      const badAttachmentIdError = responseErrorBody(await badAttachmentIdRes.json());
      expect(badAttachmentIdError.code).toBe("VALIDATION_ERROR");
      expect(badAttachmentIdError.issuePaths).toContain("id");

      const badAttachmentShaRes = await request("POST", "/api/v1/attachments", {
        sha256: "not-hex",
        filename: "parity.txt",
        mimeType: "text/plain",
        contentBase64: attachmentBase64,
      });
      expect(badAttachmentShaRes.status).toBe(400);
      const badAttachmentShaError = responseErrorBody(await badAttachmentShaRes.json());
      expect(badAttachmentShaError.code).toBe("VALIDATION_ERROR");
      expect(badAttachmentShaError.issuePaths).toContain("sha256");

      const mismatchedShaRes = await request("POST", "/api/v1/attachments", {
        sha256: "0".repeat(64),
        filename: "parity.txt",
        mimeType: "text/plain",
        contentBase64: attachmentBase64,
      });
      expect(mismatchedShaRes.status).toBe(400);
      expect(responseErrorBody(await mismatchedShaRes.json()).code).toBe("VALIDATION_ERROR");

      const jsonSdkClient = createInkadeClient({
        baseUrl: "http://localhost",
        preferJsonAttachmentUpload: true,
        fetch: (input: string | URL | Request, init?: RequestInit) =>
          instance.fetch(input instanceof Request ? input : new Request(input, init)),
      });
      const sdkBytes = new TextEncoder().encode("sdk json upload idempotent retry");
      const sdkSha = sha256Hex(sdkBytes);
      const sdkAttId = createClientDeterministicId(ID_PREFIXES.attachment);
      const sdkFirst = await jsonSdkClient.attachments.upload({
        id: sdkAttId,
        sha256: sdkSha,
        data: sdkBytes,
        filename: "sdk-json.txt",
        mimeType: "text/plain",
      });
      const sdkRetry = await jsonSdkClient.attachments.upload({
        id: sdkAttId,
        sha256: sdkSha,
        data: sdkBytes,
        filename: "sdk-json.txt",
        mimeType: "text/plain",
      });
      expect(sdkFirst.attachment.id).toBe(sdkAttId);
      expect(sdkFirst.attachment.sha256).toBe(sdkSha);
      expect(sdkRetry.attachment.id).toBe(sdkAttId);
    });
  });
});
