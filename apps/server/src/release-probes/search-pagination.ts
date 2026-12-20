import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asUserId,
  CORE_ENTITY_TYPES,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  resolveScopeForWorkspaceRole,
  type OpenEntityType,
  type SpaceId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp } from "../app.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import { createDocsPacksHandlers } from "../mcp/handlers/docs-packs.ts";
import { createEntityHandlers } from "../mcp/handlers/entities.ts";
import type { Principal } from "../types.ts";

type ProbeInstance = ReturnType<typeof createInkadeApp>;

interface SearchPaginationProbeResult {
  readonly control: boolean;
  readonly checks: {
    readonly restSearch12By5AndCursorGuards: boolean;
    readonly mcpSearchKeywordEnvelopeAndGuards: boolean;
    readonly sdkSearchEnvelopePreserved: boolean;
    readonly docsRegularAndTrashKeysetAndGuards: boolean;
    readonly legacyOffsetRemoved: boolean;
    readonly queryEntities5Types100DeepPages10Of10: boolean;
    readonly summariesOmitFullBodyAndBoundedOutline: boolean;
    readonly tasksScheduledStateAuthorizedTotal300: boolean;
  };
}

interface SearchPageJson {
  readonly hits?: readonly { readonly entityId: string }[];
  readonly nextCursor?: string | null;
  readonly hasMore?: boolean;
  readonly error?: { readonly code?: string };
}

interface DocPageJson {
  readonly documents?: readonly { readonly id: string }[];
  readonly total?: number;
  readonly hasMore?: boolean;
  readonly nextCursor?: string | null;
  readonly error?: { readonly code?: string };
}

interface QueryEntitiesJson {
  readonly items?: readonly Readonly<Record<string, unknown>>[];
  readonly hasMore?: boolean;
  readonly nextCursor?: string | null;
}

interface TaskPageJson {
  readonly tasks?: readonly { readonly id: string }[];
  readonly total?: number;
  readonly hasMore?: boolean;
}

function makeOwner(): Principal {
  const userId = asUserId("usr_local_owner");
  return {
    kind: "user",
    userId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    scope: resolveScopeForWorkspaceRole("owner"),
    actorType: "human",
    actorId: userId,
  };
}

async function withIsolatedApp<T>(dir: string, run: (instance: ProbeInstance) => Promise<T>): Promise<T> {
  const dataDir = join(dir, `search-pagination-${randomUUID().slice(0, 8)}`);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"),
    dataDir,
    localAutoAuth: true,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  try {
    await instance.ready;
    return await run(instance);
  } finally {
    await instance.shutdown();
  }
}

async function reqJson<T>(
  instance: ProbeInstance,
  path: string,
  init?: { readonly method?: string; readonly body?: unknown; readonly token?: string },
): Promise<{ readonly status: number; readonly json: T }> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) headers["content-type"] = "application/json";
  if (init?.token) headers.authorization = `Bearer ${init.token}`;
  const res = await instance.fetch(
    new Request(`http://127.0.0.1${path}`, {
      method: init?.method ?? "GET",
      headers,
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    }),
  );
  return { status: res.status, json: (await res.json()) as T };
}

async function isValidationRejected(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (err) {
    return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "VALIDATION_ERROR";
  }
}

function isBadValidationStatus(res: { readonly status: number; readonly json: { readonly error?: { readonly code?: string } } }): boolean {
  return res.status === 400 && res.json.error?.code === "VALIDATION_ERROR";
}

async function seedSearchDocs(instance: ProbeInstance, owner: Principal): Promise<readonly string[]> {
  const ids: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: `Paginate Search ${String(i).padStart(2, "0")}`,
      contentMarkdown: `b7apageneedle doc number ${i}`,
    });
    ids.push(doc.id);
  }
  for (let i = 0; i < 6; i += 1) {
    await instance.kernel.proseTree.createDocument(
      owner.workspaceId,
      { spaceId: DEFAULT_SPACE_IDS.research, kind: "clip", title: `Clip LowTrust ${i}`, contentMarkdown: `b7atrustneedle low trust ${i}` },
      { trustTier: "external_clip" },
    );
    await instance.kernel.proseTree.createDocument(
      owner.workspaceId,
      { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: `Owner Trust ${i}`, contentMarkdown: `b7atrustneedle owner trust ${i}` },
      { trustTier: "owner_authored" },
    );
  }
  await instance.services.semanticSearch.drainPendingJobs();
  return ids;
}

async function verifyRestSearch7a(
  instance: ProbeInstance,
  researchIds: readonly string[],
  researchToken: string,
): Promise<boolean> {
  const collected: string[] = [];
  const sizes: number[] = [];
  let cursor: string | null = null;
  let firstCursor = "";
  for (let i = 0; i < 5; i += 1) {
    const qs = new URLSearchParams({ q: "b7apageneedle", limit: "5", spaceId: DEFAULT_SPACE_IDS.research });
    if (cursor) qs.set("cursor", cursor);
    const res = await reqJson<SearchPageJson>(instance, `/api/v1/search?${qs.toString()}`, { token: researchToken });
    if (res.status !== 200 || !res.json.hits) return false;
    sizes.push(res.json.hits.length);
    collected.push(...res.json.hits.map((h) => h.entityId));
    if (!firstCursor && typeof res.json.nextCursor === "string") firstCursor = res.json.nextCursor;
    if (!res.json.hasMore) break;
    cursor = res.json.nextCursor ?? null;
  }
  const base = `/api/v1/search?limit=5&spaceId=${DEFAULT_SPACE_IDS.research}`;
  const badTampered = await reqJson<SearchPageJson>(instance, `${base}&q=b7apageneedle&cursor=${encodeURIComponent(`${firstCursor}X`)}`, { token: researchToken });
  const badQuery = await reqJson<SearchPageJson>(instance, `${base}&q=differentquery&cursor=${encodeURIComponent(firstCursor)}`, { token: researchToken });
  const badScope = await reqJson<SearchPageJson>(instance, `${base}&q=b7apageneedle&cursor=${encodeURIComponent(firstCursor)}`);
  return (
    JSON.stringify(sizes) === JSON.stringify([5, 5, 2]) &&
    new Set(collected).size === 12 &&
    JSON.stringify([...collected].sort()) === JSON.stringify([...researchIds].sort()) &&
    isBadValidationStatus(badTampered) &&
    isBadValidationStatus(badQuery) &&
    isBadValidationStatus(badScope)
  );
}

async function verifyMcpSearch7b(
  docsHandlers: ReturnType<typeof createDocsPacksHandlers>,
  owner: Principal,
): Promise<boolean> {
  const collected: string[] = [];
  const sizes: number[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 5; i += 1) {
    const res = await docsHandlers.search_documents(
      owner,
      { q: "b7apageneedle", mode: "keyword", spaceId: DEFAULT_SPACE_IDS.research, limit: 5, ...(cursor ? { cursor } : {}), responseFormat: "concise" },
      createExecutionContext({ transport: "mcp" }),
    );
    sizes.push(res.hits.length);
    collected.push(...res.hits.map((h) => String(h.entityId)));
    if (!res.hasMore) break;
    cursor = typeof res.nextCursor === "string" ? res.nextCursor : undefined;
  }
  const rejectHybrid = await isValidationRejected(() =>
    docsHandlers.search_documents(owner, { q: "b7apageneedle", mode: "hybrid", cursor: "abc", limit: 5, responseFormat: "concise" }, createExecutionContext({ transport: "mcp" })),
  );
  const rejectSemantic = await isValidationRejected(() =>
    docsHandlers.search_documents(owner, { q: "b7apageneedle", mode: "semantic", cursor: "abc", limit: 5, responseFormat: "concise" }, createExecutionContext({ transport: "mcp" })),
  );
  const trustPage1 = await docsHandlers.search_documents(
    owner,
    { q: "b7atrustneedle", mode: "keyword", spaceId: DEFAULT_SPACE_IDS.research, allowedTrustTiers: ["owner_authored"], limit: 5, responseFormat: "concise" },
    createExecutionContext({ transport: "mcp" }),
  );
  return (
    JSON.stringify(sizes) === JSON.stringify([5, 5, 2]) &&
    new Set(collected).size === 12 &&
    rejectHybrid &&
    rejectSemantic &&
    trustPage1.hits.length === 5 &&
    trustPage1.hasMore &&
    trustPage1.hits.every((h) => h.trustTier === "owner_authored")
  );
}

async function collectDocsByCursor(
  instance: ProbeInstance,
  baseParams: Record<string, string>,
  maxPages: number,
): Promise<{ readonly ids: readonly string[]; readonly firstCursor: string }> {
  const ids: string[] = [];
  let cursor: string | null = null;
  let firstCursor = "";
  for (let i = 0; i < maxPages; i += 1) {
    const qs = new URLSearchParams(baseParams);
    if (cursor) qs.set("cursor", cursor);
    const res = await reqJson<DocPageJson>(instance, `/api/v1/documents?${qs.toString()}`);
    if (res.status !== 200 || !res.json.documents) break;
    ids.push(...res.json.documents.map((d) => d.id));
    if (!firstCursor && typeof res.json.nextCursor === "string") firstCursor = res.json.nextCursor;
    if (!res.json.hasMore) break;
    cursor = res.json.nextCursor ?? null;
  }
  return { ids, firstCursor };
}

async function verifySdkSearchEnvelope7b(
  instance: ProbeInstance,
  researchIds: readonly string[],
  researchToken: string,
): Promise<boolean> {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req, http) => instance.fetch(req, http),
  });
  try {
    const client = createInkadeClient({
      baseUrl: `http://127.0.0.1:${server.port}`,
      token: researchToken,
    });
    const collected: string[] = [];
    const sizes: number[] = [];
    const hasMoreFlags: boolean[] = [];
    let cursor: string | undefined;
    let finalNextCursor: string | null = "unset";
    for (let i = 0; i < 5; i += 1) {
      const page = await client.search.query({
        q: "b7apageneedle",
        spaceId: DEFAULT_SPACE_IDS.research,
        limit: 5,
        ...(cursor ? { cursor } : {}),
      });
      sizes.push(page.hits.length);
      hasMoreFlags.push(page.hasMore);
      collected.push(...page.hits.map((h) => h.entityId));
      finalNextCursor = page.nextCursor;
      if (!page.hasMore) break;
      cursor = page.nextCursor ?? undefined;
    }
    const emptyRes = await client.search.query({
      q: "b7apageneedle",
      spaceId: DEFAULT_SPACE_IDS.research,
      allowedTrustTiers: [],
    });
    return (
      JSON.stringify(sizes) === JSON.stringify([5, 5, 2]) &&
      JSON.stringify(hasMoreFlags) === JSON.stringify([true, true, false]) &&
      finalNextCursor === null &&
      new Set(collected).size === 12 &&
      JSON.stringify([...collected].sort()) === JSON.stringify([...researchIds].sort()) &&
      emptyRes.hits.length === 0 &&
      emptyRes.hasMore === false &&
      emptyRes.nextCursor === null
    );
  } finally {
    await server.stop(true);
  }
}

async function verifyDocsKeyset15(
  instance: ProbeInstance,
  owner: Principal,
  researchIds: readonly string[],
): Promise<{ readonly keysetOk: boolean; readonly legacyOffsetRemoved: boolean }> {
  const trashedIds: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const doc = await instance.services.document.createDocument(owner, { spaceId: DEFAULT_SPACE_IDS.projects, kind: "article", title: `Trash Keyset ${i}`, contentMarkdown: `trash doc ${i}` });
    await instance.services.document.trashDocument(owner, doc.id);
    trashedIds.push(doc.id);
  }
  const regular = await collectDocsByCursor(instance, { spaceId: DEFAULT_SPACE_IDS.research, limit: "5" }, 10);
  const trash = await collectDocsByCursor(instance, { spaceId: DEFAULT_SPACE_IDS.projects, trashedOnly: "true", limit: "2" }, 5);
  const crossMode = await reqJson<DocPageJson>(instance, `/api/v1/documents?spaceId=${DEFAULT_SPACE_IDS.research}&trashedOnly=true&limit=5&cursor=${encodeURIComponent(regular.firstCursor)}`);
  const offsetZero = await reqJson<DocPageJson>(instance, `/api/v1/documents?spaceId=${DEFAULT_SPACE_IDS.research}&limit=5&offset=0`);
  const offsetPositive = await reqJson<DocPageJson>(instance, `/api/v1/documents?spaceId=${DEFAULT_SPACE_IDS.research}&limit=5&offset=5`);
  const badMixedZero = await reqJson<DocPageJson>(instance, `/api/v1/documents?spaceId=${DEFAULT_SPACE_IDS.research}&limit=5&offset=0&cursor=${encodeURIComponent(regular.firstCursor)}`);
  const badMixedPositive = await reqJson<DocPageJson>(instance, `/api/v1/documents?spaceId=${DEFAULT_SPACE_IDS.research}&limit=5&offset=5&cursor=${encodeURIComponent(regular.firstCursor)}`);
  const sampleDocId = researchIds[0] ?? "";
  const revOffsetRejected = sampleDocId
    ? await reqJson<DocPageJson>(instance, `/api/v1/documents/${encodeURIComponent(sampleDocId)}/revisions?limit=2&offset=0`)
    : { status: 400, json: { error: { code: "VALIDATION_ERROR" } } };
  const listDocsDef = INKADE_TOOL_DEFINITIONS_BY_NAME.list_documents;
  const mcpRejectsOffsetZero = !listDocsDef.inputSchema.safeParse({ limit: 5, offset: 0 }).success;
  const mcpRejectsOffsetPos = !listDocsDef.inputSchema.safeParse({ limit: 5, offset: 5 }).success;
  const mcpSchemaClean =
    !("offset" in listDocsDef.inputShape) && !("nextOffset" in listDocsDef.outputSchema.shape);
  return {
    keysetOk:
      new Set(regular.ids).size === regular.ids.length &&
      researchIds.every((id) => regular.ids.includes(id)) &&
      JSON.stringify([...trash.ids].sort()) === JSON.stringify([...trashedIds].sort()) &&
      isBadValidationStatus(crossMode),
    legacyOffsetRemoved:
      isBadValidationStatus(offsetZero) &&
      isBadValidationStatus(offsetPositive) &&
      isBadValidationStatus(badMixedZero) &&
      isBadValidationStatus(badMixedPositive) &&
      isBadValidationStatus(revOffsetRejected) &&
      mcpRejectsOffsetZero &&
      mcpRejectsOffsetPos &&
      mcpSchemaClean,
  };
}

function isSummaryItemValid(item: Readonly<Record<string, unknown>>): boolean {
  if (item.entityType === "task") {
    return !("descriptionMarkdown" in item) && !("descriptionText" in item) && item.descriptionTruncated === true && typeof item.descriptionExcerpt === "string" && item.descriptionExcerpt.length <= 240;
  }
  if (item.entityType === "entity_comment") {
    return !("bodyMarkdown" in item) && item.bodyTruncated === true && typeof item.bodyExcerpt === "string" && item.bodyExcerpt.length <= 240;
  }
  return true;
}

async function seedR9Space(instance: ProbeInstance, owner: Principal): Promise<{ readonly spaceId: SpaceId; readonly expectedKeys: ReadonlySet<string> }> {
  const r9Space = await instance.services.space.createSpace(owner, { name: "R9 DeepPage", slug: "r9-deep" });
  const expectedKeys = new Set<string>();
  const longDesc = `Task detail body ${"t".repeat(400)}`;
  const longComment = `Comment detail body ${"c".repeat(400)}`;
  for (let i = 0; i < 20; i += 1) {
    const doc = await instance.services.document.createDocument(owner, { spaceId: r9Space.id, kind: "article", title: `R9 Doc ${i}`, contentMarkdown: `r9 doc body ${i}` });
    const task = await instance.services.task.createTask(owner, { spaceId: r9Space.id, title: `R9 Task ${i}`, descriptionMarkdown: longDesc });
    const project = await instance.services.project.createProject(owner, { spaceId: r9Space.id, name: `R9 Project ${i}`, keyPrefix: `R${String(i).padStart(2, "0")}` });
    const comment = await instance.services.entityComment.createComment(owner, { targetType: "document", targetId: doc.id, anchorKind: "entity", bodyMarkdown: longComment });
    const link = await instance.services.entityLink.createLink(owner, { srcType: "document", srcId: doc.id, dstType: "task", dstId: task.id, relationKind: "relates_to" });
    expectedKeys.add(`document:${doc.id}`);
    expectedKeys.add(`task:${task.id}`);
    expectedKeys.add(`project:${project.id}`);
    expectedKeys.add(`entity_comment:${comment.id}`);
    expectedKeys.add(`entity_link:${link.id}`);
  }
  return { spaceId: r9Space.id, expectedKeys };
}

async function verifyQueryEntitiesR9(
  instance: ProbeInstance,
  spaceId: SpaceId,
  expectedKeys: ReadonlySet<string>,
): Promise<{ readonly deepOk: boolean; readonly summariesOk: boolean }> {
  const fiveTypes: readonly OpenEntityType[] = [
    CORE_ENTITY_TYPES.byKey.Document,
    CORE_ENTITY_TYPES.byKey.Task,
    CORE_ENTITY_TYPES.byKey.Project,
    CORE_ENTITY_TYPES.byKey.EntityComment,
    CORE_ENTITY_TYPES.byKey.EntityLink,
  ];
  const seenKeys = new Set<string>();
  const pageCounts: number[] = [];
  let cursor: string | null = null;
  let sawTask = false;
  let sawComment = false;
  let summariesOk = true;
  for (let pageIdx = 0; pageIdx < 10; pageIdx += 1) {
    const res: { readonly status: number; readonly json: QueryEntitiesJson } = await reqJson<QueryEntitiesJson>(instance, "/api/v1/entities/query", {
      method: "POST",
      body: { entityTypes: fiveTypes, spaceId, sortBy: "updatedAt", sortDir: "desc", limit: 10, ...(cursor ? { cursor } : {}) },
    });
    if (res.status !== 200 || !res.json.items) break;
    pageCounts.push(res.json.items.length);
    for (const item of res.json.items) {
      seenKeys.add(`${String(item.entityType)}:${String(item.id)}`);
      if (item.entityType === "task") sawTask = true;
      if (item.entityType === "entity_comment") sawComment = true;
      if (!isSummaryItemValid(item)) summariesOk = false;
    }
    if (pageIdx < 9 && !res.json.hasMore) break;
    cursor = res.json.nextCursor ?? null;
  }
  const deepOk = pageCounts.length === 10 && pageCounts.every((c) => c === 10) && seenKeys.size === 100 && [...expectedKeys].every((k) => seenKeys.has(k));
  return { deepOk, summariesOk: summariesOk && sawTask && sawComment };
}

async function verifySummariesAndOutlineR9(
  instance: ProbeInstance,
  docsHandlers: ReturnType<typeof createDocsPacksHandlers>,
  entityHandlers: ReturnType<typeof createEntityHandlers>,
  owner: Principal,
  spaceId: SpaceId,
): Promise<boolean> {
  const mcpPage = await entityHandlers.query_entities(owner, { entityTypes: ["task", "entity_comment"], spaceId, limit: 10, responseFormat: "concise" }, createExecutionContext({ transport: "mcp" }));
  const mcpOk = mcpPage.items.length === 10 && mcpPage.items.every(isSummaryItemValid);

  const revDoc = await instance.services.document.createDocument(owner, { spaceId, kind: "article", title: "Many Revisions", contentMarkdown: "rev 1 body" });
  for (let v = 2; v <= 70; v += 1) {
    await instance.kernel.proseTree.createRevision({ documentId: revDoc.id, version: v, contentMarkdown: `rev ${v} body ${"r".repeat(200)}`, actorType: "human" });
  }
  const revRes = await docsHandlers.inspect_document_revisions(owner, { documentId: revDoc.id, limit: 65 }, createExecutionContext({ transport: "mcp" }));
  const revOk = revRes.mode === "list" && revRes.revisions?.length === 65 && revRes.total === 70 && revRes.hasMore === true && typeof revRes.nextCursor === "string" && (revRes.revisions?.every((r) => !("contentMarkdown" in r) && typeof r.contentChars === "number") ?? false);

  const bigOutline = await instance.services.document.createDocument(owner, { spaceId, kind: "outline", title: "Big Outline", contentMarkdown: "" });
  for (let i = 0; i < 220; i += 1) {
    await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, { documentId: bigOutline.id, contentMarkdown: `Node ${i}` });
  }
  const outlineRes = await docsHandlers.get_document(owner, { documentId: bigOutline.id, maxChars: 40000, responseFormat: "concise" }, createExecutionContext({ transport: "mcp" }));
  const outlineOk = outlineRes.nodes?.length === 200 && outlineRes.totalNodes === 220 && outlineRes.nodesTruncated === true && typeof outlineRes.nodesHint === "string" && outlineRes.nodesHint.length > 0;
  return mcpOk && revOk && outlineOk;
}

async function verifyTasksScheduledState20(instance: ProbeInstance, owner: Principal): Promise<boolean> {
  const allowed = await instance.services.space.createSpace(owner, { name: "Task20 Allowed", slug: "t20-ok" });
  const hidden = await instance.services.space.createSpace(owner, { name: "Task20 Hidden", slug: "t20-no" });
  for (let i = 0; i < 300; i += 1) {
    await instance.services.task.createTask(owner, { spaceId: allowed.id, title: `Unsched ${i}`, scheduledDate: null, dueDate: i < 40 ? "2026-12-30" : null });
  }
  for (let i = 0; i < 20; i += 1) {
    await instance.services.task.createTask(owner, { spaceId: hidden.id, title: `Hidden Unsched ${i}`, scheduledDate: null });
  }
  for (let i = 0; i < 5; i += 1) {
    await instance.services.task.createTask(owner, { spaceId: allowed.id, title: `Scheduled ${i}`, scheduledDate: "2026-12-22" });
  }
  const scoped = await instance.services.token.createToken(owner, { name: "Task20 Scoped", scope: { permission: "read", spaceIds: [allowed.id] } });
  if (!scoped.rawToken) return false;
  const res = await reqJson<TaskPageJson>(instance, "/api/v1/tasks?scheduledState=unscheduled&includeCompleted=false&limit=1", { token: scoped.rawToken });
  return res.status === 200 && res.json.total === 300 && res.json.tasks?.length === 1 && res.json.hasMore === true;
}

export async function verifySearchPaginationB7a(dir: string): Promise<SearchPaginationProbeResult> {
  return withIsolatedApp(dir, async (instance) => {
    const owner = makeOwner();
    const docsHandlers = createDocsPacksHandlers({ services: instance.services, kernel: instance.kernel, activeToolsets: [] });
    const entityHandlers = createEntityHandlers({ services: instance.services, kernel: instance.kernel, activeToolsets: [] });
    const researchIds = await seedSearchDocs(instance, owner);
    const restricted = await instance.services.token.createToken(owner, { name: "Research Only Probe", scope: { permission: "read", spaceIds: [DEFAULT_SPACE_IDS.research] } });
    const restSearch12By5AndCursorGuards = restricted.rawToken
      ? await verifyRestSearch7a(instance, researchIds, restricted.rawToken)
      : false;
    const mcpSearchKeywordEnvelopeAndGuards = await verifyMcpSearch7b(docsHandlers, owner);
    const sdkSearchEnvelopePreserved = restricted.rawToken
      ? await verifySdkSearchEnvelope7b(instance, researchIds, restricted.rawToken)
      : false;
    const docs15 = await verifyDocsKeyset15(instance, owner, researchIds);
    const r9 = await seedR9Space(instance, owner);
    const qe = await verifyQueryEntitiesR9(instance, r9.spaceId, r9.expectedKeys);
    const mcpSummariesOk = await verifySummariesAndOutlineR9(instance, docsHandlers, entityHandlers, owner, r9.spaceId);
    const tasksScheduledStateAuthorizedTotal300 = await verifyTasksScheduledState20(instance, owner);
    return {
      control: true,
      checks: {
        restSearch12By5AndCursorGuards,
        mcpSearchKeywordEnvelopeAndGuards,
        sdkSearchEnvelopePreserved,
        docsRegularAndTrashKeysetAndGuards: docs15.keysetOk,
        legacyOffsetRemoved: docs15.legacyOffsetRemoved,
        queryEntities5Types100DeepPages10Of10: qe.deepOk,
        summariesOmitFullBodyAndBoundedOutline: qe.summariesOk && mcpSummariesOk,
        tasksScheduledStateAuthorizedTotal300,
      },
    };
  });
}

if (import.meta.main) {
  const timer = setTimeout(() => process.exit(124), 60_000);
  const dir = mkdtempSync(join(tmpdir(), "inkade-search-pagination-probe-"));
  let exitCode = 0;
  try {
    const out = await verifySearchPaginationB7a(dir);
    console.log(JSON.stringify(out, null, 2));
    if (!out.control || !Object.values(out.checks).every(Boolean)) {
      exitCode = 1;
    }
  } catch (err) {
    exitCode = 1;
    console.error("Search pagination probe failed:", err);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearTimeout(timer);
    process.exit(exitCode);
  }
}
