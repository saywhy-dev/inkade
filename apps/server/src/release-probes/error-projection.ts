import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  asDocumentId,
  asTaskId,
  asUserId,
  createClientDeterministicId,
  ID_PREFIXES,
  INKADE_ERROR_CATEGORIES,
  isInkadeError,
  resolveScopeForWorkspaceRole,
  SYNC_MAX_PROTOCOL_VERSION,
  type AuditUndoPayload,
  type DocumentId,
  type EntityType,
  type SyncMutationOp,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../app.ts";
import { mcpFailure } from "../mcp/errors.ts";
import {
  IMPORT_DIAGNOSTIC_ERROR_CATEGORY,
  resolveImportDiagnosticCategory,
} from "../services/import/diagnostics.ts";
import { mapMutationErrorToRejectedResult } from "../services/sync/sync-push-aliases.ts";
import type { Principal } from "../types.ts";

interface ProbeResult {
  readonly control: boolean;
  readonly checks: Record<string, boolean>;
}

function requireTrashGeneration(doc: { readonly trashGeneration?: string | null | undefined }): string {
  if (!doc.trashGeneration) {
    throw new Error("Expected trashed document to have trashGeneration");
  }
  return doc.trashGeneration;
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

interface ParsedMcpToolPayload {
  readonly error?: { readonly code?: string; readonly message?: string; readonly fix?: string };
  readonly executionStatus?: string;
}

function parseMcpToolPayload(raw: string | undefined): ParsedMcpToolPayload {
  if (typeof raw !== "string" || raw.length === 0) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) return {};
  const rec = parsed as Record<string, unknown>;
  const errObj =
    typeof rec.error === "object" && rec.error !== null
      ? (rec.error as Record<string, unknown>)
      : null;
  return {
    ...(errObj
      ? {
          error: {
            ...(typeof errObj.code === "string" ? { code: errObj.code } : {}),
            ...(typeof errObj.message === "string" ? { message: errObj.message } : {}),
            ...(typeof errObj.fix === "string" ? { fix: errObj.fix } : {}),
          },
        }
      : {}),
    ...(typeof rec.executionStatus === "string" ? { executionStatus: rec.executionStatus } : {}),
  };
}

async function callMcpTool(
  instance: ReturnType<typeof createInkadeApp>,
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await instance.fetch(
    new Request("http://inkade.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
  };
  const payload = parseMcpToolPayload(body.result?.content?.[0]?.text);
  return { status: res.status, isError: body.result?.isError === true, payload };
}

async function pushLifecycle(
  instance: ReturnType<typeof createInkadeApp>,
  token: string,
  op: SyncMutationOp,
) {
  const clientId = `cli_b1_${randomUUID().slice(0, 8)}`;
  const res = await instance.fetch(
    new Request("http://inkade.test/api/v1/sync/push", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        clientId,
        mutations: [
          {
            mutationId: `mut_b1_${randomUUID().slice(0, 8)}`,
            clientId,
            clientSeq: 1,
            partitionKey: `b1:${randomUUID().slice(0, 8)}`,
            createdAt: new Date().toISOString(),
            op,
          },
        ],
      }),
    }),
  );
  const body = (await res.json()) as {
    results?: Array<{ status: string; errorCode?: string; errorMessage?: string }>;
  };
  return body.results?.[0];
}

async function withIsolatedApp<T>(
  dir: string,
  run: (instance: ReturnType<typeof createInkadeApp>) => Promise<T>,
): Promise<T> {
  const dataDir = join(dir, `error-projection-${randomUUID().slice(0, 8)}`);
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

type ProbeApp = ReturnType<typeof createInkadeApp>;

async function jsonErr(res: Response) {
  return ((await res.json()) as { error?: { code?: string; details?: { reason?: string } } }).error;
}

async function runErrorProjectionControl(
  instance: ProbeApp,
  owner: Principal,
  visibleSpace: typeof DEFAULT_SPACE_IDS.research,
): Promise<boolean> {
  const ctrlDoc = await instance.services.document.createDocument(owner, {
    spaceId: visibleSpace,
    kind: "article",
    title: "Ctrl Doc",
    contentMarkdown: "ctrl",
  });
  const ctrlTrashed = await instance.services.document.trashDocument(owner, ctrlDoc.id);
  const ctrlGen = requireTrashGeneration(ctrlTrashed);
  const ctrlDocDel = await instance.fetch(
    new Request(
      `http://inkade.test/api/v1/documents/${ctrlDoc.id}?hard=true&expectedTrashGeneration=${ctrlGen}`,
      { method: "DELETE" },
    ),
  );
  const ctrlTask = await instance.services.task.createTask(owner, {
    spaceId: visibleSpace,
    title: "Ctrl Task",
  });
  const ctrlTaskDel = await instance.fetch(
    new Request(`http://inkade.test/api/v1/tasks/${ctrlTask.id}?hard=true`, { method: "DELETE" }),
  );
  const ctrlObj = await instance.services.objects.createObject(owner, {
    typeId: "custom:b1_probe",
    spaceId: visibleSpace,
    title: "Ctrl Obj",
  });
  const ctrlObjDel = await instance.fetch(
    new Request(`http://inkade.test/api/v1/objects/${ctrlObj.id}/hard-delete`, { method: "POST" }),
  );
  return ctrlDocDel.status === 200 && ctrlTaskDel.status === 200 && ctrlObjDel.status === 200;
}

async function setupErrorProjectionFixtures(
  instance: ProbeApp,
  owner: Principal,
  visibleSpace: typeof DEFAULT_SPACE_IDS.research,
  secretSpaceId: typeof DEFAULT_SPACE_IDS.research,
) {
  const visActiveDoc = await instance.services.document.createDocument(owner, {
    spaceId: visibleSpace,
    kind: "article",
    title: "Vis Active Doc",
    contentMarkdown: "active keep me",
  });
  const visDoc = await instance.services.document.createDocument(owner, {
    spaceId: visibleSpace,
    kind: "article",
    title: "Vis Doc",
    contentMarkdown: "keep me",
  });
  const visGen = requireTrashGeneration(await instance.services.document.trashDocument(owner, visDoc.id));
  const hidDoc = await instance.services.document.createDocument(owner, {
    spaceId: secretSpaceId,
    kind: "article",
    title: "Hid Doc",
    contentMarkdown: "secret",
  });
  const hidGen = requireTrashGeneration(await instance.services.document.trashDocument(owner, hidDoc.id));
  const tagDoc = await instance.services.document.createDocument(owner, {
    spaceId: visibleSpace,
    kind: "article",
    title: "Tag Hid Doc",
    contentMarkdown: "private",
    tags: ["private"],
  });
  const tagGen = requireTrashGeneration(await instance.services.document.trashDocument(owner, tagDoc.id));

  const visTask = await instance.services.task.createTask(owner, { spaceId: visibleSpace, title: "Vis Task" });
  const hidTask = await instance.services.task.createTask(owner, { spaceId: secretSpaceId, title: "Hid Task" });
  const tagTask = await instance.services.task.createTask(owner, {
    spaceId: visibleSpace,
    title: "Tag Hid Task",
    tags: ["private"],
  });

  const visObj = await instance.services.objects.createObject(owner, {
    typeId: "custom:b1_probe",
    spaceId: visibleSpace,
    title: "Vis Obj",
  });
  const hidObj = await instance.services.objects.createObject(owner, {
    typeId: "custom:b1_probe",
    spaceId: secretSpaceId,
    title: "Hid Obj",
  });
  const tagObj = await instance.services.objects.createObject(owner, {
    typeId: "custom:b1_probe",
    spaceId: visibleSpace,
    title: "Tag Hid Obj",
  });
  await instance.kernel.object.replaceTagsForEntity(
    owner.workspaceId,
    visibleSpace,
    { entityType: tagObj.typeId, entityId: tagObj.id },
    ["private"],
  );
  const hidProj = await instance.services.project.createProject(owner, {
    spaceId: secretSpaceId,
    name: "Hid Proj",
  });

  const ownerAdminTok = await instance.services.token.createToken(owner, {
    name: "b1-owner-admin",
    scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
  });
  const denyAdmin = await instance.services.token.createToken(owner, {
    name: "b1-deny-admin",
    scope: {
      permission: "admin",
      spaceIds: [visibleSpace],
      includeDescendants: true,
      tagAllowlist: ["public"],
      denyHardDelete: true,
    },
  });
  const denyAllTags = await instance.services.token.createToken(owner, {
    name: "b1-deny-all-tags",
    scope: { permission: "admin", spaceIds: [visibleSpace], includeDescendants: true, denyHardDelete: true },
  });
  const restrictedAdmin = await instance.services.token.createToken(owner, {
    name: "b1-restricted-admin",
    scope: { permission: "admin", spaceIds: [visibleSpace], includeDescendants: true, denyHardDelete: false },
  });
  const readDeny = await instance.services.token.createToken(owner, {
    name: "b1-read-deny",
    scope: { permission: "read", spaceIds: [visibleSpace], includeDescendants: true, denyHardDelete: true },
  });
  const readAllow = await instance.services.token.createToken(owner, {
    name: "b1-read-allow",
    scope: { permission: "read", spaceIds: [visibleSpace], includeDescendants: true, denyHardDelete: false },
  });
  const writeAllow = await instance.services.token.createToken(owner, {
    name: "b1-write-allow",
    scope: { permission: "write", spaceIds: [visibleSpace], includeDescendants: true, denyHardDelete: false },
  });
  const publicWrite = await instance.services.token.createToken(owner, {
    name: "b1-public-write",
    scope: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      tagAllowlist: ["public"],
      denyHardDelete: true,
    },
  });
  const readAll = await instance.services.token.createToken(owner, {
    name: "b1-read-all",
    scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
  });

  return {
    visActiveDoc,
    visDoc,
    visGen,
    hidDoc,
    hidGen,
    tagDoc,
    tagGen,
    visTask,
    hidTask,
    tagTask,
    visObj,
    hidObj,
    tagObj,
    hidProj,
    ownerAdminTok,
    denyAdmin,
    denyAllTags,
    restrictedAdmin,
    readDeny,
    readAllow,
    writeAllow,
    publicWrite,
    readAll,
  };
}

type ErrorProjectionFixtures = Awaited<ReturnType<typeof setupErrorProjectionFixtures>>;

async function checkDocRestDenyAndHidden(
  instance: ProbeApp,
  owner: Principal,
  f: ErrorProjectionFixtures,
  wrongUuid: string,
  absentDocId: DocumentId,
): Promise<boolean> {
  const docDenyRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/documents/${f.visDoc.id}?hard=true&expectedTrashGeneration=${f.visGen}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.denyAllTags.rawToken}` },
    }),
  );
  const docHidRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/documents/${f.hidDoc.id}?hard=true&expectedTrashGeneration=${wrongUuid}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.denyAllTags.rawToken}` },
    }),
  );
  const docTagRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/documents/${f.tagDoc.id}?hard=true&expectedTrashGeneration=${f.tagGen}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.denyAdmin.rawToken}` },
    }),
  );
  const docAbsentRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/documents/${absentDocId}?hard=true&expectedTrashGeneration=${wrongUuid}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.denyAllTags.rawToken}` },
    }),
  );
  const docHidText = await docHidRes.text();
  const docDenyErr = await jsonErr(docDenyRes);
  const docTagErr = await jsonErr(docTagRes);
  const docAbsentErr = await jsonErr(docAbsentRes);
  return (
    docDenyRes.status === 403 &&
    docDenyErr?.code === "HARD_DELETE_BLOCKED" &&
    docHidRes.status === 404 &&
    f.hidGen.length > 0 &&
    !docHidText.includes(f.hidGen) &&
    docTagRes.status === 404 &&
    docTagErr?.code === "NOT_FOUND" &&
    docAbsentRes.status === 404 &&
    docAbsentErr?.code === "NOT_FOUND" &&
    (await instance.kernel.proseTree.getDocumentById(owner.workspaceId, f.visDoc.id)) !== null
  );
}

async function checkTaskRestDenyAndHidden(
  instance: ProbeApp,
  owner: Principal,
  f: ErrorProjectionFixtures,
): Promise<boolean> {
  const taskDenyRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/tasks/${f.visTask.id}?hard=true`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.readDeny.rawToken}` },
    }),
  );
  const taskReadAllowRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/tasks/${f.visTask.id}?hard=true`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.readAllow.rawToken}` },
    }),
  );
  const taskHidRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/tasks/${f.hidTask.id}?hard=true`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.denyAllTags.rawToken}` },
    }),
  );
  const taskTagRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/tasks/${f.tagTask.id}?hard=true`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${f.denyAdmin.rawToken}` },
    }),
  );
  return (
    taskDenyRes.status === 403 &&
    (await jsonErr(taskDenyRes))?.code === "HARD_DELETE_BLOCKED" &&
    taskReadAllowRes.status === 403 &&
    (await jsonErr(taskReadAllowRes))?.code === "FORBIDDEN" &&
    taskHidRes.status === 404 &&
    taskTagRes.status === 404 &&
    (await instance.kernel.work.getTaskById(owner.workspaceId, f.visTask.id)) !== null
  );
}

async function checkObjectRestAndMcpDenyAndHidden(
  instance: ProbeApp,
  owner: Principal,
  f: ErrorProjectionFixtures,
): Promise<boolean> {
  const objRestDeny = await instance.fetch(
    new Request(`http://inkade.test/api/v1/objects/${f.visObj.id}/hard-delete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.denyAllTags.rawToken}` },
    }),
  );
  const objRestHid = await instance.fetch(
    new Request(`http://inkade.test/api/v1/objects/${f.hidObj.id}/hard-delete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.denyAllTags.rawToken}` },
    }),
  );
  const objRestTag = await instance.fetch(
    new Request(`http://inkade.test/api/v1/objects/${f.tagObj.id}/hard-delete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.denyAdmin.rawToken}` },
    }),
  );
  const objMcpDeny = await callMcpTool(instance, f.denyAllTags.rawToken, "manage_object", {
    action: "hard_delete",
    objectId: f.visObj.id,
  });
  const objMcpHid = await callMcpTool(instance, f.denyAllTags.rawToken, "manage_object", {
    action: "hard_delete",
    objectId: f.hidObj.id,
  });
  const objMcpTag = await callMcpTool(instance, f.denyAdmin.rawToken, "manage_object", {
    action: "hard_delete",
    objectId: f.tagObj.id,
  });
  return (
    objRestDeny.status === 403 &&
    (await jsonErr(objRestDeny))?.code === "HARD_DELETE_BLOCKED" &&
    objRestHid.status === 404 &&
    objRestTag.status === 404 &&
    objMcpDeny.isError &&
    objMcpDeny.payload.error?.code === "HARD_DELETE_BLOCKED" &&
    objMcpHid.isError &&
    objMcpHid.payload.error?.code === "NOT_FOUND" &&
    objMcpTag.isError &&
    objMcpTag.payload.error?.code === "NOT_FOUND" &&
    (await instance.services.objects.getObject(owner, f.visObj.id)).id === f.visObj.id
  );
}

async function checkMcpNoDocTaskHardDeleteBypass(
  instance: ProbeApp,
  f: ErrorProjectionFixtures,
): Promise<boolean> {
  const listRes = await instance.fetch(
    new Request("http://inkade.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${f.ownerAdminTok.rawToken}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
  const listBody = (await listRes.json()) as {
    result?: { tools?: Array<{ name: string; inputSchema?: { properties?: { action?: { enum?: string[] } } } }> };
  };
  const tools = Array.isArray(listBody.result?.tools) ? listBody.result.tools : [];
  const taskTool = tools.find((tool) => tool.name === "manage_task");
  const taskActions = Array.isArray(taskTool?.inputSchema?.properties?.action?.enum)
    ? taskTool.inputSchema.properties.action.enum
    : [];
  const noBypassTool =
    !tools.some((tool) => /hard_delete/i.test(tool.name)) &&
    !taskActions.includes("hard_delete");
  const mcpTrashHid = await callMcpTool(instance, f.denyAllTags.rawToken, "trash_document", {
    documentId: f.hidDoc.id,
  });
  const mcpTaskDelHid = await callMcpTool(instance, f.denyAllTags.rawToken, "manage_task", {
    action: "delete",
    taskId: f.hidTask.id,
  });
  return (
    noBypassTool &&
    mcpTrashHid.isError &&
    mcpTrashHid.payload.error?.code === "NOT_FOUND" &&
    mcpTaskDelHid.isError &&
    mcpTaskDelHid.payload.error?.code === "NOT_FOUND"
  );
}

async function checkSyncHardDeleteConsistent(
  instance: ProbeApp,
  owner: Principal,
  f: ErrorProjectionFixtures,
  wrongUuid: string,
  absentDocId: DocumentId,
  absentTaskId: ErrorProjectionFixtures["visTask"]["id"],
  absentObjId: ErrorProjectionFixtures["visObj"]["id"],
): Promise<boolean> {
  const sDocDeny = await pushLifecycle(instance, f.denyAllTags.rawToken, {
    op: "object.lifecycle",
    entityType: "document",
    entityId: f.visDoc.id,
    transition: "hard_delete",
    transitionParams: { expectedTrashGeneration: f.visGen },
  });
  const sTaskDeny = await pushLifecycle(instance, f.denyAllTags.rawToken, {
    op: "object.lifecycle",
    entityType: "task",
    entityId: f.visTask.id,
    transition: "hard_delete",
  });
  const sObjDeny = await pushLifecycle(instance, f.denyAllTags.rawToken, {
    op: "object.lifecycle",
    entityType: "custom:b1_probe",
    entityId: f.visObj.id,
    transition: "hard_delete",
  });
  const sDocHid = await pushLifecycle(instance, f.restrictedAdmin.rawToken, {
    op: "object.lifecycle",
    entityType: "document",
    entityId: f.hidDoc.id,
    transition: "hard_delete",
    transitionParams: { expectedTrashGeneration: wrongUuid },
  });
  const sTaskHid = await pushLifecycle(instance, f.restrictedAdmin.rawToken, {
    op: "object.lifecycle",
    entityType: "task",
    entityId: f.hidTask.id,
    transition: "hard_delete",
  });
  const sObjHid = await pushLifecycle(instance, f.restrictedAdmin.rawToken, {
    op: "object.lifecycle",
    entityType: "custom:b1_probe",
    entityId: f.hidObj.id,
    transition: "hard_delete",
  });
  const sDocAbsR = await pushLifecycle(instance, f.restrictedAdmin.rawToken, {
    op: "object.lifecycle",
    entityType: "document",
    entityId: absentDocId,
    transition: "hard_delete",
    transitionParams: { expectedTrashGeneration: wrongUuid },
  });
  const sTaskAbsR = await pushLifecycle(instance, f.restrictedAdmin.rawToken, {
    op: "object.lifecycle",
    entityType: "task",
    entityId: absentTaskId,
    transition: "hard_delete",
  });
  const sObjAbsR = await pushLifecycle(instance, f.restrictedAdmin.rawToken, {
    op: "object.lifecycle",
    entityType: "custom:b1_probe",
    entityId: absentObjId,
    transition: "hard_delete",
  });
  const sDocAbsO = await pushLifecycle(instance, f.ownerAdminTok.rawToken, {
    op: "object.lifecycle",
    entityType: "document",
    entityId: absentDocId,
    transition: "hard_delete",
    transitionParams: { expectedTrashGeneration: wrongUuid },
  });
  const sTaskNonAdmin = await pushLifecycle(instance, f.writeAllow.rawToken, {
    op: "object.lifecycle",
    entityType: "task",
    entityId: f.visTask.id,
    transition: "hard_delete",
  });
  return (
    sDocDeny?.errorCode === "HARD_DELETE_BLOCKED" &&
    sTaskDeny?.errorCode === "HARD_DELETE_BLOCKED" &&
    sObjDeny?.errorCode === "HARD_DELETE_BLOCKED" &&
    sDocHid?.errorCode === "NOT_FOUND" &&
    sTaskHid?.errorCode === "NOT_FOUND" &&
    sObjHid?.errorCode === "NOT_FOUND" &&
    sDocAbsR?.errorCode === "NOT_FOUND" &&
    sTaskAbsR?.errorCode === "NOT_FOUND" &&
    sObjAbsR?.errorCode === "NOT_FOUND" &&
    sDocAbsO?.status === "applied" &&
    sTaskNonAdmin?.errorCode === "FORBIDDEN" &&
    (await instance.kernel.work.getTaskById(owner.workspaceId, f.visTask.id)) !== null
  );
}

async function checkAuditRollbackDenyAndHidden(
  instance: ProbeApp,
  owner: Principal,
  f: ErrorProjectionFixtures,
  visibleSpace: typeof DEFAULT_SPACE_IDS.research,
  secretSpaceId: typeof DEFAULT_SPACE_IDS.research,
): Promise<boolean> {
  const scopedDenyPrincipal: Principal = {
    kind: "token",
    tokenId: f.readDeny.token.id,
    tokenName: f.readDeny.token.name,
    workspaceId: owner.workspaceId,
    scope: f.readDeny.token.scope,
    actorType: "agent",
    actorId: f.readDeny.token.id,
  };
  const mkLog = (input: {
    action: string;
    spaceId: typeof visibleSpace;
    entityType:
      | Extract<EntityType, "document">
      | Extract<EntityType, "task">
      | Extract<EntityType, "project">
      | Extract<EntityType, "space">;
    entityId: string;
    documentId?: DocumentId;
    undoPayload?: AuditUndoPayload;
  }) =>
    instance.kernel.syncAudit.createAuditLog(owner.workspaceId, {
      principalKind: "user",
      transport: "rest",
      action: input.action,
      resource: `${input.entityType}:${input.entityId}`,
      spaceId: input.spaceId,
      documentId: input.documentId ?? null,
      entityType: input.entityType,
      entityId: input.entityId,
      decision: "allowed",
      reversible: true,
      ...(input.undoPayload ? { undoPayload: input.undoPayload } : {}),
    });
  const logDoc = await mkLog({ action: "document.create", spaceId: visibleSpace, entityType: "document", entityId: f.visDoc.id, documentId: f.visDoc.id });
  const logTask = await mkLog({ action: "task.create", spaceId: secretSpaceId, entityType: "task", entityId: f.hidTask.id, undoPayload: { kind: "task_delete", taskId: f.hidTask.id } });
  const logProj = await mkLog({ action: "project.create", spaceId: secretSpaceId, entityType: "project", entityId: f.hidProj.id, undoPayload: { kind: "project_delete", projectId: f.hidProj.id } });
  const logSpace = await mkLog({ action: "space.create", spaceId: secretSpaceId, entityType: "space", entityId: secretSpaceId });
  const codeOf = async (
    id: typeof logDoc.id,
    options?: { readonly purgeCreated?: boolean },
  ): Promise<string> => {
    try {
      await instance.services.auditRollback.rollback(scopedDenyPrincipal, id, options);
      return "OK";
    } catch (err) {
      if (isInkadeError(err)) {
        return err.code;
      }
      throw err;
    }
  };
  return (
    (await codeOf(logDoc.id)) === "FORBIDDEN" &&
    (await codeOf(logDoc.id, { purgeCreated: true })) === "HARD_DELETE_BLOCKED" &&
    (await codeOf(logTask.id)) === "NOT_FOUND" &&
    (await codeOf(logProj.id)) === "NOT_FOUND" &&
    (await codeOf(logSpace.id)) === "NOT_FOUND"
  );
}

async function checkVisibleReadOnlyForbidden(
  instance: ProbeApp,
  f: ErrorProjectionFixtures,
): Promise<boolean> {
  const roDocPatch = await instance.fetch(
    new Request(`http://inkade.test/api/v1/documents/${f.visActiveDoc.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", Authorization: `Bearer ${f.readDeny.rawToken}` },
      body: JSON.stringify({ title: "Denied" }),
    }),
  );
  const roTaskPatch = await instance.fetch(
    new Request(`http://inkade.test/api/v1/tasks/${f.visTask.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", Authorization: `Bearer ${f.readDeny.rawToken}` },
      body: JSON.stringify({ title: "Denied" }),
    }),
  );
  const roObjPatch = await instance.fetch(
    new Request(`http://inkade.test/api/v1/objects/${f.visObj.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", Authorization: `Bearer ${f.readDeny.rawToken}` },
      body: JSON.stringify({ title: "Denied" }),
    }),
  );
  return (
    roDocPatch.status === 403 &&
    (await jsonErr(roDocPatch))?.code === "FORBIDDEN" &&
    roTaskPatch.status === 403 &&
    (await jsonErr(roTaskPatch))?.code === "FORBIDDEN" &&
    roObjPatch.status === 403 &&
    (await jsonErr(roObjPatch))?.code === "FORBIDDEN"
  );
}

async function checkDailyProjectionNoOracle(
  instance: ProbeApp,
  owner: Principal,
  f: ErrorProjectionFixtures,
): Promise<boolean> {
  const visDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-07-01");
  const privDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-07-02");
  await instance.kernel.object.replaceTagsForEntity(
    owner.workspaceId,
    privDaily.document.spaceId,
    { entityType: "document", entityId: privDaily.document.id },
    ["private"],
  );
  const dailyTagGet = await instance.fetch(
    new Request("http://inkade.test/api/v1/documents/daily/2026-07-02", {
      headers: { Authorization: `Bearer ${f.publicWrite.rawToken}` },
    }),
  );
  const dailyTagPost = await instance.fetch(
    new Request("http://inkade.test/api/v1/documents/daily/2026-07-02", {
      method: "POST",
      headers: { Authorization: `Bearer ${f.publicWrite.rawToken}` },
    }),
  );
  const dailyRoGet = await instance.fetch(
    new Request("http://inkade.test/api/v1/documents/daily/2026-07-01", {
      headers: { Authorization: `Bearer ${f.readAll.rawToken}` },
    }),
  );
  const dailyRoPostExist = await instance.fetch(
    new Request("http://inkade.test/api/v1/documents/daily/2026-07-01", {
      method: "POST",
      headers: { Authorization: `Bearer ${f.readAll.rawToken}` },
    }),
  );
  const dailyRoPostMiss = await instance.fetch(
    new Request("http://inkade.test/api/v1/documents/daily/2026-07-03", {
      method: "POST",
      headers: { Authorization: `Bearer ${f.readAll.rawToken}` },
    }),
  );
  return (
    visDaily.document.dailyDate === "2026-07-01" &&
    dailyTagGet.status === 404 &&
    dailyTagPost.status === 404 &&
    dailyRoGet.status === 200 &&
    dailyRoPostExist.status === 403 &&
    dailyRoPostMiss.status === 403
  );
}

async function checkIdempotencyReasonStructured(
  instance: ProbeApp,
  visibleSpace: typeof DEFAULT_SPACE_IDS.research,
): Promise<boolean> {
  const idemKey = `b1-probe-idem-${randomUUID().slice(0, 8)}`;
  const firstIdem = await instance.fetch(
    new Request("http://inkade.test/api/v1/tasks", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": idemKey },
      body: JSON.stringify({ title: "Idem A", spaceId: visibleSpace }),
    }),
  );
  const mismatchIdem = await instance.fetch(
    new Request("http://inkade.test/api/v1/tasks", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": idemKey },
      body: JSON.stringify({ title: "Idem B", spaceId: visibleSpace }),
    }),
  );
  const mismatchErr = await jsonErr(mismatchIdem);
  return (
    firstIdem.status === 201 &&
    mismatchIdem.status === 409 &&
    mismatchErr?.code === "CONFLICT" &&
    mismatchErr?.details?.reason === "idempotency_payload_mismatch"
  );
}

function checkUnknownErrorsRedacted(visTaskId: ErrorProjectionFixtures["visTask"]["id"]): boolean {
  const mcpUnknown = mcpFailure(new Error("SQLITE CANARY_SECRET leaked"));
  const mcpFirstContent = mcpUnknown.content[0];
  const mcpUnknownText = typeof mcpFirstContent?.text === "string" ? mcpFirstContent.text : "";
  const syncUnknown = mapMutationErrorToRejectedResult(
    "mut_canary",
    { op: "object.lifecycle", entityType: "task", entityId: visTaskId, transition: "trash" },
    new Error("SQLITE CANARY_SECRET leaked"),
  );
  return (
    mcpUnknownText.includes("Internal server error") &&
    !mcpUnknownText.includes("CANARY_SECRET") &&
    syncUnknown.errorCode === "INTERNAL_ERROR" &&
    syncUnknown.errorMessage === "Internal server error"
  );
}

export async function verifyErrorProjection(dir: string): Promise<{
  readonly serverMcpCli3: ProbeResult;
  readonly r8: ProbeResult;
}> {
  return withIsolatedApp(dir, async (instance) => {
    const owner = makeOwner();
    const visibleSpace = DEFAULT_SPACE_IDS.research;
    const secretSpace = await instance.services.space.createSpace(owner, {
      name: "B1 Secret Space",
      slug: "b1-secret-probe",
    });
    await instance.services.objectTypes.createType(owner, {
      typeId: "custom:b1_probe",
      name: "B1 Probe",
      pluralName: "B1 Probes",
      allowAgentWrite: true,
    });

    if (!(await runErrorProjectionControl(instance, owner, visibleSpace))) {
      return {
        serverMcpCli3: { control: false, checks: {} },
        r8: { control: false, checks: {} },
      };
    }

    const f = await setupErrorProjectionFixtures(instance, owner, visibleSpace, secretSpace.id);
    const wrongUuid = randomUUID();
    const absentDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const absentTaskId = asTaskId(createClientDeterministicId(ID_PREFIXES.task));
    const absentObjId = createClientDeterministicId(ID_PREFIXES.object);

    const docRestDenyAndHidden = await checkDocRestDenyAndHidden(instance, owner, f, wrongUuid, absentDocId);
    const taskRestDenyAndHidden = await checkTaskRestDenyAndHidden(instance, owner, f);
    const objectRestAndMcpDenyAndHidden = await checkObjectRestAndMcpDenyAndHidden(instance, owner, f);
    const mcpNoDocTaskHardDeleteBypass = await checkMcpNoDocTaskHardDeleteBypass(instance, f);
    const syncHardDeleteConsistent = await checkSyncHardDeleteConsistent(
      instance,
      owner,
      f,
      wrongUuid,
      absentDocId,
      absentTaskId,
      absentObjId,
    );
    const auditRollbackDenyAndHidden = await checkAuditRollbackDenyAndHidden(
      instance,
      owner,
      f,
      visibleSpace,
      secretSpace.id,
    );
    const visibleReadOnlyForbidden = await checkVisibleReadOnlyForbidden(instance, f);
    const dailyProjectionNoOracle = await checkDailyProjectionNoOracle(instance, owner, f);
    const idempotencyReasonStructured = await checkIdempotencyReasonStructured(instance, visibleSpace);
    const unknownErrorsRedacted = checkUnknownErrorsRedacted(f.visTask.id);

    const errorProjectionR8 =
      visibleReadOnlyForbidden &&
      dailyProjectionNoOracle &&
      idempotencyReasonStructured &&
      unknownErrorsRedacted &&
      IMPORT_DIAGNOSTIC_ERROR_CATEGORY.unsupported_version === INKADE_ERROR_CATEGORIES.byKey.Protocol &&
      resolveImportDiagnosticCategory("denied_link") === INKADE_ERROR_CATEGORIES.byKey.Auth;

    return {
      serverMcpCli3: {
        control: true,
        checks: {
          docRestDenyAndHidden,
          taskRestDenyAndHidden,
          objectRestAndMcpDenyAndHidden,
          mcpNoDocTaskHardDeleteBypass,
          syncHardDeleteConsistent,
          auditRollbackDenyAndHidden,
        },
      },
      r8: {
        control: true,
        checks: {
          errorProjectionR8,
          visibleReadOnlyForbidden,
          dailyProjectionNoOracle,
          idempotencyReasonStructured,
          unknownErrorsRedacted,
        },
      },
    };
  });
}
