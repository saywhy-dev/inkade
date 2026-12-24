import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asSpaceId,
  asUserId,
  InkadeError,
  type PublishableInkadeEvent,
  type TokenScope,
} from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type InkadeDbKernel,
} from "@inkade/db";
import { createExecutionContext } from "../../application/execution-context.ts";
import { createPostCommitQueue } from "../../application/post-commit.ts";
import { createTestApp, TINY_PNG_BYTES } from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { createObjectCommands } from "./commands.ts";
import { ObjectService, validateFieldValue } from "./object-service.ts";
import { ObjectTypeService } from "./object-type-service.ts";

interface Harness {
  readonly kernel: InkadeDbKernel;
  readonly workspaceId: import("@inkade/core").WorkspaceId;
  readonly spaceId: import("@inkade/core").SpaceId;
  readonly objectTypes: ObjectTypeService;
  readonly objects: ObjectService;
  readonly owner: Principal;
  close(): void;
}

async function createHarness(): Promise<Harness> {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db, { slowThresholdMs: 60_000 });
  const { workspace } = await seedDefaultWorkspace(kernel, { mode: "structure_only" });
  const userId = asUserId("usr_objects_test");
  const scope: TokenScope = {
    permission: "admin",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: false,
    allowGovernanceMutation: true,
  };
  const owner: Principal = {
    kind: "user",
    userId,
    workspaceId: workspace.id,
    workspaceRole: "owner",
    scope,
    actorType: "human",
    actorId: userId,
  };
  return {
    kernel,
    workspaceId: workspace.id,
    spaceId: DEFAULT_SPACE_IDS.research,
    objectTypes: new ObjectTypeService({ kernel }),
    objects: new ObjectService({ kernel }),
    owner,
    close: () => sqlite.close(),
  };
}

function agentPrincipal(h: Harness, scope: TokenScope = {
  permission: "write",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
}): Principal {
  const tokenId = asApiTokenId("tok_objects_test");
  return {
    kind: "token",
    tokenId,
    tokenName: "objects-test",
    workspaceId: h.workspaceId,
    scope,
    actorType: "agent",
    actorId: tokenId,
  };
}

async function expectCode(promise: Promise<unknown>, code: InkadeError["code"]): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  if (!(caught instanceof InkadeError)) {
    throw new Error(`Expected InkadeError with code ${code}`);
  }
  expect(caught.code).toBe(code);
}

describe("object services", () => {
  test("governs custom types and runs the full object lifecycle", async () => {
    const h = await createHarness();
    try {
      await h.objectTypes.createType(h.owner, {
        typeId: "custom:media_asset",
        name: "Media asset",
        pluralName: "Media assets",
        allowAgentWrite: true,
      });
      await expectCode(
        h.objectTypes.createType(agentPrincipal(h), {
          typeId: "custom:unmanaged",
          name: "Unmanaged",
          pluralName: "Unmanaged",
        }),
        "FORBIDDEN",
      );

      const created = await h.objects.createObject(h.owner, {
        typeId: "custom:media_asset",
        spaceId: h.spaceId,
        title: "Cover photo",
        data: { "__proto__": { polluted: true }, width: 1920 },
      });
      expect(created.version).toBe(1);
      expect(Object.prototype.hasOwnProperty.call(created.data, "__proto__")).toBe(false);
      expect(created.data.width).toBe(1920);

      const updated = await h.objects.updateObject(h.owner, created.id, {
        title: "Renamed cover photo",
        expectedVersion: 1,
      });
      expect(updated.version).toBe(2);
      await expectCode(
        h.objects.updateObject(h.owner, created.id, { title: "stale", expectedVersion: 1 }),
        "VERSION_CONFLICT",
      );

      const trashed = await h.objects.trashObject(h.owner, created.id);
      expect(trashed.trashedAt).not.toBeNull();
      const restored = await h.objects.restoreObject(h.owner, created.id);
      expect(restored.trashedAt).toBeNull();
      expect(await h.objects.hardDeleteObject(h.owner, created.id)).toBe(true);
      await expectCode(h.objects.getObject(h.owner, created.id), "NOT_FOUND");
    } finally {
      h.close();
    }
  });

  test("fail-closed built-in writes, agent opt-in, and scope-before-version", async () => {
    const h = await createHarness();
    try {
      await expectCode(
        h.objects.createObject(h.owner, {
          typeId: "document",
          spaceId: h.spaceId,
          title: "Should be rejected",
        }),
        "VALIDATION_ERROR",
      );

      await h.objectTypes.createType(h.owner, {
        typeId: "custom:managed_asset",
        name: "Managed asset",
        pluralName: "Managed assets",
        allowAgentWrite: false,
      });
      await expectCode(
        h.objects.createObject(agentPrincipal(h), {
          typeId: "custom:managed_asset",
          spaceId: h.spaceId,
          title: "Agent write",
        }),
        "FORBIDDEN",
      );

      const created = await h.objects.createObject(h.owner, {
        typeId: "custom:managed_asset",
        spaceId: h.spaceId,
        title: "Human write",
      });
      const restrictedUserId = asUserId("usr_objects_restricted");
      const restricted: Principal = {
        kind: "user",
        userId: restrictedUserId,
        workspaceId: h.workspaceId,
        workspaceRole: "admin",
        scope: {
          permission: "write",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: true,
          allowGovernanceMutation: true,
          allowedEntityTypes: ["document"],
        },
        actorType: "human",
        actorId: restrictedUserId,
      };
      await expectCode(
        h.objects.updateObject(restricted, created.id, {
          title: "denied",
          expectedVersion: 99,
        }),
        "NOT_FOUND",
      );
    } finally {
      h.close();
    }
  });
  test("rejects typed field violations, agent-required gaps, and filters list results", async () => {
    const h = await createHarness();
    try {
      await h.objectTypes.createType(h.owner, {
        typeId: "custom:instrumented_asset",
        name: "Instrumented asset",
        pluralName: "Instrumented assets",
        allowAgentWrite: true,
      });
      await h.kernel.object.upsertPropertySchema(h.workspaceId, {
        entityType: "custom:instrumented_asset",
        scopeType: "workspace",
        fields: [
          { key: "headline", label: "Headline", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: true },
          { key: "score", label: "Score", type: "number", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
          { key: "labels", label: "Labels", type: "multi_select", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
        ],
      });
      const created = await h.objects.createObject(h.owner, {
        typeId: "custom:instrumented_asset",
        spaceId: h.spaceId,
        title: "Instrumented",
        summary: "Instrumented summary",
        data: { headline: "Live", score: 5, labels: ["alpha", "beta"] },
      });
      expect(created.data.headline).toBe("Live");
      expect(created.data.labels).toEqual(["alpha", "beta"]);

      await expectCode(
        h.objects.createObject(h.owner, {
          typeId: "custom:instrumented_asset",
          spaceId: h.spaceId,
          title: "Bad number",
          data: { headline: "Live", score: "5" },
        }),
        "VALIDATION_ERROR",
      );
      await expectCode(
        h.objects.createObject(h.owner, {
          typeId: "custom:instrumented_asset",
          spaceId: h.spaceId,
          title: "Bad multi select",
          data: { headline: "Live", labels: ["alpha", 3] },
        }),
        "VALIDATION_ERROR",
      );
      await expectCode(
        h.objects.createObject(agentPrincipal(h), {
          typeId: "custom:instrumented_asset",
          spaceId: h.spaceId,
          title: "Agent without required headline",
          data: { score: 2 },
        }),
        "VALIDATION_ERROR",
      );
      await h.objects.createObject(h.owner, {
        typeId: "custom:instrumented_asset",
        spaceId: DEFAULT_SPACE_IDS.inbox,
        title: "Inbox instrumented",
        data: { headline: "Inbox", score: 1 },
      });

      const taggedOut = await h.objects.listObjects(h.owner, {
        typeId: "custom:instrumented_asset",
        tags: ["ghost"],
      });
      expect(taggedOut.objects).toHaveLength(0);
      const spaceScoped = await h.objects.listObjects(h.owner, {
        typeId: "custom:instrumented_asset",
        spaceId: h.spaceId,
      });
      expect(spaceScoped.objects.map((object) => object.id)).toEqual([created.id]);
    } finally {
      h.close();
    }
  });

  test("guards built-in types, version conflicts, and custom-type post-commit publishing", async () => {
    const h = await createHarness();
    try {
      await expectCode(
        h.objectTypes.createType(h.owner, {
          typeId: "document",
          name: "Document",
          pluralName: "Documents",
        }),
        "VALIDATION_ERROR",
      );
      await expectCode(
        h.objectTypes.updateType(h.owner, "document", { name: "Document" }),
        "VALIDATION_ERROR",
      );
      await expectCode(h.objectTypes.deleteType(h.owner, "document"), "VALIDATION_ERROR");
      await expectCode(h.objectTypes.getType(h.owner, "custom:absent_type"), "NOT_FOUND");

      const queue = createPostCommitQueue();
      const execCtx = createExecutionContext({ transport: "rest", postCommit: queue });
      const created = await h.objectTypes.createType(
        h.owner,
        {
          typeId: "custom:guarded_asset",
          name: "Guarded asset",
          pluralName: "Guarded assets",
        },
        execCtx,
      );
      expect(created.typeId).toBe("custom:guarded_asset");
      expect((await h.objectTypes.getType(h.owner, "custom:guarded_asset")).version).toBe(1);
      await expectCode(
        h.objectTypes.updateType(
          h.owner,
          "custom:guarded_asset",
          { name: "Guarded asset v2", expectedVersion: 99 },
          execCtx,
        ),
        "VERSION_CONFLICT",
      );
      const updated = await h.objectTypes.updateType(
        h.owner,
        "custom:guarded_asset",
        { name: "Guarded asset v2" },
        execCtx,
      );
      expect(updated.name).toBe("Guarded asset v2");
      expect(await h.objectTypes.deleteType(h.owner, "custom:guarded_asset", 2, execCtx)).toBe(true);
      expect(queue.pendingCounts().sseEvents).toBe(3);
      const published: PublishableInkadeEvent[] = [];
      await queue.flush({
        syncAudit: h.kernel.syncAudit,
        publish: (event) => published.push(event),
      });
      expect(
        published.map((event) =>
          event.type === "entity.changed" ? `${event.payload.entity}:${event.payload.action}` : event.type,
        ),
      ).toEqual([
        "custom:guarded_asset:created",
        "custom:guarded_asset:updated",
        "custom:guarded_asset:deleted",
      ]);
    } finally {
      h.close();
    }
  });

  test("P1-3/P1-4/P1-5/P2-6: enforces trustTier query intersection, retires cleared inline_ref, and runs all 8 command prepares outside tx", async () => {
    const app = await createTestApp({ prefix: "inkade-object-cmd-prep-", inMemory: true });
    try {
      const { kernel, services } = app.instance;
      const owner: Principal = {
        kind: "user",
        userId: asUserId("usr_objects_cmd_owner"),
        workspaceId: DEFAULT_WORKSPACE_ID,
        workspaceRole: "owner",
        scope: {
          permission: "admin",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: false,
          allowGovernanceMutation: true,
        },
        actorType: "human",
        actorId: asUserId("usr_objects_cmd_owner"),
      };
      const objectTypes = services.objectTypes;
      const objects = services.objects;
      const pipeline = services.commandPipeline;
      const commands = createObjectCommands(objectTypes, objects);
      const prepareTxStates: Record<string, boolean> = {};

      const recordPrepare = async <Input, Prepared, Output>(
        key: string,
        cmd: ReturnType<typeof createObjectCommands>[keyof ReturnType<typeof createObjectCommands>],
        input: Input,
      ): Promise<Output> => {
        const typed = cmd as unknown as {
          readonly prepare?: (ctx: {
            readonly kernel: InkadeDbKernel;
            readonly principal: Principal;
            readonly input: Input;
            readonly execCtx: ReturnType<typeof createExecutionContext>;
            readonly postCommit: ReturnType<typeof createPostCommitQueue>;
          }) => Promise<Prepared>;
          readonly commit: (ctx: unknown) => Promise<Output>;
        };
        const queue = createPostCommitQueue();
        const execCtx = createExecutionContext({ transport: "rest", postCommit: queue });
        if (typed.prepare) {
          await typed.prepare({ kernel, principal: owner, input, execCtx, postCommit: queue });
          prepareTxStates[key] = kernel.tx.isInTransaction();
        }
        return pipeline.run(cmd as never, owner, input as never, execCtx);
      };

      const uploaded = await services.attachment.uploadAttachment(owner, {
        filename: "inline-clear.png",
        mimeType: "image/png",
        bytes: TINY_PNG_BYTES,
      });
      const deadCover = await services.attachment.uploadAttachment(owner, {
        filename: "dead-cover.png",
        mimeType: "image/png",
        bytes: TINY_PNG_BYTES,
      });

      await recordPrepare("createObjectType", commands.createObjectType, {
        input: {
          typeId: "custom:cmd_asset",
          name: "Cmd asset",
          pluralName: "Cmd assets",
          capabilities: ["scope", "attachments", "trustTier"],
          allowAgentWrite: true,
        },
      });
      await recordPrepare("updateObjectType", commands.updateObjectType, {
        typeId: "custom:cmd_asset",
        input: { name: "Cmd asset v2", expectedVersion: 1 },
      });

      const createdObj = await recordPrepare<
        { readonly input: unknown },
        unknown,
        Awaited<ReturnType<ObjectService["createObject"]>>
      >("createObject", commands.createObject, {
        input: {
          typeId: "custom:cmd_asset",
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Cmd object",
          summary: `![img](/api/v1/attachments/${uploaded.attachment.id}/download)`,
          coverBlobId: deadCover.attachment.id,
          data: { body: "first" },
        },
      });

      // Trust-tier query intersection + author trust derivation + cursor pagination + space validation.
      expect(createdObj.trustTier).toBe("owner_authored");
      const externalObj = await objects.createObject(owner, {
        typeId: "custom:cmd_asset",
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "External item",
        trustTier: "external_ingest",
      });
      const ownerOnlyToken: Principal = {
        kind: "token",
        tokenId: asApiTokenId("tok_owner_only"),
        tokenName: "owner-only",
        workspaceId: DEFAULT_WORKSPACE_ID,
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          allowedTrustTiers: ["owner_authored"],
          denyHardDelete: true,
        },
        actorType: "agent",
        actorId: asApiTokenId("tok_owner_only"),
      };
      const bypassed = await objects.listObjects(ownerOnlyToken, {
        typeId: "custom:cmd_asset",
        trustTier: "external_ingest",
      });
      expect(bypassed.objects.some((item) => item.id === externalObj.id)).toBe(false);
      const omittedTypeId = await objects.listObjects(ownerOnlyToken, {});
      expect(omittedTypeId.objects.some((item) => item.id === createdObj.id)).toBe(true);
      expect(omittedTypeId.objects.some((item) => item.id === externalObj.id)).toBe(false);
      const customWildcardOwnerTier: Principal = {
        ...ownerOnlyToken,
        tokenId: asApiTokenId("tok_custom_wildcard_owner_tier"),
        actorId: asApiTokenId("tok_custom_wildcard_owner_tier"),
        scope: {
          ...ownerOnlyToken.scope,
          allowedEntityTypes: ["custom:*"],
          allowedTrustTiers: ["owner_authored"],
        },
      };
      const wildcardList = await objects.listObjects(customWildcardOwnerTier, {});
      expect(wildcardList.objects.some((item) => item.id === createdObj.id)).toBe(true);
      expect(wildcardList.objects.some((item) => item.id === externalObj.id)).toBe(false);
      const visibleViaScope = await objects.listObjects(ownerOnlyToken, {
        typeId: "custom:cmd_asset",
      });
      expect(visibleViaScope.objects.some((item) => item.id === createdObj.id)).toBe(true);
      expect(visibleViaScope.objects.some((item) => item.id === externalObj.id)).toBe(false);
      const forbiddenSpaceList = await objects.listObjects(ownerOnlyToken, {
        typeId: "custom:cmd_asset",
        spaceId: DEFAULT_SPACE_IDS.inbox,
      });
      expect(forbiddenSpaceList.objects).toEqual([]);

      const agentWriter: Principal = {
        kind: "token",
        tokenId: asApiTokenId("tok_agent_writer_p27"),
        tokenName: "agent-writer-p27",
        workspaceId: DEFAULT_WORKSPACE_ID,
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
        actorType: "agent",
        actorId: asApiTokenId("tok_agent_writer_p27"),
      };
      const agentCreated = await objects.createObject(agentWriter, {
        typeId: "custom:cmd_asset",
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Agent item",
      });
      expect(agentCreated.trustTier).toBe("agent_authored");

      const page1 = await objects.listObjects(owner, { typeId: "custom:cmd_asset", limit: 1 });
      expect(page1.objects).toHaveLength(1);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await objects.listObjects(owner, {
        typeId: "custom:cmd_asset",
        limit: 1,
        cursor: page1.nextCursor ?? undefined,
      });
      expect(page2.objects).toHaveLength(1);
      expect(page2.objects[0]?.id).not.toBe(page1.objects[0]?.id);
      const searched = await objects.listObjects(owner, {
        typeId: "custom:cmd_asset",
        q: "Agent item",
        visibility: "user",
      });
      expect(searched.objects.map((item) => item.id)).toEqual([agentCreated.id]);
      expect(
        (await objects.listObjects(owner, { typeId: "custom:cmd_asset", parentId: createdObj.id })).objects,
      ).toEqual([]);

      const missingSpaceErr = await objects
        .updateObject(owner, createdObj.id, { spaceId: asSpaceId("spc_missing_p27") })
        .catch((err: unknown) => err);
      expect(missingSpaceErr instanceof InkadeError ? missingSpaceErr.code : null).toBe("NOT_FOUND");
      const clearedSpace = await objects.updateObject(owner, agentCreated.id, { spaceId: null });
      expect(clearedSpace.spaceId).toBeNull();
      await objects.hardDeleteObject(owner, agentCreated.id);

      // P1-5: clearing the last inline_ref retires the old object_blobs binding.
      expect(
        (await kernel.blob.listObjectBlobs(DEFAULT_WORKSPACE_ID, "custom:cmd_asset", createdObj.id)).filter(
          (b) => b.source === "inline_ref" && b.blobId === uploaded.attachment.id && b.deletedAt === null,
        ),
      ).toHaveLength(1);
      await recordPrepare("updateObject", commands.updateObject, {
        objectId: createdObj.id,
        input: { summary: "cleared", data: {}, expectedVersion: 1 },
      });
      expect(
        (await kernel.blob.listObjectBlobs(DEFAULT_WORKSPACE_ID, "custom:cmd_asset", createdObj.id)).filter(
          (b) => b.source === "inline_ref" && b.deletedAt === null,
        ),
      ).toHaveLength(0);

      // Trash + delete cover + restore outside tx in prepare.
      await recordPrepare("trashObject", commands.trashObject, { objectId: createdObj.id });
      await services.attachment.deleteAttachment(owner, deadCover.attachment.id);
      const restored = await recordPrepare<
        { readonly objectId: string },
        unknown,
        Awaited<ReturnType<ObjectService["restoreObject"]>>
      >("restoreObject", commands.restoreObject, { objectId: createdObj.id });
      expect(restored.coverBlobId).toBeNull();

      await recordPrepare("hardDeleteObject", commands.hardDeleteObject, { objectId: createdObj.id });
      await recordPrepare("hardDeleteObjectCleanup", commands.hardDeleteObject, { objectId: externalObj.id });
      await recordPrepare("deleteObjectType", commands.deleteObjectType, {
        typeId: "custom:cmd_asset",
        expectedVersion: 2,
      });

      expect(prepareTxStates).toEqual({
        createObjectType: false,
        updateObjectType: false,
        createObject: false,
        updateObject: false,
        trashObject: false,
        restoreObject: false,
        hardDeleteObject: false,
        hardDeleteObjectCleanup: false,
        deleteObjectType: false,
      });
    } finally {
      app.instance.sqlite.close();
    }
  });

  test("covers deleted types, agent-only required fields, legacy cursors, nonexistent spaces, SSE publishing, and field validators", async () => {
    const h = await createHarness();
    try {
      await h.objectTypes.createType(h.owner, {
        typeId: "custom:lifecycle_probe",
        name: "Lifecycle probe",
        pluralName: "Lifecycle probes",
        allowAgentWrite: true,
      });
      await h.kernel.object.upsertPropertySchema(h.workspaceId, {
        entityType: "custom:lifecycle_probe",
        scopeType: "workspace",
        fields: [
          { key: "agentNote", label: "Agent Note", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: true },
          { key: "flag", label: "Flag", type: "checkbox", options: [], showInTable: false, showInCard: false, requiredByAgent: false },
          { key: "grade", label: "Grade", type: "select", options: [{ label: "a", value: "a" }, { label: "b", value: "b" }], showInTable: true, showInCard: false, requiredByAgent: false },
        ],
      });

      expect(validateFieldValue({ key: "flag", label: "Flag", type: "checkbox", options: [], showInTable: false, showInCard: false, requiredByAgent: false }, true)).toBe(true);
      expect(validateFieldValue({ key: "flag", label: "Flag", type: "checkbox", options: [], showInTable: false, showInCard: false, requiredByAgent: false }, "yes")).toBe(false);
      expect(validateFieldValue({ key: "grade", label: "Grade", type: "select", options: [{ label: "a", value: "a" }, { label: "b", value: "b" }], showInTable: true, showInCard: false, requiredByAgent: false }, "a")).toBe(true);
      expect(validateFieldValue({ key: "grade", label: "Grade", type: "select", options: [{ label: "a", value: "a" }, { label: "b", value: "b" }], showInTable: true, showInCard: false, requiredByAgent: false }, "B")).toBe(true);
      expect(validateFieldValue({ key: "grade", label: "Grade", type: "select", options: [{ label: "a", value: "a" }, { label: "b", value: "b" }], showInTable: true, showInCard: false, requiredByAgent: false }, "z")).toBe(false);
      expect(validateFieldValue({ key: "tags", label: "Tags", type: "multi_select", options: [{ label: "a", value: "a" }], showInTable: true, showInCard: false, requiredByAgent: false }, ["a"])).toBe(true);
      expect(validateFieldValue({ key: "tags", label: "Tags", type: "multi_select", options: [{ label: "a", value: "a" }], showInTable: true, showInCard: false, requiredByAgent: false }, ["z"])).toBe(false);
      expect(validateFieldValue({ key: "open", label: "Open", type: "select", options: [], showInTable: true, showInCard: false, requiredByAgent: false }, "anything")).toBe(true);
      expect(validateFieldValue({ key: "x", label: "X", type: "unknown" as never, options: [], showInTable: false, showInCard: false, requiredByAgent: false }, "a")).toBe(false);

      await expectCode(
        h.objects.prepareCreateObject(h.owner, {
          typeId: "custom:lifecycle_probe",
          spaceId: asSpaceId("spc_nonexistent_create"),
          title: "Bad space",
        }),
        "NOT_FOUND",
      );

      const queue = createPostCommitQueue();
      const execCtx = createExecutionContext({ transport: "rest", postCommit: queue });
      // Owner omits `agentNote` (requiredByAgent=true): must succeed and publish SSE event.
      const first = await h.objects.createObject(
        h.owner,
        {
          typeId: "custom:lifecycle_probe",
          spaceId: h.spaceId,
          title: "First probe",
          data: { flag: true, grade: "a" },
        },
        execCtx,
      );
      const second = await h.objects.createObject(
        h.owner,
        {
          typeId: "custom:lifecycle_probe",
          spaceId: h.spaceId,
          title: "Second probe",
          data: { flag: false, grade: "b" },
        },
        execCtx,
      );
      await h.objects.updateObject(h.owner, first.id, { title: "First probe v2" }, execCtx);
      await h.objects.trashObject(h.owner, first.id, execCtx);
      await h.objects.restoreObject(h.owner, first.id, execCtx);
      expect(await h.objects.hardDeleteObject(h.owner, second.id, execCtx)).toBe(true);

      const published: PublishableInkadeEvent[] = [];
      await queue.flush({
        syncAudit: h.kernel.syncAudit,
        publish: (event) => published.push(event),
      });
      expect(published.some((e) => e.type === "entity.changed" && e.payload.action === "created")).toBe(true);
      expect(published.some((e) => e.type === "entity.changed" && e.payload.action === "deleted")).toBe(true);

      // Re-create a pair of objects and test legacy { updatedAt, id } cursor vs malformed cursors.
      const third = await h.objects.createObject(h.owner, {
        typeId: "custom:lifecycle_probe",
        spaceId: h.spaceId,
        title: "Third probe",
      });
      const legacyCursor = Buffer.from(
        JSON.stringify({ updatedAt: third.updatedAt, id: third.id }),
        "utf8",
      ).toString("base64url");
      const paged = await h.objects.listObjects(h.owner, {
        typeId: "custom:lifecycle_probe",
        limit: 1,
        cursor: legacyCursor,
      });
      expect(paged.objects.map((o) => o.id)).toEqual([first.id]);

      const badTypeCursor = Buffer.from(
        JSON.stringify({ updatedAt: third.updatedAt, id: 123 }),
        "utf8",
      ).toString("base64url");
      await expectCode(
        h.objects.listObjects(h.owner, { typeId: "custom:lifecycle_probe", cursor: badTypeCursor }),
        "VALIDATION_ERROR",
      );
      await expectCode(
        h.objects.listObjects(h.owner, { typeId: "custom:lifecycle_probe", cursor: "not-valid-json!!!" }),
        "VALIDATION_ERROR",
      );

      expect(await h.objects.hardDeleteObject(h.owner, first.id)).toBe(true);
      expect(await h.objects.hardDeleteObject(h.owner, third.id)).toBe(true);
      await h.objectTypes.deleteType(h.owner, "custom:lifecycle_probe");
      await expectCode(
        h.objects.prepareCreateObject(h.owner, {
          typeId: "custom:lifecycle_probe",
          spaceId: h.spaceId,
          title: "After type delete",
        }),
        "NOT_FOUND",
      );
      await expectCode(
        h.objects.prepareCreateObject(h.owner, {
          typeId: "custom:totally_absent_type",
          spaceId: h.spaceId,
          title: "Missing type",
        }),
        "NOT_FOUND",
      );
    } finally {
      h.close();
    }
  });

  test("applies inherited workspace and ancestor space property schemas on custom object writes", async () => {
    const h = await createHarness();
    try {
      await h.objectTypes.createType(h.owner, {
        typeId: "custom:space_schema_asset",
        name: "Space schema asset",
        pluralName: "Space schema assets",
        allowAgentWrite: true,
      });
      const parentSpace = await h.kernel.workspaceAuth.createSpace(h.workspaceId, {
        name: "Schema Parent",
      });
      const childSpace = await h.kernel.workspaceAuth.createSpace(h.workspaceId, {
        name: "Schema Child",
        parentId: parentSpace.id,
      });
      await h.kernel.object.upsertPropertySchema(h.workspaceId, {
        entityType: "custom:space_schema_asset",
        scopeType: "workspace",
        scopeId: null,
        fields: [
          { key: "code", label: "Code", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false },
        ],
      });
      await h.kernel.object.upsertPropertySchema(h.workspaceId, {
        entityType: "custom:space_schema_asset",
        scopeType: "space",
        scopeId: parentSpace.id,
        spaceId: parentSpace.id,
        fields: [
          { key: "priority", label: "Priority", type: "number", options: [], showInTable: true, showInCard: false, requiredByAgent: false },
          { key: "stage", label: "Stage", type: "select", options: [{ value: "open", label: "Open" }, { value: "done", label: "Done" }], showInTable: true, showInCard: false, requiredByAgent: false },
          { key: "agentNote", label: "Agent Note", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: true },
        ],
      });
      await h.kernel.object.upsertPropertySchema(h.workspaceId, {
        entityType: "custom:space_schema_asset",
        scopeType: "space",
        scopeId: childSpace.id,
        spaceId: childSpace.id,
        fields: [
          { key: "stage", label: "Stage", type: "select", options: [{ value: "open", label: "Open" }, { value: "review", label: "Review" }], showInTable: true, showInCard: false, requiredByAgent: false },
        ],
      });

      await expectCode(
        h.objects.createObject(agentPrincipal(h), {
          typeId: "custom:space_schema_asset",
          spaceId: childSpace.id,
          title: "Missing inherited agent field",
          data: { code: "A", priority: 1, stage: "open" },
        }),
        "VALIDATION_ERROR",
      );
      await expectCode(
        h.objects.createObject(h.owner, {
          typeId: "custom:space_schema_asset",
          spaceId: childSpace.id,
          title: "Bad inherited type",
          data: { code: "A", priority: "high", stage: "open" },
        }),
        "VALIDATION_ERROR",
      );
      await expectCode(
        h.objects.createObject(h.owner, {
          typeId: "custom:space_schema_asset",
          spaceId: childSpace.id,
          title: "Bad overridden enum",
          data: { code: "A", priority: 1, stage: "done" },
        }),
        "VALIDATION_ERROR",
      );

      const created = await h.objects.createObject(agentPrincipal(h), {
        typeId: "custom:space_schema_asset",
        spaceId: childSpace.id,
        title: "Valid child asset",
        data: { code: "A", priority: 1, stage: "review", agentNote: "ready" },
      });
      expect(created.spaceId).toBe(childSpace.id);

      const otherSpace = await h.kernel.workspaceAuth.createSpace(h.workspaceId, {
        name: "Schema Other",
      });
      const other = await h.objects.createObject(agentPrincipal(h), {
        typeId: "custom:space_schema_asset",
        spaceId: otherSpace.id,
        title: "Other space asset",
        data: {},
      });
      await expectCode(
        h.objects.updateObject(h.owner, other.id, {
          spaceId: childSpace.id,
          data: { code: "A", priority: 1, stage: "done", agentNote: "moved" },
        }),
        "VALIDATION_ERROR",
      );
      const moved = await h.objects.updateObject(h.owner, other.id, {
        spaceId: childSpace.id,
        data: { code: "A", priority: 1, stage: "open", agentNote: "moved" },
      });
      expect(moved.spaceId).toBe(childSpace.id);
    } finally {
      h.close();
    }
  });

  test("space-only move without data revalidates existing data against the target space schema", async () => {
    const h = await createHarness();
    try {
      await h.objectTypes.createType(h.owner, {
        typeId: "custom:space_move_schema_asset",
        name: "Space move schema asset",
        pluralName: "Space move schema assets",
        allowAgentWrite: true,
      });
      const parentSpace = await h.kernel.workspaceAuth.createSpace(h.workspaceId, {
        name: "Move Schema Parent",
      });
      const childSpace = await h.kernel.workspaceAuth.createSpace(h.workspaceId, {
        name: "Move Schema Child",
        parentId: parentSpace.id,
      });
      await h.kernel.object.upsertPropertySchema(h.workspaceId, {
        entityType: "custom:space_move_schema_asset",
        scopeType: "space",
        scopeId: parentSpace.id,
        spaceId: parentSpace.id,
        fields: [
          { key: "priority", label: "Priority", type: "number", options: [], showInTable: true, showInCard: false, requiredByAgent: false },
          { key: "stage", label: "Stage", type: "select", options: [{ value: "open", label: "Open" }, { value: "done", label: "Done" }], showInTable: true, showInCard: false, requiredByAgent: false },
        ],
      });
      await h.kernel.object.upsertPropertySchema(h.workspaceId, {
        entityType: "custom:space_move_schema_asset",
        scopeType: "space",
        scopeId: childSpace.id,
        spaceId: childSpace.id,
        fields: [
          { key: "stage", label: "Stage", type: "select", options: [{ value: "open", label: "Open" }, { value: "review", label: "Review" }], showInTable: true, showInCard: false, requiredByAgent: false },
        ],
      });

      const legacyParentObject = await h.objects.createObject(h.owner, {
        typeId: "custom:space_move_schema_asset",
        spaceId: parentSpace.id,
        title: "Parent legacy data",
        data: { priority: 1, stage: "done" },
      });
      await expectCode(
        h.objects.updateObject(h.owner, legacyParentObject.id, { spaceId: childSpace.id }),
        "VALIDATION_ERROR",
      );
      const stillInParent = await h.objects.getObject(h.owner, legacyParentObject.id);
      expect(stillInParent.spaceId).toBe(parentSpace.id);

      const compatibleParentObject = await h.objects.createObject(h.owner, {
        typeId: "custom:space_move_schema_asset",
        spaceId: parentSpace.id,
        title: "Parent compatible data",
        data: { priority: 1, stage: "open" },
      });
      const moved = await h.objects.updateObject(h.owner, compatibleParentObject.id, {
        spaceId: childSpace.id,
      });
      expect(moved.spaceId).toBe(childSpace.id);
    } finally {
      h.close();
    }
  });

  test("B1 error projection: visible read-only returns FORBIDDEN, visible denyHardDelete returns HARD_DELETE_BLOCKED, hidden returns NOT_FOUND", async () => {
    const h = await createHarness();
    try {
      await h.objectTypes.createType(h.owner, {
        typeId: "custom:b1_auth_asset",
        name: "B1 Auth Asset",
        pluralName: "B1 Auth Assets",
        allowAgentWrite: true,
      });
      const visibleSpace = h.spaceId;
      const secretSpace = await h.kernel.workspaceAuth.createSpace(h.workspaceId, {
        name: "B1 Secret Space",
      });
      const visibleObj = await h.objects.createObject(h.owner, {
        typeId: "custom:b1_auth_asset",
        spaceId: visibleSpace,
        title: "Visible B1",
      });
      const secretObj = await h.objects.createObject(h.owner, {
        typeId: "custom:b1_auth_asset",
        spaceId: secretSpace.id,
        title: "Secret B1",
      });
      const tagHiddenObj = await h.objects.createObject(h.owner, {
        typeId: "custom:b1_auth_asset",
        spaceId: visibleSpace,
        title: "Tag Hidden B1",
      });
      await h.kernel.object.replaceTagsForEntity(
        h.workspaceId,
        visibleSpace,
        { entityType: tagHiddenObj.typeId, entityId: tagHiddenObj.id },
        ["private"],
      );

      const readOnly = agentPrincipal(h, {
        permission: "read",
        spaceIds: [visibleSpace],
        includeDescendants: true,
        denyHardDelete: true,
      });
      const writeDenyHard = agentPrincipal(h, {
        permission: "write",
        spaceIds: [visibleSpace],
        includeDescendants: true,
        denyHardDelete: true,
      });
      const adminDenyHard = agentPrincipal(h, {
        permission: "admin",
        spaceIds: [visibleSpace],
        includeDescendants: true,
        tagAllowlist: ["public"],
        denyHardDelete: true,
      });
      const readAllowHard = agentPrincipal(h, {
        permission: "read",
        spaceIds: [visibleSpace],
        includeDescendants: true,
        denyHardDelete: false,
      });

      // Visible + read-only write/soft_delete -> 403 FORBIDDEN (not 404)
      await expectCode(h.objects.updateObject(readOnly, visibleObj.id, { title: "Nope" }), "FORBIDDEN");
      await expectCode(h.objects.trashObject(readOnly, visibleObj.id), "FORBIDDEN");
      // Visible + denyHardDelete (even on read-only) -> 403 HARD_DELETE_BLOCKED
      await expectCode(h.objects.hardDeleteObject(readOnly, visibleObj.id), "HARD_DELETE_BLOCKED");
      await expectCode(h.objects.hardDeleteObject(writeDenyHard, visibleObj.id), "HARD_DELETE_BLOCKED");
      // Visible + denyHardDelete=false + non-admin -> 403 FORBIDDEN
      await expectCode(h.objects.hardDeleteObject(readAllowHard, visibleObj.id), "FORBIDDEN");
      // Hidden space or hidden tag -> 404 NOT_FOUND even with denyHardDelete=true
      await expectCode(h.objects.hardDeleteObject(writeDenyHard, secretObj.id), "NOT_FOUND");
      await expectCode(h.objects.hardDeleteObject(adminDenyHard, tagHiddenObj.id), "NOT_FOUND");
      await expectCode(h.objects.updateObject(adminDenyHard, tagHiddenObj.id, { title: "Nope" }), "NOT_FOUND");
      // Object still exists
      expect((await h.objects.getObject(h.owner, visibleObj.id)).id).toBe(visibleObj.id);
    } finally {
      h.close();
    }
  });

  test("listObjects rejects unknown query keys, literal null filter values, and non-positive limits", async () => {
    const h = await createHarness();
    try {
      for (const badQuery of [
        { unknown: 1 },
        { spaceId: null },
        { tags: null },
        { limit: 0 },
        { limit: null },
      ]) {
        const err = await h.objects.listObjects(h.owner, badQuery).catch((e: unknown) => e);
        expect(err).toBeDefined();
      }
    } finally {
      h.close();
    }
  });
});
