import type { ObjectRecord, ObjectTypeRecord, OpenEntityType } from "@inkade/core";
import { defineCommand } from "../../application/command-contract.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { ObjectService } from "./object-service.ts";
import type { ObjectTypeService } from "./object-type-service.ts";

export interface CreateObjectTypeCommandInput {
  readonly input: unknown;
}
export interface UpdateObjectTypeCommandInput {
  readonly typeId: OpenEntityType;
  readonly input: unknown;
}
export interface DeleteObjectTypeCommandInput {
  readonly typeId: OpenEntityType;
  readonly expectedVersion?: number | undefined;
}
export interface GetObjectCommandInput {
  readonly objectId: string;
}
export interface CreateObjectCommandInput {
  readonly input: unknown;
}
export interface UpdateObjectCommandInput {
  readonly objectId: string;
  readonly input: unknown;
}

function objectTypeTarget(typeId: OpenEntityType): { readonly resource: string } {
  return { resource: `object_type:${typeId}` };
}

function objectTarget(objectId: string): { readonly resource: string } {
  return { resource: `object:${objectId}` };
}

type PreparedCreateObjectType = Awaited<ReturnType<ObjectTypeService["prepareCreateType"]>>;
type PreparedUpdateObjectType = Awaited<ReturnType<ObjectTypeService["prepareUpdateType"]>>;
type PreparedDeleteObjectType = Awaited<ReturnType<ObjectTypeService["prepareDeleteType"]>>;
type PreparedCreateObject = Awaited<ReturnType<ObjectService["prepareCreateObject"]>>;
type PreparedUpdateObject = Awaited<ReturnType<ObjectService["prepareUpdateObject"]>>;
type PreparedTrashObject = Awaited<ReturnType<ObjectService["prepareTrashObject"]>>;
type PreparedRestoreObject = Awaited<ReturnType<ObjectService["prepareRestoreObject"]>>;
type PreparedHardDeleteObject = Awaited<ReturnType<ObjectService["prepareHardDeleteObject"]>>;

/** Decentralized command bundle: lock-free `prepare`, short transactional `commit`. */
export function createObjectCommands(
  objectTypes: ObjectTypeService,
  objects: ObjectService,
) {
  return {
    createObjectType: defineCommand<
      CreateObjectTypeCommandInput,
      PreparedCreateObjectType,
      ObjectTypeRecord
    >({
      kind: "object_type.create",
      mutatesSync: true,
      auditAction: "create_object_type",
      auditTarget: () => ({}),
      prepare: ({ principal, input }) => objectTypes.prepareCreateType(principal, input.input),
      commit: ({ principal, prepared, execCtx }) =>
        objectTypes.commitCreateType(principal, prepared, execCtx),
    }),

    updateObjectType: defineCommand<
      UpdateObjectTypeCommandInput,
      PreparedUpdateObjectType,
      ObjectTypeRecord
    >({
      kind: "object_type.update",
      mutatesSync: true,
      auditAction: "update_object_type",
      auditTarget: ({ input }) => objectTypeTarget(input.typeId),
      prepare: ({ principal, input }) =>
        objectTypes.prepareUpdateType(principal, input.typeId, input.input),
      commit: ({ principal, prepared, execCtx }) =>
        objectTypes.commitUpdateType(principal, prepared, execCtx),
    }),

    deleteObjectType: defineCommand<
      DeleteObjectTypeCommandInput,
      PreparedDeleteObjectType,
      boolean
    >({
      kind: "object_type.delete",
      mutatesSync: true,
      auditAction: "delete_object_type",
      auditTarget: ({ input }) => objectTypeTarget(input.typeId),
      prepare: ({ principal, input }) =>
        objectTypes.prepareDeleteType(principal, input.typeId, input.expectedVersion),
      commit: ({ principal, prepared, execCtx }) =>
        objectTypes.commitDeleteType(principal, prepared, execCtx),
    }),

    createObject: defineCommand<CreateObjectCommandInput, PreparedCreateObject, ObjectRecord>({
      kind: "object.create",
      mutatesSync: true,
      auditAction: "create_object",
      auditTarget: () => ({}),
      prepare: ({ principal, input }) => objects.prepareCreateObject(principal, input.input),
      commit: ({ principal, prepared, execCtx }) =>
        objects.commitCreateObject(principal, prepared, execCtx),
    }),

    updateObject: defineCommand<UpdateObjectCommandInput, PreparedUpdateObject, ObjectRecord>({
      kind: "object.update",
      mutatesSync: true,
      auditAction: "update_object",
      auditTarget: ({ input }) => objectTarget(input.objectId),
      prepare: ({ principal, input }) =>
        objects.prepareUpdateObject(principal, input.objectId, input.input),
      commit: ({ principal, prepared, execCtx }) =>
        objects.commitUpdateObject(principal, prepared, execCtx),
    }),

    trashObject: defineCommand<GetObjectCommandInput, PreparedTrashObject, ObjectRecord>({
      kind: "object.trash",
      mutatesSync: true,
      auditAction: "trash_object",
      auditTarget: ({ input }) => objectTarget(input.objectId),
      prepare: ({ principal, input }) => objects.prepareTrashObject(principal, input.objectId),
      commit: ({ principal, prepared, execCtx }) =>
        objects.commitTrashObject(principal, prepared, execCtx),
    }),

    restoreObject: defineCommand<GetObjectCommandInput, PreparedRestoreObject, ObjectRecord>({
      kind: "object.restore",
      mutatesSync: true,
      auditAction: "restore_object",
      auditTarget: ({ input }) => objectTarget(input.objectId),
      prepare: ({ principal, input }) => objects.prepareRestoreObject(principal, input.objectId),
      commit: ({ principal, prepared, execCtx }) =>
        objects.commitRestoreObject(principal, prepared, execCtx),
    }),

    hardDeleteObject: defineCommand<GetObjectCommandInput, PreparedHardDeleteObject, boolean>({
      kind: "object.hard_delete",
      mutatesSync: true,
      auditAction: "hard_delete_object",
      auditTarget: ({ input }) => objectTarget(input.objectId),
      prepare: ({ principal, input }) =>
        objects.prepareHardDeleteObject(principal, input.objectId),
      commit: ({ principal, prepared, execCtx }) =>
        objects.commitHardDeleteObject(principal, prepared, execCtx),
    }),
  };
}

export type ObjectCommands = ReturnType<typeof createObjectCommands>;

export type ObjectCommandExecutionContext = ExecutionContext;
export type ObjectCommandPrincipal = Principal;
