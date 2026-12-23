import {
  createObjectTypeInputSchema,
  InkadeError,
  isCustomEntityType,
  updateObjectTypeInputSchema,
  type ObjectTypeRecord,
  type OpenEntityType,
  type ParsedCreateObjectTypeInput,
  type ParsedUpdateObjectTypeInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { PostCommitQueue } from "../../application/post-commit.ts";
import { entityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  assertPrincipalGovernanceAllowed,
  assertScope,
  getAllWorkspaceSpaces,
} from "../scope-guard.ts";

export interface ObjectTypeServiceDeps {
  readonly kernel: InkadeDbKernel;
}

interface PreparedCreateObjectType {
  readonly input: ParsedCreateObjectTypeInput;
}

interface PreparedUpdateObjectType {
  readonly typeId: OpenEntityType;
  readonly input: ParsedUpdateObjectTypeInput;
}

interface PreparedDeleteObjectType {
  readonly typeId: OpenEntityType;
  readonly expectedVersion?: number | undefined;
}

/** Governance-protected registry for `custom:*` object types. Built-in rows stay immutable. */
export class ObjectTypeService {
  constructor(private readonly deps: ObjectTypeServiceDeps) {}

  private async assertGovernance(principal: Principal, action: string): Promise<void> {
    assertPrincipalGovernanceAllowed(principal, action);
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    assertScope(
      principal.scope,
      "admin",
      { entityType: CORE_ENTITY_TYPES.byKey.ObjectType, spaceId: null },
      allSpaces,
    );
  }

  private publishChanged(
    principal: Principal,
    typeId: OpenEntityType,
    action: "created" | "updated" | "deleted",
    postCommit: PostCommitQueue | undefined,
  ): void {
    if (postCommit === undefined || !isCustomEntityType(typeId)) return;
    postCommit.enqueueEntityEvent(
      entityChanged(
        { workspaceId: principal.workspaceId, actorType: principal.actorType },
        { entityType: typeId, id: typeId, spaceId: null },
        { entity: typeId, action, entityId: typeId },
      ),
    );
  }

  async listTypes(
    principal: Principal,
    options?: { readonly includeDeleted?: boolean | undefined },
  ): Promise<readonly ObjectTypeRecord[]> {
    const rows = await this.deps.kernel.object.listObjectTypes(principal.workspaceId, options);
    return rows.map((row) => row);
  }

  async getType(principal: Principal, typeId: OpenEntityType): Promise<ObjectTypeRecord> {
    const row = await this.deps.kernel.object.getObjectType(principal.workspaceId, typeId);
    if (!row || row.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Object type "${typeId}" not found`);
    }
    return row;
  }

  async prepareCreateType(
    principal: Principal,
    rawInput: unknown,
  ): Promise<PreparedCreateObjectType> {
    const input: ParsedCreateObjectTypeInput = createObjectTypeInputSchema.parse(rawInput);
    if (!isCustomEntityType(input.typeId)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Object type "${input.typeId}" is built-in and immutable`,
      );
    }
    await this.assertGovernance(principal, "create_object_type");
    return { input };
  }

  async commitCreateType(
    principal: Principal,
    prepared: PreparedCreateObjectType,
    execCtx?: ExecutionContext,
  ): Promise<ObjectTypeRecord> {
    const { input } = prepared;
    const created = await this.deps.kernel.object.createObjectType(principal.workspaceId, {
      typeId: input.typeId,
      name: input.name,
      pluralName: input.pluralName,
      icon: input.icon,
      description: input.description,
      capabilities: input.capabilities,
      defaultLayout: input.defaultLayout,
      allowAgentWrite: input.allowAgentWrite,
    });
    this.publishChanged(principal, created.typeId, "created", execCtx?.postCommit);
    return created;
  }

  async createType(
    principal: Principal,
    rawInput: unknown,
    execCtx?: ExecutionContext,
  ): Promise<ObjectTypeRecord> {
    const prepared = await this.prepareCreateType(principal, rawInput);
    return this.commitCreateType(principal, prepared, execCtx);
  }

  async prepareUpdateType(
    principal: Principal,
    typeId: OpenEntityType,
    rawInput: unknown,
  ): Promise<PreparedUpdateObjectType> {
    const input: ParsedUpdateObjectTypeInput = updateObjectTypeInputSchema.parse(rawInput);
    if (!isCustomEntityType(typeId)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Object type "${typeId}" is built-in and immutable`,
      );
    }
    await this.assertGovernance(principal, "update_object_type");
    const existing = await this.getType(principal, typeId);
    if (
      input.expectedVersion !== undefined &&
      existing.version !== input.expectedVersion
    ) {
      throw new InkadeError(
        "VERSION_CONFLICT",
        `Object type "${typeId}" version mismatch: expected ${input.expectedVersion}, got ${existing.version}`,
      );
    }
    return { typeId, input };
  }

  async commitUpdateType(
    principal: Principal,
    prepared: PreparedUpdateObjectType,
    execCtx?: ExecutionContext,
  ): Promise<ObjectTypeRecord> {
    const { typeId, input } = prepared;
    const updated = await this.deps.kernel.object.updateObjectType(
      principal.workspaceId,
      typeId,
      {
        name: input.name,
        pluralName: input.pluralName,
        icon: input.icon,
        description: input.description,
        capabilities: input.capabilities,
        defaultLayout: input.defaultLayout,
        allowAgentWrite: input.allowAgentWrite,
        expectedVersion: input.expectedVersion,
      },
    );
    this.publishChanged(principal, typeId, "updated", execCtx?.postCommit);
    return updated;
  }

  async updateType(
    principal: Principal,
    typeId: OpenEntityType,
    rawInput: unknown,
    execCtx?: ExecutionContext,
  ): Promise<ObjectTypeRecord> {
    const prepared = await this.prepareUpdateType(principal, typeId, rawInput);
    return this.commitUpdateType(principal, prepared, execCtx);
  }

  async prepareDeleteType(
    principal: Principal,
    typeId: OpenEntityType,
    expectedVersion?: number,
  ): Promise<PreparedDeleteObjectType> {
    if (!isCustomEntityType(typeId)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Object type "${typeId}" is built-in and immutable`,
      );
    }
    await this.assertGovernance(principal, "delete_object_type");
    await this.getType(principal, typeId);
    const liveCount = await this.deps.kernel.object.countLiveObjectsByType(
      principal.workspaceId,
      typeId,
    );
    if (liveCount > 0) {
      throw new InkadeError(
        "CONFLICT",
        `Cannot delete object type "${typeId}" while ${liveCount} live objects reference it`,
      );
    }
    return { typeId, expectedVersion };
  }

  async commitDeleteType(
    principal: Principal,
    prepared: PreparedDeleteObjectType,
    execCtx?: ExecutionContext,
  ): Promise<boolean> {
    const deleted = await this.deps.kernel.object.softDeleteObjectType(
      principal.workspaceId,
      prepared.typeId,
      prepared.expectedVersion,
    );
    if (deleted) this.publishChanged(principal, prepared.typeId, "deleted", execCtx?.postCommit);
    return deleted;
  }

  async deleteType(
    principal: Principal,
    typeId: OpenEntityType,
    expectedVersion?: number,
    execCtx?: ExecutionContext,
  ): Promise<boolean> {
    const prepared = await this.prepareDeleteType(principal, typeId, expectedVersion);
    return this.commitDeleteType(principal, prepared, execCtx);
  }
}
