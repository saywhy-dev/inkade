import { zipSync } from "fflate";
import {
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  SYNC_WIRE_PROTOCOL_VERSION,
} from "@inkade/core";
import {
  DOCUMENT_TAGS_MAX_COUNT,
  DOCUMENT_TITLE_MAX_LENGTH,
  TASK_DESCRIPTION_MARKDOWN_MAX_LENGTH,
  TASK_TAGS_MAX_COUNT,
  TASK_TITLE_MAX_LENGTH,
} from "@inkade/core/validators";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import type { InkadeClient } from "@inkade/sdk";

function makeTags(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`);
}

function makeInlineTags(count: number, prefix: string): string {
  return makeTags(count, prefix).map((tag) => `#${tag}`).join(" ");
}

function zipMarkdown(files: Record<string, string>): string {
  const enc = new TextEncoder();
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, enc.encode(v)]))),
  ).toString("base64");
}

async function postJson(
  baseUrl: string,
  path: string,
  body: Record<string, unknown>,
  token?: string,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

async function callMcpTool(
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly status: number; readonly isError: boolean }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json()) as {
    readonly error?: unknown;
    readonly result?: { readonly isError?: boolean };
  };
  const isError = res.status !== 200 || body.error !== undefined || body.result?.isError === true;
  return { status: res.status, isError };
}

async function countDocuments(baseUrl: string): Promise<number> {
  const res = await fetch(`${baseUrl}/api/v1/documents?limit=500`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (res.status !== 200) throw new Error("Document list failed");
  const json = (await res.json()) as { documents?: readonly unknown[] };
  return (json.documents ?? []).length;
}

async function checkRestAndMcpDocs(
  owner: InkadeClient,
  baseUrl: string,
  token: string,
): Promise<boolean> {
  const spaceId = DEFAULT_SPACE_IDS.research;
  const threeByteChar = new TextDecoder().decode(Uint8Array.from([0xe6, 0xa0, 0x87]));
  const titleExact = await postJson(baseUrl, "/api/v1/documents", {
    spaceId,
    kind: "article",
    title: threeByteChar.repeat(DOCUMENT_TITLE_MAX_LENGTH),
    tags: makeTags(150, "r6e"),
    contentMarkdown: makeInlineTags(50, "r6i"),
  });
  const titleOver = await postJson(baseUrl, "/api/v1/documents", {
    spaceId,
    kind: "article",
    title: threeByteChar.repeat(DOCUMENT_TITLE_MAX_LENGTH + 1),
    contentMarkdown: "ok",
  });
  const tagsOver = await postJson(baseUrl, "/api/v1/documents", {
    spaceId,
    kind: "article",
    title: "Tags Over",
    tags: makeTags(150, "r6x"),
    contentMarkdown: makeInlineTags(DOCUMENT_TAGS_MAX_COUNT - 149, "r6y"),
  });
  if (titleExact.status !== 201 || titleOver.status !== 400 || tagsOver.status !== 400) {
    return false;
  }

  const baseHeading = "## Body\n\n";
  const baseBody = `${baseHeading}${"b".repeat(1_500_000)}`;
  const targetDoc = await owner.documents.create({
    spaceId,
    kind: "article",
    title: "R6 Patch Target",
    contentMarkdown: baseBody,
    tags: makeTags(180, "p6t"),
  });
  const exactRem = DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH - baseBody.length - 2;
  const patchExact = await postJson(
    baseUrl,
    `/api/v1/documents/${targetDoc.id}/patch-section`,
    {
      headingPath: "Body",
      mode: "append",
      markdown: "a".repeat(exactRem),
    },
  );
  const patchBodyOver = await postJson(
    baseUrl,
    `/api/v1/documents/${targetDoc.id}/patch-section`,
    {
      headingPath: "Body",
      mode: "append",
      markdown: "z",
    },
  );
  const patchTagsDoc = await owner.documents.create({
    spaceId,
    kind: "article",
    title: "R6 Patch Tags Target",
    contentMarkdown: "## Notes\n\nbase",
    tags: makeTags(180, "p6t"),
  });
  const patchTagsOver = await postJson(
    baseUrl,
    `/api/v1/documents/${patchTagsDoc.id}/patch-section`,
    {
      headingPath: "Notes",
      mode: "append",
      markdown: makeInlineTags(21, "tgx"),
    },
  );
  const reloaded = await owner.documents.get(targetDoc.id);
  const tagsDocReloaded = await owner.documents.get(patchTagsDoc.id);
  const mcpScaffoldOver = await callMcpTool(baseUrl, token, "scaffold_document", {
    spaceId,
    title: "R6 MCP Scaffold Over",
    sections: Array.from({ length: 40 }, (_, i) => ({
      heading: `S${i}`,
      initialMarkdown: "s".repeat(60_000),
    })),
  });
  const mcpUpsertOver = await callMcpTool(baseUrl, token, "upsert_document", {
    documentId: patchTagsDoc.id,
    tags: makeTags(180, "p6t"),
    contentMarkdown: makeInlineTags(21, "mtg"),
  });
  const mcpPatchOver = await callMcpTool(baseUrl, token, "patch_document_section", {
    documentId: patchTagsDoc.id,
    headingPath: "Notes",
    mode: "append",
    markdown: makeInlineTags(21, "mpg"),
  });

  return (
    patchExact.status === 200 &&
    patchBodyOver.status === 400 &&
    patchTagsOver.status === 400 &&
    reloaded.contentMarkdown.length === DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH &&
    reloaded.version === targetDoc.version + 1 &&
    tagsDocReloaded.version === patchTagsDoc.version &&
    mcpScaffoldOver.isError &&
    mcpUpsertOver.isError &&
    mcpPatchOver.isError
  );
}

async function checkDailyAndTasks(baseUrl: string, token: string): Promise<boolean> {
  const dailyRes = await fetch(`${baseUrl}/api/v1/documents/daily/2026-04-10`, {
    method: "POST",
    signal: AbortSignal.timeout(5_000),
  });
  if (dailyRes.status !== 200 && dailyRes.status !== 201) return false;
  const daily = (await dailyRes.json()) as { document: { id: string } };

  const noteExact = "n".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);
  const noteOk = await callMcpTool(baseUrl, token, "append_outline_node", {
    documentId: daily.document.id,
    parentNodeId: null,
    contentMarkdown: "Daily note ok",
    noteMarkdown: noteExact,
  });
  const noteOver = await callMcpTool(baseUrl, token, "append_outline_node", {
    documentId: daily.document.id,
    parentNodeId: null,
    contentMarkdown: "Daily note over",
    noteMarkdown: `${noteExact}n`,
  });
  // Daily already has 200_000 note + "Daily note ok"; seed 10 more 200_000-char nodes in 1 batch
  const batchOk = await callMcpTool(baseUrl, token, "batch_mutate_outline", {
    documentId: daily.document.id,
    operations: Array.from({ length: 9 }, (_, i) => ({
      op: "create",
      tempId: `tmp_r6_${i}`,
      contentMarkdown: "b".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH),
    })),
  });
  const dailyNodesRes = await fetch(
    `${baseUrl}/api/v1/documents/${daily.document.id}/nodes`,
    { signal: AbortSignal.timeout(5_000) },
  );
  const dailyNodesJson = (await dailyNodesRes.json()) as {
    nodes?: Array<{ id: string; contentMarkdown?: string }>;
  };
  const probeNodeId = dailyNodesJson.nodes?.find(
    (node) => (node.contentMarkdown ?? "").length < 1_000,
  )?.id;
  if (!probeNodeId) throw new Error("Missing seeded R6 outline node");
  const restOutlineCreateOver = await postJson(baseUrl, "/api/v1/outline-nodes", {
    documentId: daily.document.id,
    parentNodeId: null,
    contentMarkdown: "w".repeat(150_000),
  });
  const mcpDocIdLessBatchOver = await callMcpTool(baseUrl, token, "batch_mutate_outline", {
    operations: [
      { op: "update", nodeId: probeNodeId, contentMarkdown: "w".repeat(150_000) },
    ],
  });
  const syncOutlineBatchOver = await postJson(
    baseUrl,
    "/api/v1/sync/push",
    {
      clientId: "cli_r6_probe",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_r6_outline_probe",
          clientId: "cli_r6_probe",
          clientSeq: 1,
          partitionKey: `doc:${daily.document.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: daily.document.id,
            operations: [
              { op: "update", nodeId: probeNodeId, contentMarkdown: "w".repeat(150_000) },
            ],
          },
        },
      ],
    },
    token,
  );
  const syncOutlineRejected =
    ((syncOutlineBatchOver.json.results as Array<{ status?: string; errorCode?: string }>) ?? [])[0];
  const syncDailyAppendOver = await postJson(
    baseUrl,
    "/api/v1/sync/push",
    {
      clientId: "cli_r6_daily_probe",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_r6_daily_append_probe",
          clientId: "cli_r6_daily_probe",
          clientSeq: 1,
          partitionKey: "daily:2026-04-10",
          createdAt: new Date().toISOString(),
          op: {
            op: "daily.append",
            entityId: daily.document.id,
            date: "2026-04-10",
            nodeId: "nod_01ARZ3NDEKTSV4RRFFQ69G5R61",
            input: { contentMarkdown: "w".repeat(150_000) },
          },
        },
      ],
    },
    token,
  );
  const syncDailyRejected =
    ((syncDailyAppendOver.json.results as Array<{ status?: string; errorCode?: string }>) ?? [])[0];
  const dailyMergedOver = await callMcpTool(baseUrl, token, "append_outline_node", {
    documentId: daily.document.id,
    parentNodeId: null,
    contentMarkdown: "w".repeat(150_000),
  });

  const tagDailyRes = await fetch(`${baseUrl}/api/v1/documents/daily/2026-04-11`, {
    method: "POST",
    signal: AbortSignal.timeout(5_000),
  });
  if (tagDailyRes.status !== 200 && tagDailyRes.status !== 201) return false;
  const tagDaily = (await tagDailyRes.json()) as { document: { id: string } };
  const dailyTagsSeed = await callMcpTool(baseUrl, token, "append_outline_node", {
    documentId: tagDaily.document.id,
    parentNodeId: null,
    contentMarkdown: makeInlineTags(199, "dt6"),
  });
  const dailyTagsOver = await callMcpTool(baseUrl, token, "append_outline_node", {
    documentId: tagDaily.document.id,
    parentNodeId: null,
    contentMarkdown: "#dt6_over1 #dt6_over2",
  });

  const threeByteTaskChar = new TextDecoder().decode(Uint8Array.from([0xe4, 0xbb, 0xbb]));
  const taskOk = await postJson(baseUrl, "/api/v1/tasks", {
    spaceId: DEFAULT_SPACE_IDS.inbox,
    title: threeByteTaskChar.repeat(TASK_TITLE_MAX_LENGTH),
    descriptionMarkdown: "d".repeat(TASK_DESCRIPTION_MARKDOWN_MAX_LENGTH),
    tags: makeTags(TASK_TAGS_MAX_COUNT, "tk6"),
  });
  const taskTitleOver = await postJson(baseUrl, "/api/v1/tasks", {
    spaceId: DEFAULT_SPACE_IDS.inbox,
    title: "t".repeat(TASK_TITLE_MAX_LENGTH + 1),
  });
  const taskDescOver = await postJson(baseUrl, "/api/v1/tasks", {
    spaceId: DEFAULT_SPACE_IDS.inbox,
    title: "Task desc over",
    descriptionMarkdown: "d".repeat(TASK_DESCRIPTION_MARKDOWN_MAX_LENGTH + 1),
  });
  const taskMergedTagsOver = await postJson(baseUrl, "/api/v1/tasks", {
    spaceId: DEFAULT_SPACE_IDS.inbox,
    title: "Quick tags #q6a #q6b",
    tags: makeTags(TASK_TAGS_MAX_COUNT - 1, "qt6"),
    parseQuickSyntax: true,
  });
  const mcpTaskOver = await callMcpTool(baseUrl, token, "manage_task", {
    action: "create",
    spaceId: DEFAULT_SPACE_IDS.inbox,
    title: "MCP task desc over",
    descriptionMarkdown: "m".repeat(TASK_DESCRIPTION_MARKDOWN_MAX_LENGTH + 1),
  });

  return (
    !noteOk.isError &&
    noteOver.isError &&
    !batchOk.isError &&
    restOutlineCreateOver.status === 400 &&
    mcpDocIdLessBatchOver.isError &&
    syncOutlineBatchOver.status === 200 &&
    syncOutlineRejected?.status === "rejected" &&
    syncOutlineRejected?.errorCode === "VALIDATION_ERROR" &&
    syncDailyAppendOver.status === 200 &&
    syncDailyRejected?.status === "rejected" &&
    syncDailyRejected?.errorCode === "VALIDATION_ERROR" &&
    dailyMergedOver.isError &&
    !dailyTagsSeed.isError &&
    dailyTagsOver.isError &&
    taskOk.status === 201 &&
    taskTitleOver.status === 400 &&
    taskDescOver.status === 400 &&
    taskMergedTagsOver.status === 400 &&
    mcpTaskOver.isError
  );
}

async function checkImportAndZipBomb(owner: InkadeClient, baseUrl: string): Promise<boolean> {
  const spaceId = DEFAULT_SPACE_IDS.research;
  const controlOk = await postJson(baseUrl, "/api/v1/import/commit", {
    format: "obsidian",
    filename: "r6-ok.zip",
    targetSpaceId: spaceId,
    payloadBase64: zipMarkdown({
      "ok.md": "---\ntitle: R6 Import Control\nkind: article\n---\n\nvalid\n",
    }),
  });
  if (controlOk.status !== 201) throw new Error("R6 import control failed");

  const target = await owner.documents.create({
    spaceId,
    kind: "article",
    title: "R6 Overwrite Target",
    contentMarkdown: "original",
    tags: makeTags(150, "ow6"),
  });
  const beforeCount = await countDocuments(baseUrl);

  const titleOver = await postJson(baseUrl, "/api/v1/import/commit", {
    format: "obsidian",
    filename: "r6-title-over.zip",
    targetSpaceId: spaceId,
    payloadBase64: zipMarkdown({
      "a.md": "---\ntitle: Benign\nkind: article\n---\n\nbody\n",
      "z.md": `---\ntitle: ${"T".repeat(DOCUMENT_TITLE_MAX_LENGTH + 1)}\nkind: article\n---\n\nbody\n`,
    }),
  });
  const overwriteTagsOver = await postJson(baseUrl, "/api/v1/import/commit", {
    format: "obsidian",
    filename: "r6-ow-tags.zip",
    targetSpaceId: spaceId,
    conflictPolicy: "overwrite",
    payloadBase64: zipMarkdown({
      "ow.md": `---\ntitle: R6 Overwrite Target\nkind: article\ntags: [${makeTags(51, "in6").join(", ")}]\n---\n\nnew\n`,
    }),
  });

  const bombEntries: Record<string, Uint8Array> = {};
  const zeroBlock = new Uint8Array(64 * 1024);
  for (let i = 0; i < 120; i += 1) {
    bombEntries[`zero-${i}.md`] = zeroBlock;
  }
  const bombB64 = Buffer.from(zipSync(bombEntries, { level: 1 })).toString("base64");
  const bombPreview = await postJson(baseUrl, "/api/v1/import/preview", {
    format: "obsidian",
    filename: "r6-bomb.zip",
    targetSpaceId: spaceId,
    payloadBase64: bombB64,
  });
  const bombCommit = await postJson(baseUrl, "/api/v1/import/commit", {
    format: "obsidian",
    filename: "r6-bomb.zip",
    targetSpaceId: spaceId,
    payloadBase64: bombB64,
  });

  const afterCount = await countDocuments(baseUrl);
  const targetAfter = await owner.documents.get(target.id);
  return (
    titleOver.status === 400 &&
    overwriteTagsOver.status === 400 &&
    bombPreview.status === 400 &&
    bombCommit.status === 400 &&
    afterCount === beforeCount &&
    targetAfter.version === target.version
  );
}

export async function verifyWriteLimits(owner: InkadeClient, baseUrl: string) {
  const { rawToken } = await owner.tokens.create({
    name: "Release write-limits probe",
    scope: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    },
  });
  if (!rawToken) throw new Error("Missing R6 probe token");

  const restAndMcpFinalLimits = await checkRestAndMcpDocs(owner, baseUrl, rawToken);
  const dailyAndTaskNoteLimits = await checkDailyAndTasks(baseUrl, rawToken);
  const importFinalLimitsAndZipBomb = await checkImportAndZipBomb(owner, baseUrl);

  return {
    control: true,
    surface: "http + mcp",
    checks: {
      restAndMcpFinalLimits,
      dailyAndTaskNoteLimits,
      importFinalLimitsAndZipBomb,
    },
  };
}
