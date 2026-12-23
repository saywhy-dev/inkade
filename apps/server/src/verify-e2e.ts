import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CORE_ENTITY_TYPES,
  type ApiTokenId,
  type DocumentId,
  type InkadeEvent,
  type OutlineNodeId,
  type PublicSitePayload,
  ADE_THREAD_STATUSES,
  BRIEFING_RUN_STATUSES,
  BRIEFING_TARGET_MODES,
  DOCUMENT_KINDS,
  IMPORT_CONFLICT_POLICIES,
  IMPORT_FORMATS,
  PROPERTY_FIELD_TYPES,
  PROPERTY_OPTION_COLORS,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  PUBLIC_SITE_SOURCE_TYPES,
  TOKEN_PERMISSIONS,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, subscribeInkadeEvents, type InkadeClient } from "@inkade/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { unzipSync, zipSync } from "fflate";
import { createInkadeApp } from "./app.ts";

type E2ECleanup = () => Promise<void> | void;

/** Immutable base context shared by every journey helper. */
interface E2ECoreContext {
  readonly baseUrl: string;
  readonly ownerSdk: InkadeClient;
  readonly cleanups: E2ECleanup[];
}

/** Core context plus the IDs produced by Journey 1. */
interface E2EDailyContext extends E2ECoreContext {
  readonly todayDocumentId: DocumentId;
  readonly dispatchNodeId: OutlineNodeId;
  readonly researchForwardNodeId: OutlineNodeId;
}

/** Daily context plus the token/MCP client produced by Journey 2. */
interface E2EAgentContext extends E2EDailyContext {
  readonly agentToken: string;
  readonly mcpClient: Client;
}

/** Agent context plus the benchmark article ID produced by Journey 3. */
interface E2EReportContext extends E2EAgentContext {
  readonly reportDocumentId: DocumentId;
}

/** State produced by Journey 4 part 1 and consumed by part 2. */
interface E2EJourney4State {
  readonly restrictedSdk: InkadeClient;
  readonly restrictedTokenId: ApiTokenId;
  readonly restrictedEvents: InkadeEvent[];
}

/** Document IDs produced by Journey 6b (RAG/context pack) and consumed by 6c (Digital Garden). */
interface E2EJourney6RagIds {
  readonly researchRagDocId: DocumentId;
  readonly inboxConfidentialDocId: DocumentId;
}

function createCookieFetch(cookieStore: Map<string, string>): typeof fetch {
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

async function waitFor<T>(
  predicate: () => T | undefined | null | false,
  timeoutMs = 5000,
  label = "condition",
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = predicate();
    if (value) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

function readJsonRecord(raw: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed), `${label} must be a JSON object`);
  return parsed as Record<string, unknown>;
}

function readToolText(result: unknown): string {
  if (!result || typeof result !== "object" || !("content" in result)) {
    return "";
  }
  const content = (result as { content?: unknown }).content;
  const items = Array.isArray(content) ? content : [];
  const first = items[0] as { text?: string } | undefined;
  return first?.text ?? "";
}

/**
 * Journey 1: bootstrap, Better Auth, Daily outline rollover and forward wikilink.
 * Returns the document/node IDs needed by later journeys.
 */
async function runJourney1Bootstrap(ctx: E2ECoreContext): Promise<E2EDailyContext> {
  const { ownerSdk } = ctx;

  const health = await ownerSdk.bootstrap.health();
  assert.equal(health.ok, true);

  const bootstrapBefore = await ownerSdk.bootstrap.status();
  assert.equal(bootstrapBefore.initialized, false);

  const setup = await ownerSdk.bootstrap.setupOwner({
    name: "Inkade Owner",
    email: "owner@inkade.local",
    password: "inkade-strong-password-2026",
  });
  assert.equal(setup.initialized, true);
  const ownerWhoami = await ownerSdk.auth.whoami();
  assert.equal(ownerWhoami.principalKind, "user");
  assert.equal(ownerWhoami.scope.permission, "admin");

  const yesterday = await ownerSdk.documents.getDaily("2026-11-23");
  const today = await ownerSdk.documents.getDaily("2026-11-24");

  const doneTodo = await ownerSdk.outlineNodes.create({
    documentId: yesterday.document.id,
    contentMarkdown: "Ship Phase 0 architecture blueprint",
    checked: true,
  });
  assert.equal(doneTodo.checked, true);

  const pendingParent = await ownerSdk.outlineNodes.create({
    documentId: yesterday.document.id,
    contentMarkdown: "E2E Architecture Checklist",
    checked: null,
  });
  await ownerSdk.outlineNodes.create({
    documentId: yesterday.document.id,
    parentNodeId: pendingParent.id,
    contentMarkdown: "Verify Streamable HTTP /mcp write-back",
    checked: false,
  });

  const rolled = await ownerSdk.outlineNodes.rollover(yesterday.document.id, today.document.id);
  assert.equal(rolled.length, 2);
  assert.ok(rolled.some((n) => n.contentMarkdown.includes("Verify Streamable HTTP /mcp")));

  const dispatchNode = await ownerSdk.outlineNodes.create({
    documentId: today.document.id,
    contentMarkdown: "Investigate [[Agent Architecture Benchmark]] for Inkade E2E",
    checked: false,
  });
  // V2 resolves forward wikilinks strictly within the same Space (`resolveSameSpacePendingLinks`):
  // seed an outline node inside `spc_research` before Journey 3 creates the target article there.
  const researchDispatchDoc = await ownerSdk.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: DOCUMENT_KINDS.byKey.Outline,
    title: "Research Outline Dispatch",
  });
  const researchForwardNode = await ownerSdk.outlineNodes.create({
    documentId: researchDispatchDoc.id,
    contentMarkdown: "Investigate [[Agent Architecture Benchmark]] inside Research",
    checked: false,
  });
  console.log("[E2E 1/5] Bootstrap, Better Auth, Daily rollover & forward wikilink OK");

  return {
    ...ctx,
    todayDocumentId: today.document.id,
    dispatchNodeId: dispatchNode.id,
    researchForwardNodeId: researchForwardNode.id,
  };
}

/**
 * Journey 2: scoped write token, SSE subscription, BB thread binding lifecycle,
 * and MCP node reply write-back. Creates the agent MCP client used by later journeys.
 */
async function runJourney2ScopedToken(ctx: E2EDailyContext): Promise<E2EAgentContext> {
  const { ownerSdk, baseUrl, cleanups } = ctx;
  const { rawToken: agentToken } = await ownerSdk.tokens.create({
    name: "bb-agent-worker",
    scope: {
      permission: TOKEN_PERMISSIONS.byKey.Write,
      spaceIds: [DEFAULT_SPACE_IDS.daily, DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    },
  });

  const sseEvents: InkadeEvent[] = [];
  let sseOpen = false;
  const sseSub = subscribeInkadeEvents(
    { baseUrl, token: agentToken },
    {
      onOpen: () => {
        sseOpen = true;
      },
      onEvent: (evt) => {
        sseEvents.push(evt);
      },
    },
  );
  cleanups.push(() => sseSub.unsubscribe());
  await waitFor(() => sseOpen, 5000, "agent SSE open");

  let binding = await ownerSdk.threadBindings.upsert({
    target: { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: ctx.dispatchNodeId },
    adeKind: "bb",
    externalThreadId: "thr_e2e_bb_001",
    deepLink: "/inbox",
    title: "Benchmark ADE Agent Architecture",
    status: ADE_THREAD_STATUSES.byKey.Queued,
  });
  binding = await ownerSdk.threadBindings.update(binding.id, {
    lastSummary: "Transitioned to completed",
    unreadResult: true,
  });
  binding = await ownerSdk.threadBindings.complete(binding.id);
  assert.equal(binding.status, "completed");

  const mcpClient = new Client({ name: "inkade-e2e-agent", version: "1.0.0" });
  const mcpTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp?toolsets=all`), {
    requestInit: { headers: { authorization: `Bearer ${agentToken}` } },
  });
  await mcpClient.connect(mcpTransport);
  cleanups.push(() => mcpTransport.close());

  const whoamiTool = await mcpClient.callTool({ name: "whoami_scope", arguments: {} });
  assert.notEqual(whoamiTool.isError, true);
  assert.ok(readToolText(whoamiTool).includes("bb-agent-worker"));

  const replyTool = await mcpClient.callTool({
    name: "append_outline_node",
    arguments: {
      documentId: ctx.todayDocumentId,
      parentNodeId: ctx.dispatchNodeId,
      contentMarkdown: "Agent conclusion written back safely via /mcp.",
      sourceBindingId: binding.id,
    },
  });
  assert.notEqual(replyTool.isError, true);
  const replyPayload = readJsonRecord(readToolText(replyTool), "append_outline_node response");
  const replyNode = replyPayload.node;
  assert.ok(replyNode !== null && typeof replyNode === "object" && !Array.isArray(replyNode));
  assert.equal((replyNode as Record<string, unknown>).parentNodeId, ctx.dispatchNodeId);

  await waitFor(
    () =>
      sseEvents.find(
        (e) =>
          e.type === "entity.changed" &&
          e.payload.entity === "outline_node" &&
          e.payload.action === "created" &&
          e.spaceId === DEFAULT_SPACE_IDS.daily,
      ),
    5000,
    "SSE node created event",
  );
  const preservedBindings = await ownerSdk.threadBindings.list({
    targetType: CORE_ENTITY_TYPES.byKey.OutlineNode,
    targetId: ctx.dispatchNodeId,
  });
  assert.equal(preservedBindings.length, 1);
  assert.equal(preservedBindings[0]?.id, binding.id);
  console.log("[E2E 2/5] Thread lifecycle + MCP append_node_reply + SSE stream OK");

  return { ...ctx, agentToken, mcpClient };
}

/**
 * Journey 3: MCP article create + section patch + backlink resolution,
 * revision diff and selection anchor binding.
 */
async function runJourney3Article(ctx: E2EAgentContext): Promise<E2EReportContext> {
  const { ownerSdk, mcpClient } = ctx;

  const reportCreateRes = await mcpClient.callTool({
    name: "upsert_document",
    arguments: {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Agent Architecture Benchmark",
      contentMarkdown:
        "# Agent Architecture Benchmark\n\n## Executive Summary\n\nInitial draft findings.\n\n## Methodology\n\nMeasured across real tool chains.\n",
      tags: ["architecture", "shared"],
    },
  });
  assert.notEqual(reportCreateRes.isError, true);
  const reportCreated = readJsonRecord(readToolText(reportCreateRes), "upsert_document response");
  const reportDocRaw = reportCreated.document;
  assert.ok(reportDocRaw !== null && typeof reportDocRaw === "object" && !Array.isArray(reportDocRaw));
  const reportDocRecord = reportDocRaw as Record<string, unknown>;
  assert.equal(reportDocRecord.version, 1);
  assert.equal(typeof reportDocRecord.id, "string");
  const reportDocumentId = reportDocRecord.id as DocumentId;
  const reportStored = await ownerSdk.documents.get(reportDocumentId);
  assert.equal(reportStored.unreadAgentUpdate, true);

  const backlinks = await ownerSdk.documents.listBacklinks(reportDocumentId);
  assert.ok(
    backlinks.some(
      (link) =>
        (link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode && link.srcId === ctx.researchForwardNodeId) ||
        (link.srcType === CORE_ENTITY_TYPES.byKey.Document && link.dstId === reportDocumentId),
    ),
    `Expected forward same-space wikilink from outline node (${ctx.researchForwardNodeId}) to resolve in backlinks; got ${JSON.stringify(backlinks)}`,
  );

  const patchRes = await mcpClient.callTool({
    name: "patch_document_section",
    arguments: {
      documentId: reportDocumentId,
      headingPath: "Executive Summary",
      mode: "append",
      markdown: "Latency remained under 15ms across scoped requests.",
      expectedVersion: 1,
      changeSummary: "Added latency measurements",
    },
  });
  assert.notEqual(patchRes.isError, true);

  const diffRes = await mcpClient.callTool({
    name: "inspect_document_revisions",
    arguments: {
      documentId: reportDocumentId,
      fromVersion: 1,
      toVersion: 2,
    },
  });
  assert.notEqual(diffRes.isError, true);
  const diffPayload = readJsonRecord(readToolText(diffRes), "inspect_document_revisions response");
  const diffOuter = diffPayload.diff;
  assert.ok(diffOuter !== null && typeof diffOuter === "object" && !Array.isArray(diffOuter));
  const diffInner = (diffOuter as Record<string, unknown>).diff;
  assert.ok(diffInner !== null && typeof diffInner === "object" && !Array.isArray(diffInner));
  const diffStats = diffInner as Record<string, unknown>;
  assert.ok(typeof diffStats.additions === "number" && diffStats.additions > 0);
  assert.ok(
    typeof diffStats.unifiedPatch === "string" &&
      diffStats.unifiedPatch.includes("Latency remained under 15ms"),
  );

  const readAck = await ownerSdk.documents.markAgentUpdateRead(reportDocumentId);
  assert.equal(readAck.unreadAgentUpdate, false);

  const anchorBinding = await ownerSdk.threadBindings.upsert({
    target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: reportDocumentId },
    anchor: { quote: "Latency remained under 15ms across scoped requests.", headingSlug: "executive-summary", startOffset: 62, endOffset: 112 },
    adeKind: "bb",
    externalThreadId: "thr_e2e_followup_002",
    title: "Follow up on latency benchmark",
    status: ADE_THREAD_STATUSES.byKey.Running,
  });
  assert.equal((anchorBinding.anchor as { quote?: string } | null)?.quote, "Latency remained under 15ms across scoped requests.");
  console.log("[E2E 3/5] MCP article create/patch, backlink resolution, diff & highlight anchor OK");

  return { ...ctx, reportDocumentId };
}

/**
 * Journey 4 (part 1): restricted read token + SSE subscription and REST/MCP
 * write denials. Returns the state needed by part 2.
 */
async function runJourney4SetupAndWriteDenial(ctx: E2ECoreContext): Promise<E2EJourney4State> {
  const { ownerSdk, baseUrl, cleanups } = ctx;

  await ownerSdk.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: DOCUMENT_KINDS.byKey.Article,
    title: "Internal Only Secret",
    contentMarkdown: "Confidential e2e_secret_marker_xyz in Research.",
    tags: ["internal"],
  });
  await ownerSdk.documents.create({
    spaceId: DEFAULT_SPACE_IDS.inbox,
    kind: DOCUMENT_KINDS.byKey.Clip,
    title: "Shared Inbox Clip",
    contentMarkdown: "Clipped e2e_secret_marker_xyz in Inbox.",
    tags: ["shared"],
  });

  const { token: restrictedTokenRecord, rawToken: restrictedRawToken } =
    await ownerSdk.tokens.create({
      name: "restricted-reader",
      scope: {
        permission: TOKEN_PERMISSIONS.byKey.Read,
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        tagAllowlist: ["shared"],
        denyHardDelete: true,
      },
    });
  const restrictedSdk = createInkadeClient({ baseUrl, token: restrictedRawToken });

  const restrictedSseEvents: InkadeEvent[] = [];
  let restrictedSseOpen = false;
  const restrictedSub = subscribeInkadeEvents(
    { baseUrl, token: restrictedRawToken },
    {
      onOpen: () => {
        restrictedSseOpen = true;
      },
      onEvent: (evt) => {
        restrictedSseEvents.push(evt);
      },
    },
  );
  cleanups.push(() => restrictedSub.unsubscribe());
  await waitFor(() => restrictedSseOpen, 5000, "restricted SSE open");

  let restWriteBlocked = false;
  try {
    await restrictedSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: DOCUMENT_KINDS.byKey.Article,
      title: "Should Fail",
      contentMarkdown: "blocked",
      tags: ["shared"],
    });
  } catch (err: unknown) {
    if ((err as { status?: number }).status === 403) restWriteBlocked = true;
  }
  assert.equal(restWriteBlocked, true);

  const restrictedMcp = new Client({ name: "restricted-mcp", version: "1.0.0" });
  const restrictedTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${restrictedRawToken}` } },
  });
  await restrictedMcp.connect(restrictedTransport);
  cleanups.push(() => restrictedTransport.close());

  const mcpWriteAttempt = await restrictedMcp.callTool({
    name: "upsert_document",
    arguments: {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Blocked MCP Doc",
      contentMarkdown: "nope",
      tags: ["shared"],
    },
  });
  assert.equal(mcpWriteAttempt.isError, true);

  return {
    restrictedSdk,
    restrictedTokenId: restrictedTokenRecord.id,
    restrictedEvents: restrictedSseEvents,
  };
}

/** Journey 4 (part 2): daily/search denials, SSE isolation, hard-delete denial and hot scope update. */
async function runJourney4IsolationAndHotUpdate(
  ctx: E2EReportContext,
  state: E2EJourney4State,
): Promise<void> {
  const { ownerSdk, baseUrl, agentToken, reportDocumentId } = ctx;
  const { restrictedSdk, restrictedTokenId, restrictedEvents: restrictedSseEvents } = state;

  let dailyBlocked = false;
  try {
    await restrictedSdk.documents.getDaily("2026-11-24");
  } catch (err: unknown) {
    // Read-only out-of-scope GET /documents/daily/:date never attempts an implicit append write;
    // it falls back to read semantics and returns 404 (anti-existence-oracle).
    if ((err as { status?: number }).status === 404) dailyBlocked = true;
  }
  assert.equal(dailyBlocked, true);

  const restrictedHits = await restrictedSdk.search.query({ q: "e2e_secret_marker_xyz" });
  assert.equal(restrictedHits.hits.length, 0);

  const inboxEventDoc = await ownerSdk.documents.create({
    spaceId: DEFAULT_SPACE_IDS.inbox,
    kind: DOCUMENT_KINDS.byKey.Clip,
    title: "Another Shared Inbox Clip",
    contentMarkdown: "must stay hidden from research-only SSE",
    tags: ["shared"],
  });
  const publicResearchDoc = await ownerSdk.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: DOCUMENT_KINDS.byKey.Article,
    title: "Shared Visible Research",
    contentMarkdown: "visible over SSE",
    tags: ["shared"],
  });
  await waitFor(
    () => restrictedSseEvents.find((e) => e.documentId === publicResearchDoc.id),
    5000,
    "restricted SSE receives authorized event",
  );
  assert.equal(
    restrictedSseEvents.some((e) => e.documentId === inboxEventDoc.id),
    false,
  );

  let hardDeleteBlocked = false;
  try {
    const writeAgentSdk = createInkadeClient({ baseUrl, token: agentToken });
    await writeAgentSdk.documents.delete(reportDocumentId, {
      hard: true,
      expectedTrashGeneration: crypto.randomUUID(),
    });
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "HARD_DELETE_BLOCKED") hardDeleteBlocked = true;
  }
  assert.equal(hardDeleteBlocked, true);

  await ownerSdk.tokens.update(restrictedTokenId, {
    scope: {
      permission: TOKEN_PERMISSIONS.byKey.Write,
      spaceIds: [DEFAULT_SPACE_IDS.research, DEFAULT_SPACE_IDS.daily],
      includeDescendants: true,
      denyHardDelete: true,
    },
  });
  const hotDaily = await restrictedSdk.documents.getDaily("2026-11-24");
  assert.equal(hotDaily.document.id, ctx.todayDocumentId);
  console.log("[E2E 4/5] Scoped enforcement matrix, SSE isolation, denyHardDelete & hot-reload OK");
}

/**
 * Journey 5: attachment SHA-256 verification, ZIP export frontmatter and
 * static built Web PWA serving.
 */
async function runJourney5Attachments(ctx: E2EReportContext): Promise<void> {
  const { ownerSdk, baseUrl, reportDocumentId } = ctx;

  const payloadBytes = new TextEncoder().encode("inkade-binary-attachment-payload-2026");
  const expectedSha = createHash("sha256").update(payloadBytes).digest("hex");
  const uploaded = await ownerSdk.attachments.upload({
    documentId: reportDocumentId,
    filename: "benchmark.txt",
    mimeType: "text/plain",
    data: payloadBytes,
  });
  assert.equal(uploaded.attachment.sha256, expectedSha);
  const downloadedBytes = await ownerSdk.attachments.download(uploaded.attachment.id);
  assert.equal(new TextDecoder().decode(downloadedBytes), "inkade-binary-attachment-payload-2026");

  const { bytes: zipBytes } = await ownerSdk.workspace.exportZip();
  const unzipped = unzipSync(zipBytes);
  const zipEntries = Object.keys(unzipped);
  const reportZipEntry = unzipped["research/agent-architecture-benchmark.md"];
  assert.ok(
    reportZipEntry !== undefined,
    `ZIP missing expected article entry; got: ${zipEntries.join(", ")}`,
  );
  const exportedMd = new TextDecoder().decode(reportZipEntry);
  assert.ok(exportedMd.startsWith("---\n"), "Exported Markdown should contain YAML frontmatter");
  assert.ok(exportedMd.includes("Latency remained under 15ms"));

  const spaRes = await fetch(`${baseUrl}/`);
  assert.equal(spaRes.status, 200);
  const spaHtml = await spaRes.text();
  assert.ok(spaHtml.includes('<div id="root"'), "Root should serve built Web SPA");

  const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  const manifestJson = (await manifestRes.json()) as { name?: string };
  assert.ok(Boolean(manifestJson.name), "PWA manifest should contain app name");

  console.log("[E2E 5/5] Attachments, ZIP export, and built Web PWA serving OK");
}

/** Journey 6a–6b: property schema MCP authorization and first-class task isolation. */
async function runJourney6aSchemaAndTasks(ctx: E2EReportContext): Promise<void> {
  const { ownerSdk, mcpClient } = ctx;

  await ownerSdk.propertySchemas.upsert({
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space,
    scopeId: DEFAULT_SPACE_IDS.research,
    fields: [
      { key: "stage", label: "Stage", type: PROPERTY_FIELD_TYPES.byKey.Select, options: [{ value: "draft", label: "Draft", color: PROPERTY_OPTION_COLORS.byKey.Slate }, { value: "ready", label: "Ready", color: PROPERTY_OPTION_COLORS.byKey.Emerald }], showInTable: true, showInCard: true, requiredByAgent: false },
      { key: "priority_score", label: "Priority Score", type: PROPERTY_FIELD_TYPES.byKey.Number, options: [], showInTable: true, showInCard: true, requiredByAgent: false },
      { key: "internal_secret", label: "Internal Secret", type: PROPERTY_FIELD_TYPES.byKey.Text, options: [], showInTable: false, showInCard: false, requiredByAgent: false },
    ],
  });

  const getSchemaRes = await mcpClient.callTool({
    name: "discover_schema",
    arguments: { entityType: "document", spaceId: DEFAULT_SPACE_IDS.research },
  });
  assert.notEqual(getSchemaRes.isError, true);
  assert.ok(readToolText(getSchemaRes).includes("priority_score"));

  const deniedInboxSchema = await mcpClient.callTool({
    name: "discover_schema",
    arguments: { entityType: "document", spaceId: DEFAULT_SPACE_IDS.inbox },
  });
  assert.equal(deniedInboxSchema.isError, true, "Unauthorized Inbox schema read must fail");

  const standaloneTask = await ownerSdk.tasks.create({
    spaceId: DEFAULT_SPACE_IDS.inbox,
    title: "V6 standalone isolated inbox task",
  });
  assert.ok(standaloneTask.title.includes("V6 standalone isolated inbox task"));

  const allListedDocs = await ownerSdk.documents.list({ limit: 200 });
  assert.equal(
    allListedDocs.some((doc) => doc.title === "Tasks Inbox"),
    false,
    "Library listing must have no Tasks Inbox container",
  );
  const inboxSearchHits = await ownerSdk.search.query({ q: "Tasks Inbox" });
  assert.equal(
    inboxSearchHits.hits.some((hit) => hit.title === "Tasks Inbox"),
    false,
    "FTS search must have no Tasks Inbox container",
  );
  const wsSummary = await ownerSdk.workspace.summary();
  assert.equal(
    wsSummary.spaces.some((space) => space.slug === "tasks-inbox" || space.name === "Tasks Inbox"),
    false,
    "Workspace summary must exclude legacy Tasks Inbox container",
  );
}

/** Journey 6c: Context Pack CRUD + TokenScope isolation + /ask RAG citations. */
async function runJourney6bContextPackRag(ctx: E2EReportContext): Promise<E2EJourney6RagIds> {
  const { ownerSdk, mcpClient, baseUrl, agentToken } = ctx;

  const scopedResearchSdk = createInkadeClient({ baseUrl, token: agentToken });
  const inboxConfidentialDoc = await ownerSdk.documents.create({
    spaceId: DEFAULT_SPACE_IDS.inbox,
    kind: DOCUMENT_KINDS.byKey.Article,
    title: "Confidential Inbox Budget 998877",
    contentMarkdown: "Confidential inbox secret token V6_SECRET_998877.",
  });
  const researchRagDoc = await ownerSdk.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: DOCUMENT_KINDS.byKey.Article,
    title: "V6 Orama Hybrid Retrieval Architecture",
    contentMarkdown:
      "Inkade V6 combines Orama BM25 retrieval with TokenScope SQL pushdown and grounded [1] citations.",
    properties: {
      stage: "ready",
      priority_score: 95,
      internal_secret: "DO_NOT_LEAK_PUBLICLY",
    },
  });

  await ownerSdk.search.reindex();
  const askResult = await scopedResearchSdk.ai.askStream({
    question: "How does Inkade V6 retrieval combine Orama BM25 and TokenScope?",
  });
  assert.ok(askResult.citations.length >= 1, "/ask should return grounded citations");
  assert.ok(askResult.fullText.includes("[1]"), "/ask answer should contain bracket citation");
  assert.equal(
    askResult.citations.some((c) => c.target.entityId === inboxConfidentialDoc.id),
    false,
    "Scoped /ask must never cite unauthorized Inbox documents",
  );

  const contextPack = await ownerSdk.contextPacks.create({
    name: "V6 Live Context Pack",
    slug: "v6-live-pack",
    description: "Live E2E pack",
    maxTokens: 520,
    rules: {
      pinnedEntities: [
        { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: inboxConfidentialDoc.id },
        { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: researchRagDoc.id },
      ],
      recentDays: 30,
      excludeSystem: true,
    },
  });
  assert.equal(contextPack.slug, "v6-live-pack");

  const scopedPackRendered = await scopedResearchSdk.contextPacks.getBySlug("v6-live-pack", {
    maxTokens: 520,
  });
  assert.ok(scopedPackRendered.totalTokens <= 520);
  assert.ok(scopedPackRendered.items.some((i) => i.target.entityId === researchRagDoc.id));
  assert.equal(
    scopedPackRendered.items.some((i) => i.target.entityId === inboxConfidentialDoc.id),
    false,
    "Context Pack must enforce TokenScope isolation",
  );

  const mcpPackTool = await mcpClient.callTool({
    name: "get_context_pack",
    arguments: { slug: "v6-live-pack", maxTokens: 520 },
  });
  assert.notEqual(mcpPackTool.isError, true);
  const mcpPackText = readToolText(mcpPackTool);
  assert.ok(mcpPackText.includes("inkade://pack/v6-live-pack"));
  assert.equal(mcpPackText.includes("V6_SECRET_998877"), false);

  return {
    researchRagDocId: researchRagDoc.id,
    inboxConfidentialDocId: inboxConfidentialDoc.id,
  };
}

/**
 * Journey 6d–6e: Import Hub preview/commit/rollback and Digital Garden
 * allowlisted JSON + RSS feed isolation.
 */
async function runJourney6cImportAndGarden(
  ctx: E2ECoreContext & E2EJourney6RagIds,
): Promise<void> {
  const { ownerSdk, baseUrl, researchRagDocId, inboxConfidentialDocId } = ctx;

  const obsidianZip = zipSync({
    "Notes/V6 Imported Vault Spec.md": new TextEncoder().encode(
      "# V6 Imported Vault Spec\n\nReferences [[V6 Orama Hybrid Retrieval Architecture]].\n",
    ),
  });
  const obsidianBase64 = Buffer.from(obsidianZip).toString("base64");
  const importPreview = await ownerSdk.importHub.preview({
    format: IMPORT_FORMATS.byKey.Obsidian,
    filename: "v6-vault.zip",
    payloadBase64: obsidianBase64,
    targetSpaceId: DEFAULT_SPACE_IDS.research,
    conflictPolicy: IMPORT_CONFLICT_POLICIES.byKey.Rename,
  });
  assert.ok(importPreview.documentsToCreate >= 1);
  assert.ok(importPreview.wikilinksToRebind >= 1);

  const importCommit = await ownerSdk.importHub.commit({
    format: IMPORT_FORMATS.byKey.Obsidian,
    filename: "v6-vault.zip",
    payloadBase64: obsidianBase64,
    targetSpaceId: DEFAULT_SPACE_IDS.research,
    conflictPolicy: IMPORT_CONFLICT_POLICIES.byKey.Rename,
  });
  assert.ok(Boolean(importCommit.batchId));
  assert.equal(importCommit.createdDocumentIds.length, 1);
  const importedDocId = importCommit.createdDocumentIds[0];
  assert.ok(importedDocId !== undefined, "Import commit must return created document ID");
  const importedDoc = await ownerSdk.documents.get(importedDocId);
  assert.equal(importedDoc.title, "V6 Imported Vault Spec");

  const importRollback = await ownerSdk.auditLogs.rollbackBatch(importCommit.batchId, {
    force: true,
  });
  assert.ok(importRollback.rolledBackCount >= 1);
  const docsAfterImportRollback = await ownerSdk.documents.list({ limit: 200 });
  assert.equal(
    docsAfterImportRollback.some((d) => d.id === importedDocId),
    false,
    "Batch rollback should revert imported document",
  );

  await ownerSdk.publicSites.create({
    slug: "v6-live-garden",
    title: "V6 Live Digital Garden",
    subtitle: "Public research garden",
    sourceType: PUBLIC_SITE_SOURCE_TYPES.byKey.Space,
    sourceId: DEFAULT_SPACE_IDS.research,
    exposedFields: ["stage"],
    enableRss: true,
    enabled: true,
  });

  const publicSiteRes = await fetch(`${baseUrl}/api/v1/public/sites/v6-live-garden`);
  assert.equal(publicSiteRes.status, 200);
  const publicSiteJson = (await publicSiteRes.json()) as PublicSitePayload;
  const exposedDoc = publicSiteJson.documents.find((d) => d.id === researchRagDocId);
  assert.ok(exposedDoc !== undefined, "Public Garden should include Research document");
  assert.equal(exposedDoc.properties.stage, "ready");
  assert.equal(
    exposedDoc.properties.internal_secret,
    undefined,
    "Non-allowlisted property must strip",
  );
  assert.equal(
    publicSiteJson.documents.some((d) => d.id === inboxConfidentialDocId),
    false,
    "Public Garden must isolate non-source Inbox documents",
  );

  const siteFeedRes = await fetch(`${baseUrl}/site/v6-live-garden/feed.xml`);
  assert.equal(siteFeedRes.status, 200);
  assert.ok((siteFeedRes.headers.get("content-type") ?? "").includes("xml"));
  const siteFeedXml = await siteFeedRes.text();
  assert.ok(siteFeedXml.includes("<rss"), "Digital Garden feed.xml should return RSS 2.0 XML");
  assert.ok(siteFeedXml.includes("V6 Orama Hybrid Retrieval Architecture"));
  assert.equal(siteFeedXml.includes("Confidential Inbox Budget 998877"), false);
}

/**
 * Journey 6f: scheduled Briefing — cron nextRunAt, runNow citations and batch
 * rollback, then simulated-error run -> listRuns(failed) -> dismissRun.
 */
async function runJourney6dBriefings(ctx: E2ECoreContext): Promise<void> {
  const { ownerSdk } = ctx;

  const briefingJob = await ownerSdk.briefings.createJob({
    name: "V6 Live Research Briefing",
    cronExpr: "30 7 * * *",
    timezone: "Asia/Shanghai",
    promptTemplate: "Summarize research highlights with [1] citations.",
    sources: {
      spaceIds: [DEFAULT_SPACE_IDS.research],
      projectIds: [],
      includeClipsLastDays: 1,
      includeRssFeeds: false,
      includeTasks: false,
      contextPackIds: [],
      maxItemsPerSource: 5,
    },
    target: {
      mode: BRIEFING_TARGET_MODES.byKey.DailySection,
      sectionHeading: "## V6 Live Briefing",
      targetSpaceId: null,
      titleTemplate: "Agent Briefing · {{date}}",
      tags: ["briefing"],
    },
    enabled: true,
  });
  assert.ok(Boolean(briefingJob.nextRunAt), "croner should compute nextRunAt");

  const runSuccess = await ownerSdk.briefings.runJobNow(briefingJob.id);
  assert.equal(runSuccess.status, "succeeded");
  assert.ok(runSuccess.citations.length >= 1);
  assert.ok(runSuccess.batchId, "Briefing run must return batchId");
  assert.ok(runSuccess.documentId, "Briefing run must return documentId");
  const runBatchId = runSuccess.batchId;
  const runDocumentId = runSuccess.documentId;

  const briefingDoc = await ownerSdk.documents.get(runDocumentId);
  assert.ok(briefingDoc.dailyDate, "Briefing document must have dailyDate");
  const briefingDailyDate = briefingDoc.dailyDate;
  const dailyWithBriefing = await ownerSdk.documents.getDaily(briefingDailyDate);
  assert.ok(
    dailyWithBriefing.nodes.some((n) => n.contentMarkdown.includes("V6 Live Briefing")),
    "Successful briefing run should write heading node into Daily outline",
  );

  const briefingRollback = await ownerSdk.auditLogs.rollbackBatch(runBatchId, {
    force: true,
  });
  assert.ok(briefingRollback.rolledBackCount >= 1);
  const dailyAfterBriefingRollback = await ownerSdk.documents.getDaily(briefingDailyDate);
  assert.equal(
    dailyAfterBriefingRollback.nodes.some((n) => n.contentMarkdown.includes("V6 Live Briefing")),
    false,
    "Batch rollback should erase written briefing nodes",
  );

  const runError = await ownerSdk.briefings.runJobNow(briefingJob.id, {
    simulateError: "Simulated provider timeout in live E2E",
  });
  assert.equal(runError.status, "failed");
  assert.ok(runError.errorMessage?.includes("Simulated provider timeout"));

  const undismissedFailed = await ownerSdk.briefings.listRuns({
    jobId: briefingJob.id,
    status: BRIEFING_RUN_STATUSES.byKey.Failed,
    undismissedOnly: true,
  });
  assert.equal(
    undismissedFailed.some((r) => r.id === runError.id),
    true,
    "Failed briefing run should appear in undismissed failure runs",
  );

  const dismissedRun = await ownerSdk.briefings.dismissRun(runError.id);
  assert.ok(Boolean(dismissedRun.dismissedAt));
  const remainingFailed = await ownerSdk.briefings.listRuns({
    jobId: briefingJob.id,
    status: BRIEFING_RUN_STATUSES.byKey.Failed,
    undismissedOnly: true,
  });
  assert.equal(remainingFailed.length, 0);
}

/** Orchestrate all six E2E journeys; keeps startup, teardown and final summary. */
async function runE2E(): Promise<void> {
  const webDistDir = resolve(import.meta.dir, "../../web/dist");
  if (!existsSync(join(webDistDir, "index.html"))) {
    throw new Error(`Built Web SPA not found at ${webDistDir}. Run "bun run build:web" first.`);
  }

  const tempDir = mkdtempSync(join(tmpdir(), "inkade-e2e-"));
  const instance = createInkadeApp({
    dbPath: join(tempDir, "inkade-e2e.db"),
    dataDir: tempDir,
    localAutoAuth: false,
    authSecret: "inkade-e2e-verification-secret-key-min-32-chars",
    webDistDir,
  });
  await instance.ready;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, bunServer) => instance.fetch(req, bunServer),
    idleTimeout: 30,
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  const cleanups: E2ECleanup[] = [];

  try {
    // Setup: cookie-backed owner client; all journeys share the same session and cleanup queue.
    const cookies = new Map<string, string>();
    const cookieFetch = createCookieFetch(cookies);
    const ownerSdk = createInkadeClient({ baseUrl, fetch: cookieFetch });
    const coreCtx: E2ECoreContext = { baseUrl, ownerSdk, cleanups };

    const dailyCtx = await runJourney1Bootstrap(coreCtx);
    const agentCtx = await runJourney2ScopedToken(dailyCtx);
    const reportCtx = await runJourney3Article(agentCtx);

    const journey4State = await runJourney4SetupAndWriteDenial(coreCtx);
    await runJourney4IsolationAndHotUpdate(reportCtx, journey4State);
    await runJourney5Attachments(reportCtx);

    await runJourney6aSchemaAndTasks(reportCtx);
    const ragIds = await runJourney6bContextPackRag(reportCtx);
    await runJourney6cImportAndGarden({ ...coreCtx, ...ragIds });
    await runJourney6dBriefings(coreCtx);

    console.log(
      "[E2E 6/6] V6 Schema MCP, Tasks Inbox isolation, Context Pack + /ask, Import Hub rollback, Garden + RSS, and Briefings OK",
    );
    console.log("ALL 6 LIVE E2E JOURNEYS PASSED.");
  } finally {
    for (const fn of cleanups) {
      try {
        await fn();
      } catch {
        // ignore cleanup errors
      }
    }
    void server.stop(true);
    instance.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

await runE2E();
