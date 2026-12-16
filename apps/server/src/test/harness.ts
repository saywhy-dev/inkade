import { afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asApiTokenId,
  asUserId,
  asWorkspaceId,
  DEFAULT_LOCAL_OWNER_ID,
  InkadeError,
  resolveScopeForWorkspaceRole,
  type CreateDocumentInput,
  type DocumentRecord,
  type InkadeEvent,
  type TokenScope,
  type WorkspaceId,
  type WorkspaceRole,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { InkadeApiError, subscribeInkadeEvents } from "@inkade/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createInkadeApp, type InkadeAppInstance } from "../app.ts";
import type { CreateInkadeAppOptions, Principal } from "../types.ts";

export interface TestServerHarness {
  readonly baseUrl: string;
  readonly dbPath: string;
  readonly dataDir: string;
  readonly tempDir: string;
  readonly instance: InkadeAppInstance;
  readonly server: ReturnType<typeof Bun.serve>;
  cleanup(): Promise<void>;
}

export interface TestAppHarness {
  readonly dbPath: string;
  readonly dataDir: string;
  readonly tempDir: string;
  readonly instance: InkadeAppInstance;
  cleanup(): Promise<void>;
}

export interface StartTestServerOptions
  extends Omit<CreateInkadeAppOptions, "dbPath" | "dataDir"> {
  readonly prefix?: string | undefined;
  readonly dbPath?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly inMemory?: boolean | undefined;
}

const activeCleanups = new Set<() => Promise<void>>();

/** Minimal valid 1x1 transparent PNG (67 bytes) for attachment/image tests. */
export const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

/** Builds a minimal valid single- or multi-page PDF byte buffer containing the given ASCII text(s). */
export function buildMinimalPdfBytes(
  textOrPages: string | readonly string[] = "Inkade PDF Test",
): Uint8Array {
  const pages: readonly string[] =
    typeof textOrPages === "string" ? [textOrPages] : textOrPages;
  const pageTexts = pages.length > 0 ? pages : ["Inkade PDF Test"];
  const escapePdfLiteral = (text: string) =>
    text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

  const objects: string[] = [];
  const kidRefs = pageTexts.map((_, idx) => `${4 + idx * 2} 0 R`).join(" ");
  objects[1] = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  objects[2] = `2 0 obj\n<< /Type /Pages /Count ${pageTexts.length} /Kids [${kidRefs}] >>\nendobj\n`;
  objects[3] = "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n";

  pageTexts.forEach((rawText, idx) => {
    const pageObjId = 4 + idx * 2;
    const streamObjId = 5 + idx * 2;
    const streamBody = `BT\n/F1 12 Tf\n72 720 Td\n(${escapePdfLiteral(rawText)}) Tj\nET\n`;
    objects[pageObjId] =
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamObjId} 0 R >>\nendobj\n`;
    objects[streamObjId] =
      `${streamObjId} 0 obj\n<< /Length ${Buffer.byteLength(streamBody, "utf8")} >>\nstream\n${streamBody}endstream\nendobj\n`;
  });

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(pdf, "utf8");
    pdf += objects[id]!;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    pdf += `${String(offsets[id]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

/**
 * Creates an in-process isolated InkadeApp (no listening HTTP socket) with tracked cleanup.
 * Ideal for `app.request(...)` and service-layer tests that previously leaked `:memory:` DBs.
 */
export async function createTestApp(
  options: StartTestServerOptions = {},
): Promise<TestAppHarness> {
  const {
    prefix = "inkade-app-test-",
    dbPath: customDbPath,
    dataDir: customDataDir,
    inMemory = false,
    ...appOptions
  } = options;
  const tempDir = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = customDbPath ?? (inMemory ? ":memory:" : join(tempDir, "inkade.db"));
  const dataDir = customDataDir ?? tempDir;

  const instance = createInkadeApp({
    ...appOptions,
    dbPath,
    dataDir,
    localAutoAuth: appOptions.localAutoAuth ?? true,
    authSecret: appOptions.authSecret ?? "test-secret-key-for-inkade-test-suite-32bytes",
  });
  await instance.ready;

  let cleaned = false;
  const cleanup = (): Promise<void> => {
    if (cleaned) return Promise.resolve();
    cleaned = true;
    activeCleanups.delete(cleanup);
    instance.close();
    rmSync(tempDir, { recursive: true, force: true });
    return Promise.resolve();
  };
  activeCleanups.add(cleanup);

  return { dbPath, dataDir, tempDir, instance, cleanup };
}

export async function startTestServer(
  options: StartTestServerOptions = {},
): Promise<TestServerHarness> {
  const {
    prefix = "inkade-server-test-",
    dbPath: customDbPath,
    dataDir: customDataDir,
    inMemory = false,
    ...appOptions
  } = options;
  const tempDir = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = customDbPath ?? (inMemory ? ":memory:" : join(tempDir, "inkade.db"));
  const dataDir = customDataDir ?? tempDir;

  const instance = createInkadeApp({
    ...appOptions,
    dbPath,
    dataDir,
    localAutoAuth: appOptions.localAutoAuth ?? true,
    authSecret: appOptions.authSecret ?? "test-secret-key-for-inkade-test-suite-32bytes",
  });
  await instance.ready;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, server) => instance.fetch(req, server),
    idleTimeout: 30,
  });

  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    activeCleanups.delete(cleanup);
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        server.stop(true),
        new Promise<void>((resolve) => {
          stopTimer = setTimeout(resolve, 150);
          stopTimer.unref();
        }),
      ]);
    } finally {
      if (stopTimer) clearTimeout(stopTimer);
    }
    instance.close();
    rmSync(tempDir, { recursive: true, force: true });
  };

  const harness: TestServerHarness = {
    baseUrl: `http://127.0.0.1:${server.port}`,
    dbPath,
    dataDir,
    tempDir,
    instance,
    server,
    cleanup,
  };

  activeCleanups.add(cleanup);
  return harness;
}

export async function cleanupAllTestServers(): Promise<void> {
  const current = [...activeCleanups].reverse();
  for (const cleanup of current) {
    await cleanup();
  }
}

/** Registers automatic `afterEach(cleanupAllTestServers)` for the enclosing test suite. */
export function registerAutoCleanup(): void {
  afterEach(async () => {
    await cleanupAllTestServers();
  });
}

export function makeOwnerPrincipal(
  overrides: {
    readonly userId?: string | undefined;
    readonly workspaceId?: WorkspaceId | undefined;
    readonly workspaceRole?: WorkspaceRole | undefined;
  } = {},
): Principal {
  const userId = asUserId(overrides.userId ?? DEFAULT_LOCAL_OWNER_ID);
  const workspaceRole = overrides.workspaceRole ?? "owner";
  return {
    kind: "user",
    userId,
    workspaceId: overrides.workspaceId ?? DEFAULT_WORKSPACE_ID,
    workspaceRole,
    scope: resolveScopeForWorkspaceRole(workspaceRole),
    actorType: "human",
    actorId: userId,
  };
}

export function makeScopedPrincipal(
  scope: Partial<TokenScope> = {},
  overrides: {
    readonly tokenId?: string | undefined;
    readonly tokenName?: string | undefined;
    readonly workspaceId?: WorkspaceId | undefined;
  } = {},
): Principal {
  const tokenId = asApiTokenId(overrides.tokenId ?? "tok_test_scoped");
  return {
    kind: "token",
    tokenId,
    tokenName: overrides.tokenName ?? "test-scoped-token",
    workspaceId: overrides.workspaceId ?? asWorkspaceId(DEFAULT_WORKSPACE_ID),
    scope: {
      permission: scope.permission ?? "read",
      spaceIds: scope.spaceIds ?? "*",
      includeDescendants: scope.includeDescendants ?? true,
      denyHardDelete: scope.denyHardDelete ?? true,
      ...(scope.allowedEntityTypes !== undefined
        ? { allowedEntityTypes: scope.allowedEntityTypes }
        : {}),
      ...(scope.tagAllowlist !== undefined ? { tagAllowlist: scope.tagAllowlist } : {}),
      ...(scope.allowedTrustTiers !== undefined
        ? { allowedTrustTiers: scope.allowedTrustTiers }
        : {}),
    },
    actorType: "agent",
    actorId: tokenId,
  };
}

export interface ConnectedMcpTestClient {
  readonly client: Client;
  readonly transport: StreamableHTTPClientTransport;
  close(): Promise<void>;
}

export async function connectMcpClient(
  baseUrl: string,
  options: {
    readonly token?: string | undefined;
    readonly name?: string | undefined;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly capabilities?: Record<string, unknown> | undefined;
  } = {},
): Promise<ConnectedMcpTestClient> {
  const client = new Client(
    { name: options.name ?? "inkade-test-mcp", version: "1.0.0" },
    options.capabilities ? { capabilities: options.capabilities } : undefined,
  );
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) {
    headers["authorization"] = `Bearer ${options.token}`;
  }
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers },
  });
  await client.connect(transport);
  const cleanup = async (): Promise<void> => {
    activeCleanups.delete(cleanup);
    await transport.close().catch(() => undefined);
  };
  activeCleanups.add(cleanup);
  return { client, transport, close: cleanup };
}

export function readMcpToolText(result: unknown): string {
  if (!result || typeof result !== "object" || !("content" in result)) {
    return "";
  }
  const content = (result as { content?: unknown }).content;
  const items = Array.isArray(content) ? content : [];
  const first = items[0] as { text?: string } | undefined;
  return first?.text ?? "";
}

export async function callMcpToolJson<T = unknown>(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ readonly isError: boolean; readonly text: string; readonly json: T }> {
  const res = await client.callTool({ name, arguments: args });
  const text = readMcpToolText(res);
  let json: T;
  try {
    json = JSON.parse(text) as T;
  } catch {
    json = text as unknown as T;
  }
  return { isError: res.isError === true, text, json };
}

export function createCookieFetch(cookieStore = new Map<string, string>()): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (cookieStore.size > 0) {
      const cookieHeader = [...cookieStore.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
      headers.set("cookie", cookieHeader);
    }
    const response = await fetch(input, { ...init, headers });
    const setCookies = response.headers.getSetCookie?.() ?? [];
    for (const raw of setCookies) {
      const firstPart = raw.split(";")[0];
      if (!firstPart) continue;
      const eqIdx = firstPart.indexOf("=");
      if (eqIdx > 0) {
        const name = firstPart.slice(0, eqIdx).trim();
        const val = firstPart.slice(eqIdx + 1).trim();
        if (val) cookieStore.set(name, val);
        else cookieStore.delete(name);
      }
    }
    return response;
  }) as typeof fetch;
}

/**
 * Deterministic error assertion helper replacing ad-hoc `try { ... } catch { failed = true }`.
 */
export async function expectInkadeError(
  promise: Promise<unknown>,
  expected: {
    readonly status?: number | undefined;
    readonly code?: string | undefined;
    readonly messageIncludes?: string | undefined;
  } = {},
): Promise<InkadeError | InkadeApiError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  if (!caught) {
    throw new Error(
      `Expected promise to reject with Inkade error (${JSON.stringify(expected)}), but it resolved.`,
    );
  }
  if (!(caught instanceof InkadeError) && !(caught instanceof InkadeApiError)) {
    throw new Error(
      `Expected InkadeError or InkadeApiError, got ${caught instanceof Error ? caught.message : typeof caught}`,
    );
  }
  const actualStatus = caught instanceof InkadeError ? caught.httpStatus : caught.status;
  if (expected.status !== undefined && actualStatus !== expected.status) {
    throw new Error(
      `Expected error status ${expected.status}, got ${actualStatus} (code=${caught.code}, message=${caught.message})`,
    );
  }
  if (expected.code !== undefined && caught.code !== expected.code) {
    throw new Error(
      `Expected error code "${expected.code}", got "${caught.code}" (status=${actualStatus}, message=${caught.message})`,
    );
  }
  if (expected.messageIncludes !== undefined && !caught.message.includes(expected.messageIncludes)) {
    throw new Error(
      `Expected error message to include "${expected.messageIncludes}", got "${caught.message}"`,
    );
  }
  return caught;
}

export async function waitForCondition<T>(
  predicate: () => T | Promise<T>,
  options: {
    readonly timeoutMs?: number | undefined;
    readonly intervalMs?: number | undefined;
    readonly label?: string | undefined;
  } = {},
): Promise<NonNullable<T>> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const intervalMs = options.intervalMs ?? 15;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) {
      return val;
    }
    await Bun.sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${options.label ?? "condition"}`);
}

/**
 * Opens an SSE subscription, waits until connected, and provides deterministic event waiters
 * so tests never rely on fixed `setTimeout(80)` sleeps.
 */
export async function subscribeSseUntil(options: {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly lastEventId?: string | undefined;
  readonly timeoutMs?: number | undefined;
}): Promise<{
  readonly events: InkadeEvent[];
  waitForEvent(
    predicate: (event: InkadeEvent) => boolean,
    label?: string,
    timeoutMs?: number,
  ): Promise<InkadeEvent>;
  close(): void;
}> {
  const events: InkadeEvent[] = [];
  let opened = false;
  const sub = subscribeInkadeEvents(
    { baseUrl: options.baseUrl, ...(options.token ? { token: options.token } : {}) },
    { onOpen: () => { opened = true; }, onEvent: (evt) => { events.push(evt); } },
  );
  const close = (): void => { sub.unsubscribe(); };
  await waitForCondition(() => opened, { timeoutMs: options.timeoutMs ?? 5_000, label: "SSE open" });
  return {
    events,
    async waitForEvent(predicate, label = "SSE event", timeoutMs = 5_000): Promise<InkadeEvent> {
      return await waitForCondition(() => events.find(predicate), { timeoutMs, label });
    },
    close,
  };
}

/**
 * Inserts a batch of documents directly inside one SQLite transaction for fast pagination/search setup
 * (avoids 150-300 sequential HTTP POST round-trips).
 */
export async function seedDocumentsBatch(
  instance: InkadeAppInstance,
  items: readonly Partial<CreateDocumentInput>[],
  workspaceId: WorkspaceId = DEFAULT_WORKSPACE_ID,
): Promise<DocumentRecord[]> {
  return await instance.kernel.tx.runInTx(async () => {
    const created: DocumentRecord[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      const doc = await instance.kernel.proseTree.createDocument(workspaceId, {
        spaceId: item.spaceId ?? DEFAULT_SPACE_IDS.research,
        kind: item.kind ?? "article",
        title: item.title ?? `Seed Doc ${i + 1}`,
        contentMarkdown: item.contentMarkdown ?? `Seed body ${i + 1}`,
        tags: item.tags ? [...item.tags] : [],
        ...(item.dailyDate !== undefined ? { dailyDate: item.dailyDate } : {}),
        ...(item.properties !== undefined ? { properties: item.properties } : {}),
        ...(item.sourceUrl !== undefined ? { sourceUrl: item.sourceUrl } : {}),
      });
      created.push(doc);
    }
    return created;
  });
}
