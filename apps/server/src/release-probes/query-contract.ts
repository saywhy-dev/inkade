import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asUserId, resolveScopeForWorkspaceRole } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../app.ts";
import type { Principal } from "../types.ts";

interface QueryContractProbeResult {
  readonly control: boolean;
  readonly checks: {
    readonly objectsListRejectsUnknownAndNullLiteral: boolean;
    readonly documentPatchTriStateNullClears: boolean;
    readonly taskPatchTriStateNullClears: boolean;
  };
}

interface ParsedErrorEnvelope {
  readonly error?: { readonly code?: string };
}

interface ParsedObjectListEnvelope {
  readonly objects?: readonly { readonly id: string }[];
  readonly nextCursor?: string | null;
}

interface ParsedDocumentEnvelope {
  readonly document?: {
    readonly id: string;
    readonly title: string;
    readonly icon?: string | null | undefined;
    readonly docStatus?: string | null | undefined;
    readonly sourceUrl?: string | null | undefined;
  };
}

interface ParsedTaskEnvelope {
  readonly task?: {
    readonly id: string;
    readonly title: string;
    readonly scheduledDate: string | null;
    readonly dueDate: string | null;
    readonly estimate: number | null;
    readonly assigneeId: string | null;
  };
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

async function withIsolatedApp<T>(
  dir: string,
  run: (instance: ReturnType<typeof createInkadeApp>) => Promise<T>,
): Promise<T> {
  const dataDir = join(dir, `query-contract-${randomUUID().slice(0, 8)}`);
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
  instance: ReturnType<typeof createInkadeApp>,
  path: string,
  init?: { readonly method?: string; readonly body?: unknown },
): Promise<{ readonly status: number; readonly json: T }> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const res = await instance.fetch(
    new Request(`http://inkade.test${path}`, {
      method: init?.method ?? "GET",
      headers,
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    }),
  );
  const json = (await res.json()) as T;
  return { status: res.status, json };
}

async function isValidationError(
  instance: ReturnType<typeof createInkadeApp>,
  path: string,
  init?: { readonly method?: string; readonly body?: unknown },
): Promise<boolean> {
  const res = await reqJson<ParsedErrorEnvelope>(instance, path, init);
  return res.status === 400 && res.json.error?.code === "VALIDATION_ERROR";
}

async function checkDocumentPatchTriState(
  instance: ReturnType<typeof createInkadeApp>,
): Promise<boolean> {
  const sourceUrl = "https://example.com/query-contract";
  const created = await reqJson<ParsedDocumentEnvelope>(instance, "/api/v1/documents", {
    method: "POST",
    body: {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "QC Doc",
      icon: "book",
      docStatus: "draft",
      sourceUrl,
      contentMarkdown: "Query contract body",
    },
  });
  const doc = created.json.document;
  if (
    created.status !== 201 ||
    !doc ||
    doc.title !== "QC Doc" ||
    doc.icon !== "book" ||
    doc.docStatus !== "draft" ||
    doc.sourceUrl !== sourceUrl
  ) {
    return false;
  }

  const omitted = await reqJson<ParsedDocumentEnvelope>(instance, `/api/v1/documents/${doc.id}`, {
    method: "PATCH",
    body: { title: "QC Doc v2" },
  });
  if (
    omitted.status !== 200 ||
    omitted.json.document?.title !== "QC Doc v2" ||
    omitted.json.document.icon !== "book" ||
    omitted.json.document.docStatus !== "draft" ||
    omitted.json.document.sourceUrl !== sourceUrl
  ) {
    return false;
  }

  const cleared = await reqJson<ParsedDocumentEnvelope>(instance, `/api/v1/documents/${doc.id}`, {
    method: "PATCH",
    body: { icon: null, docStatus: null, sourceUrl: null },
  });
  const reloaded = await reqJson<ParsedDocumentEnvelope>(instance, `/api/v1/documents/${doc.id}`);
  const persistedRow = instance.kernel.sqlite
    .query<
      { icon: string | null; doc_status: string | null; source_url: string | null },
      [string]
    >("SELECT icon, doc_status, source_url FROM documents WHERE id = ?")
    .get(doc.id);
  const invalidUrl = await isValidationError(instance, `/api/v1/documents/${doc.id}`, {
    method: "PATCH",
    body: { sourceUrl: "javascript:alert(1)" },
  });
  const invalidStatus = await isValidationError(instance, `/api/v1/documents/${doc.id}`, {
    method: "PATCH",
    body: { docStatus: "bogus" },
  });

  const clearedDoc = cleared.json.document;
  const reloadedDoc = reloaded.json.document;
  return (
    cleared.status === 200 &&
    clearedDoc !== undefined &&
    Object.prototype.hasOwnProperty.call(clearedDoc, "icon") &&
    Object.prototype.hasOwnProperty.call(clearedDoc, "docStatus") &&
    Object.prototype.hasOwnProperty.call(clearedDoc, "sourceUrl") &&
    clearedDoc.icon === null &&
    clearedDoc.docStatus === null &&
    clearedDoc.sourceUrl === null &&
    clearedDoc.title === "QC Doc v2" &&
    reloaded.status === 200 &&
    reloadedDoc !== undefined &&
    Object.prototype.hasOwnProperty.call(reloadedDoc, "icon") &&
    Object.prototype.hasOwnProperty.call(reloadedDoc, "docStatus") &&
    Object.prototype.hasOwnProperty.call(reloadedDoc, "sourceUrl") &&
    reloadedDoc.icon === null &&
    reloadedDoc.docStatus === null &&
    reloadedDoc.sourceUrl === null &&
    persistedRow?.icon === null &&
    persistedRow.doc_status === null &&
    persistedRow.source_url === null &&
    invalidUrl &&
    invalidStatus
  );
}

async function checkTaskPatchTriState(
  instance: ReturnType<typeof createInkadeApp>,
): Promise<boolean> {
  const created = await reqJson<ParsedTaskEnvelope>(instance, "/api/v1/tasks", {
    method: "POST",
    body: {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "QC Task",
      scheduledDate: "2026-07-10",
      dueDate: "2026-07-12",
      estimate: 3,
      assigneeId: "usr_qc_assignee",
    },
  });
  const task = created.json.task;
  if (
    created.status !== 201 ||
    !task ||
    task.title !== "QC Task" ||
    task.scheduledDate !== "2026-07-10" ||
    task.dueDate !== "2026-07-12" ||
    task.estimate !== 3 ||
    task.assigneeId !== "usr_qc_assignee"
  ) {
    return false;
  }

  const omitted = await reqJson<ParsedTaskEnvelope>(instance, `/api/v1/tasks/${task.id}`, {
    method: "PATCH",
    body: { title: "QC Task v2" },
  });
  if (
    omitted.status !== 200 ||
    omitted.json.task?.title !== "QC Task v2" ||
    omitted.json.task.scheduledDate !== "2026-07-10" ||
    omitted.json.task.dueDate !== "2026-07-12" ||
    omitted.json.task.estimate !== 3 ||
    omitted.json.task.assigneeId !== "usr_qc_assignee"
  ) {
    return false;
  }

  const cleared = await reqJson<ParsedTaskEnvelope>(instance, `/api/v1/tasks/${task.id}`, {
    method: "PATCH",
    body: { scheduledDate: null, dueDate: null, estimate: null, assigneeId: null },
  });
  const reloaded = await reqJson<ParsedTaskEnvelope>(instance, `/api/v1/tasks/${task.id}`);
  const invalidDate = await isValidationError(instance, `/api/v1/tasks/${task.id}`, {
    method: "PATCH",
    body: { scheduledDate: "not-a-date" },
  });

  return (
    cleared.status === 200 &&
    cleared.json.task?.title === "QC Task v2" &&
    cleared.json.task.scheduledDate === null &&
    cleared.json.task.dueDate === null &&
    cleared.json.task.estimate === null &&
    cleared.json.task.assigneeId === null &&
    reloaded.status === 200 &&
    reloaded.json.task?.scheduledDate === null &&
    reloaded.json.task.dueDate === null &&
    reloaded.json.task.estimate === null &&
    reloaded.json.task.assigneeId === null &&
    invalidDate
  );
}

/**
 * Verifies the `R8` `queryContractR8` contract against an isolated HTTP app instance:
 * strict `GET /api/v1/objects` filtering plus document/task PATCH explicit-`null` tri-state.
 */
export async function verifyQueryContract(dir: string): Promise<QueryContractProbeResult> {
  return withIsolatedApp(dir, async (instance) => {
    const owner = makeOwner();
    await instance.services.objectTypes.createType(owner, {
      typeId: "custom:qc_probe",
      name: "Query Contract Probe",
      pluralName: "Query Contract Probes",
      allowAgentWrite: true,
    });

    const alphaOne = await instance.services.objects.createObject(owner, {
      typeId: "custom:qc_probe",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Alpha One",
    });
    const alphaTwo = await instance.services.objects.createObject(owner, {
      typeId: "custom:qc_probe",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Alpha Two",
    });
    const inboxObj = await instance.services.objects.createObject(owner, {
      typeId: "custom:qc_probe",
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Inbox Beta",
    });
    await instance.kernel.object.replaceTagsForEntity(
      owner.workspaceId,
      DEFAULT_SPACE_IDS.research,
      { entityType: alphaOne.typeId, entityId: alphaOne.id },
      ["alpha"],
    );
    await instance.kernel.object.replaceTagsForEntity(
      owner.workspaceId,
      DEFAULT_SPACE_IDS.research,
      { entityType: alphaTwo.typeId, entityId: alphaTwo.id },
      ["alpha", "beta"],
    );
    await instance.kernel.object.replaceTagsForEntity(
      owner.workspaceId,
      DEFAULT_SPACE_IDS.inbox,
      { entityType: inboxObj.typeId, entityId: inboxObj.id },
      ["beta"],
    );

    const allIds = [alphaOne.id, alphaTwo.id, inboxObj.id].sort();
    const researchIds = [alphaOne.id, alphaTwo.id].sort();

    // Positive control: omitted filters, spaceId, tags, and limit pagination behave as documented.
    const omittedRes = await reqJson<ParsedObjectListEnvelope>(instance, "/api/v1/objects");
    const spaceRes = await reqJson<ParsedObjectListEnvelope>(
      instance,
      `/api/v1/objects?spaceId=${encodeURIComponent(DEFAULT_SPACE_IDS.research)}`,
    );
    const tagRes = await reqJson<ParsedObjectListEnvelope>(
      instance,
      "/api/v1/objects?tags=alpha",
    );
    const pagedRes = await reqJson<ParsedObjectListEnvelope>(
      instance,
      "/api/v1/objects?typeId=custom%3Aqc_probe&limit=1",
    );

    const readIds = (list: ParsedObjectListEnvelope["objects"]): readonly string[] =>
      list ? list.map((item) => item.id).sort() : [];
    const returnedAllIds = readIds(omittedRes.json.objects);
    const returnedSpaceIds = readIds(spaceRes.json.objects);
    const returnedTagIds = readIds(tagRes.json.objects);
    const controlOk =
      omittedRes.status === 200 &&
      JSON.stringify(returnedAllIds) === JSON.stringify(allIds) &&
      spaceRes.status === 200 &&
      JSON.stringify(returnedSpaceIds) === JSON.stringify(researchIds) &&
      tagRes.status === 200 &&
      JSON.stringify(returnedTagIds) === JSON.stringify(researchIds) &&
      pagedRes.status === 200 &&
      Array.isArray(pagedRes.json.objects) &&
      pagedRes.json.objects.length === 1 &&
      typeof pagedRes.json.nextCursor === "string" &&
      pagedRes.json.nextCursor.length > 0;

    if (!controlOk) {
      return {
        control: false,
        checks: {
          objectsListRejectsUnknownAndNullLiteral: false,
          documentPatchTriStateNullClears: false,
          taskPatchTriStateNullClears: false,
        },
      };
    }

    const rejectUnknown = await isValidationError(instance, "/api/v1/objects?unknown=1");
    const rejectEmptyTags = await isValidationError(instance, "/api/v1/objects?tags=");
    const rejectNullSpace = await isValidationError(instance, "/api/v1/objects?spaceId=null");
    const rejectZeroLimit = await isValidationError(instance, "/api/v1/objects?limit=0");
    const objectsListRejectsUnknownAndNullLiteral =
      rejectUnknown &&
      rejectEmptyTags &&
      rejectNullSpace &&
      rejectZeroLimit &&
      JSON.stringify(returnedAllIds) === JSON.stringify(allIds);

    const documentPatchTriStateNullClears = await checkDocumentPatchTriState(instance);
    const taskPatchTriStateNullClears = await checkTaskPatchTriState(instance);

    return {
      control: true,
      checks: {
        objectsListRejectsUnknownAndNullLiteral,
        documentPatchTriStateNullClears,
        taskPatchTriStateNullClears,
      },
    };
  });
}

if (import.meta.main) {
  const timer = setTimeout(() => process.exit(124), 60_000);
  const dir = mkdtempSync(join(tmpdir(), "inkade-query-contract-probe-"));
  let exitCode = 0;
  try {
    const out = await verifyQueryContract(dir);
    console.log(JSON.stringify(out, null, 2));
    if (!out.control || !Object.values(out.checks).every(Boolean)) {
      exitCode = 1;
    }
  } catch (err) {
    exitCode = 1;
    console.error("Query contract probe failed:", err);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearTimeout(timer);
    process.exit(exitCode);
  }
}
