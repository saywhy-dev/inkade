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

    // Positive control: owner creates and hard-deletes doc, task, and custom object.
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
    const controlOk = ctrlDocDel.status === 200 && ctrlTaskDel.status === 200 && ctrlObjDel.status === 200;
    if (!controlOk) {
      return {
        serverMcpCli3: { control: false, checks: {} },
        r8: { control: false, checks: {} },
      };
    }

    // Fixtures that must survive every denied call.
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
    const visTrashed = await instance.services.document.trashDocument(owner, visDoc.id);
    const visGen = requireTrashGeneration(visTrashed);
    const hidDoc = await instance.services.document.createDocument(owner, {
      spaceId: secretSpace.id,
      kind: "article",
      title: "Hid Doc",
      contentMarkdown: "secret",
    });
    const hidTrashed = await instance.services.document.trashDocument(owner, hidDoc.id);
    const hidGen = requireTrashGeneration(hidTrashed);
    const tagDoc = await instance.services.document.createDocument(owner, {
      spaceId: visibleSpace,
      kind: "article",
      title: "Tag Hid Doc",
      contentMarkdown: "private",
      tags: ["private"],
    });
    const tagTrashed = await instance.services.document.trashDocument(owner, tagDoc.id);
    const tagGen = requireTrashGeneration(tagTrashed);

    const visTask = await instance.services.task.createTask(owner, {
      spaceId: visibleSpace,
      title: "Vis Task",
    });
    const hidTask = await instance.services.task.createTask(owner, {
      spaceId: secretSpace.id,
      title: "Hid Task",
    });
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
      spaceId: secretSpace.id,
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
      spaceId: secretSpace.id,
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
      scope: {
        permission: "admin",
        spaceIds: [visibleSpace],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const restrictedAdmin = await instance.services.token.createToken(owner, {
      name: "b1-restricted-admin",
      scope: {
        permission: "admin",
        spaceIds: [visibleSpace],
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const readDeny = await instance.services.token.createToken(owner, {
      name: "b1-read-deny",
      scope: {
        permission: "read",
        spaceIds: [visibleSpace],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const readAllow = await instance.services.token.createToken(owner, {
      name: "b1-read-allow",
      scope: {
        permission: "read",
        spaceIds: [visibleSpace],
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const writeAllow = await instance.services.token.createToken(owner, {
      name: "b1-write-allow",
      scope: {
        permission: "write",
        spaceIds: [visibleSpace],
        includeDescendants: true,
        denyHardDelete: false,
      },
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

    const jsonErr = async (res: Response) =>
      ((await res.json()) as { error?: { code?: string; details?: { reason?: string } } }).error;
    const wrongUuid = randomUUID();
    const absentDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const absentTaskId = asTaskId(createClientDeterministicId(ID_PREFIXES.task));
    const absentObjId = createClientDeterministicId(ID_PREFIXES.object);

    // 1. docRestDenyAndHidden
    const docDenyRes = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/${visDoc.id}?hard=true&expectedTrashGeneration=${visGen}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${denyAllTags.rawToken}` },
      }),
    );
    const docHidRes = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/${hidDoc.id}?hard=true&expectedTrashGeneration=${wrongUuid}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${denyAllTags.rawToken}` },
      }),
    );
    const docTagRes = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/${tagDoc.id}?hard=true&expectedTrashGeneration=${tagGen}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${denyAdmin.rawToken}` },
      }),
    );
    const docAbsentRes = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/${absentDocId}?hard=true&expectedTrashGeneration=${wrongUuid}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${denyAllTags.rawToken}` },
      }),
    );
    const docHidText = await docHidRes.text();
    const docDenyErr = await jsonErr(docDenyRes);
    const docTagErr = await jsonErr(docTagRes);
    const docAbsentErr = await jsonErr(docAbsentRes);
    const docRestDenyAndHidden =
      docDenyRes.status === 403 &&
      docDenyErr?.code === "HARD_DELETE_BLOCKED" &&
      docHidRes.status === 404 &&
      hidGen.length > 0 &&
      !docHidText.includes(hidGen) &&
      docTagRes.status === 404 &&
      docTagErr?.code === "NOT_FOUND" &&
      docAbsentRes.status === 404 &&
      docAbsentErr?.code === "NOT_FOUND" &&
      (await instance.kernel.proseTree.getDocumentById(owner.workspaceId, visDoc.id)) !== null;

    // 2. taskRestDenyAndHidden
    const taskDenyRes = await instance.fetch(
      new Request(`http://inkade.test/api/v1/tasks/${visTask.id}?hard=true`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${readDeny.rawToken}` },
      }),
    );
    const taskReadAllowRes = await instance.fetch(
      new Request(`http://inkade.test/api/v1/tasks/${visTask.id}?hard=true`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${readAllow.rawToken}` },
      }),
    );
    const taskHidRes = await instance.fetch(
      new Request(`http://inkade.test/api/v1/tasks/${hidTask.id}?hard=true`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${denyAllTags.rawToken}` },
      }),
    );
    const taskTagRes = await instance.fetch(
      new Request(`http://inkade.test/api/v1/tasks/${tagTask.id}?hard=true`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${denyAdmin.rawToken}` },
      }),
    );
    const taskRestDenyAndHidden =
      taskDenyRes.status === 403 &&
      (await jsonErr(taskDenyRes))?.code === "HARD_DELETE_BLOCKED" &&
      taskReadAllowRes.status === 403 &&
      (await jsonErr(taskReadAllowRes))?.code === "FORBIDDEN" &&
      taskHidRes.status === 404 &&
      taskTagRes.status === 404 &&
      (await instance.kernel.work.getTaskById(owner.workspaceId, visTask.id)) !== null;

    // 3. objectRestAndMcpDenyAndHidden
    const objRestDeny = await instance.fetch(
      new Request(`http://inkade.test/api/v1/objects/${visObj.id}/hard-delete`, {
        method: "POST",
        headers: { Authorization: `Bearer ${denyAllTags.rawToken}` },
      }),
    );
    const objRestHid = await instance.fetch(
      new Request(`http://inkade.test/api/v1/objects/${hidObj.id}/hard-delete`, {
        method: "POST",
        headers: { Authorization: `Bearer ${denyAllTags.rawToken}` },
      }),
    );
    const objRestTag = await instance.fetch(
      new Request(`http://inkade.test/api/v1/objects/${tagObj.id}/hard-delete`, {
        method: "POST",
        headers: { Authorization: `Bearer ${denyAdmin.rawToken}` },
      }),
    );
    const objMcpDeny = await callMcpTool(instance, denyAllTags.rawToken, "manage_object", {
      action: "hard_delete",
      objectId: visObj.id,
    });
    const objMcpHid = await callMcpTool(instance, denyAllTags.rawToken, "manage_object", {
      action: "hard_delete",
      objectId: hidObj.id,
    });
    const objMcpTag = await callMcpTool(instance, denyAdmin.rawToken, "manage_object", {
      action: "hard_delete",
      objectId: tagObj.id,
    });
    const objectRestAndMcpDenyAndHidden =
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
      (await instance.services.objects.getObject(owner, visObj.id)).id === visObj.id;

    // 4. mcpNoDocTaskHardDeleteBypass
    const listRes = await instance.fetch(
      new Request("http://inkade.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${ownerAdminTok.rawToken}`,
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
    const mcpTrashHid = await callMcpTool(instance, denyAllTags.rawToken, "trash_document", {
      documentId: hidDoc.id,
    });
    const mcpTaskDelHid = await callMcpTool(instance, denyAllTags.rawToken, "manage_task", {
      action: "delete",
      taskId: hidTask.id,
    });
    const mcpNoDocTaskHardDeleteBypass =
      noBypassTool &&
      mcpTrashHid.isError &&
      mcpTrashHid.payload.error?.code === "NOT_FOUND" &&
      mcpTaskDelHid.isError &&
      mcpTaskDelHid.payload.error?.code === "NOT_FOUND";

    // 5. syncHardDeleteConsistent
    const sDocDeny = await pushLifecycle(instance, denyAllTags.rawToken, {
      op: "object.lifecycle",
      entityType: "document",
      entityId: visDoc.id,
      transition: "hard_delete",
      transitionParams: { expectedTrashGeneration: visGen },
    });
    const sTaskDeny = await pushLifecycle(instance, denyAllTags.rawToken, {
      op: "object.lifecycle",
      entityType: "task",
      entityId: visTask.id,
      transition: "hard_delete",
    });
    const sObjDeny = await pushLifecycle(instance, denyAllTags.rawToken, {
      op: "object.lifecycle",
      entityType: "custom:b1_probe",
      entityId: visObj.id,
      transition: "hard_delete",
    });
    const sDocHid = await pushLifecycle(instance, restrictedAdmin.rawToken, {
      op: "object.lifecycle",
      entityType: "document",
      entityId: hidDoc.id,
      transition: "hard_delete",
      transitionParams: { expectedTrashGeneration: wrongUuid },
    });
    const sTaskHid = await pushLifecycle(instance, restrictedAdmin.rawToken, {
      op: "object.lifecycle",
      entityType: "task",
      entityId: hidTask.id,
      transition: "hard_delete",
    });
    const sObjHid = await pushLifecycle(instance, restrictedAdmin.rawToken, {
      op: "object.lifecycle",
      entityType: "custom:b1_probe",
      entityId: hidObj.id,
      transition: "hard_delete",
    });
    const sDocAbsR = await pushLifecycle(instance, restrictedAdmin.rawToken, {
      op: "object.lifecycle",
      entityType: "document",
      entityId: absentDocId,
      transition: "hard_delete",
      transitionParams: { expectedTrashGeneration: wrongUuid },
    });
    const sTaskAbsR = await pushLifecycle(instance, restrictedAdmin.rawToken, {
      op: "object.lifecycle",
      entityType: "task",
      entityId: absentTaskId,
      transition: "hard_delete",
    });
    const sObjAbsR = await pushLifecycle(instance, restrictedAdmin.rawToken, {
      op: "object.lifecycle",
      entityType: "custom:b1_probe",
      entityId: absentObjId,
      transition: "hard_delete",
    });
    const sDocAbsO = await pushLifecycle(instance, ownerAdminTok.rawToken, {
      op: "object.lifecycle",
      entityType: "document",
      entityId: absentDocId,
      transition: "hard_delete",
      transitionParams: { expectedTrashGeneration: wrongUuid },
    });
    const sTaskNonAdmin = await pushLifecycle(instance, writeAllow.rawToken, {
      op: "object.lifecycle",
      entityType: "task",
      entityId: visTask.id,
      transition: "hard_delete",
    });
    const syncHardDeleteConsistent =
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
      (await instance.kernel.work.getTaskById(owner.workspaceId, visTask.id)) !== null;

    // 6. auditRollbackDenyAndHidden
    const scopedDenyPrincipal: Principal = {
      kind: "token",
      tokenId: readDeny.token.id,
      tokenName: readDeny.token.name,
      workspaceId: owner.workspaceId,
      scope: readDeny.token.scope,
      actorType: "agent",
      actorId: readDeny.token.id,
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
    const logDoc = await mkLog({ action: "document.create", spaceId: visibleSpace, entityType: "document", entityId: visDoc.id, documentId: visDoc.id });
    const logTask = await mkLog({ action: "task.create", spaceId: secretSpace.id, entityType: "task", entityId: hidTask.id, undoPayload: { kind: "task_delete", taskId: hidTask.id } });
    const logProj = await mkLog({ action: "project.create", spaceId: secretSpace.id, entityType: "project", entityId: hidProj.id, undoPayload: { kind: "project_delete", projectId: hidProj.id } });
    const logSpace = await mkLog({ action: "space.create", spaceId: secretSpace.id, entityType: "space", entityId: secretSpace.id });
    const codeOf = async (id: typeof logDoc.id): Promise<string> => {
      try {
        await instance.services.auditRollback.rollback(scopedDenyPrincipal, id);
        return "OK";
      } catch (err) {
        if (isInkadeError(err)) {
          return err.code;
        }
        throw err;
      }
    };
    const auditRollbackDenyAndHidden =
      (await codeOf(logDoc.id)) === "HARD_DELETE_BLOCKED" &&
      (await codeOf(logTask.id)) === "NOT_FOUND" &&
      (await codeOf(logProj.id)) === "NOT_FOUND" &&
      (await codeOf(logSpace.id)) === "NOT_FOUND";

    // R8.1 visibleReadOnlyForbidden
    const roDocPatch = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/${visActiveDoc.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", Authorization: `Bearer ${readDeny.rawToken}` },
        body: JSON.stringify({ title: "Denied" }),
      }),
    );
    const roTaskPatch = await instance.fetch(
      new Request(`http://inkade.test/api/v1/tasks/${visTask.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", Authorization: `Bearer ${readDeny.rawToken}` },
        body: JSON.stringify({ title: "Denied" }),
      }),
    );
    const roObjPatch = await instance.fetch(
      new Request(`http://inkade.test/api/v1/objects/${visObj.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", Authorization: `Bearer ${readDeny.rawToken}` },
        body: JSON.stringify({ title: "Denied" }),
      }),
    );
    const visibleReadOnlyForbidden =
      roDocPatch.status === 403 &&
      (await jsonErr(roDocPatch))?.code === "FORBIDDEN" &&
      roTaskPatch.status === 403 &&
      (await jsonErr(roTaskPatch))?.code === "FORBIDDEN" &&
      roObjPatch.status === 403 &&
      (await jsonErr(roObjPatch))?.code === "FORBIDDEN";

    // R8.2 dailyProjectionNoOracle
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
        headers: { Authorization: `Bearer ${publicWrite.rawToken}` },
      }),
    );
    const dailyTagPost = await instance.fetch(
      new Request("http://inkade.test/api/v1/documents/daily/2026-07-02", {
        method: "POST",
        headers: { Authorization: `Bearer ${publicWrite.rawToken}` },
      }),
    );
    const dailyRoGet = await instance.fetch(
      new Request("http://inkade.test/api/v1/documents/daily/2026-07-01", {
        headers: { Authorization: `Bearer ${readAll.rawToken}` },
      }),
    );
    const dailyRoPostExist = await instance.fetch(
      new Request("http://inkade.test/api/v1/documents/daily/2026-07-01", {
        method: "POST",
        headers: { Authorization: `Bearer ${readAll.rawToken}` },
      }),
    );
    const dailyRoPostMiss = await instance.fetch(
      new Request("http://inkade.test/api/v1/documents/daily/2026-07-03", {
        method: "POST",
        headers: { Authorization: `Bearer ${readAll.rawToken}` },
      }),
    );
    const dailyProjectionNoOracle =
      visDaily.document.dailyDate === "2026-07-01" &&
      dailyTagGet.status === 404 &&
      dailyTagPost.status === 404 &&
      dailyRoGet.status === 200 &&
      dailyRoPostExist.status === 403 &&
      dailyRoPostMiss.status === 403;

    // R8.3 idempotencyReasonStructured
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
    const idempotencyReasonStructured =
      firstIdem.status === 201 &&
      mismatchIdem.status === 409 &&
      mismatchErr?.code === "CONFLICT" &&
      mismatchErr?.details?.reason === "idempotency_payload_mismatch";

    // R8.4 unknownErrorsRedacted
    const mcpUnknown = mcpFailure(new Error("SQLITE CANARY_SECRET leaked"));
    const mcpFirstContent = mcpUnknown.content[0];
    const mcpUnknownText = typeof mcpFirstContent?.text === "string" ? mcpFirstContent.text : "";
    const syncUnknown = mapMutationErrorToRejectedResult(
      "mut_canary",
      { op: "object.lifecycle", entityType: "task", entityId: visTask.id, transition: "trash" },
      new Error("SQLITE CANARY_SECRET leaked"),
    );
    const unknownErrorsRedacted =
      mcpUnknownText.includes("Internal server error") &&
      !mcpUnknownText.includes("CANARY_SECRET") &&
      syncUnknown.errorCode === "INTERNAL_ERROR" &&
      syncUnknown.errorMessage === "Internal server error";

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
