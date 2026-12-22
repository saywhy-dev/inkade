import type {
  CreateObjectInput,
  CreateObjectTypeInput,
  ObjectRecord,
  ObjectTypeRecord,
  OpenEntityType,
  UpdateObjectInput,
  UpdateObjectTypeInput,
} from "@inkade/core";
import {
  CREATE_OBJECT_ENDPOINT,
  CREATE_OBJECT_TYPE_ENDPOINT,
  DELETE_OBJECT_TYPE_ENDPOINT,
  GET_OBJECT_ENDPOINT,
  GET_OBJECT_TYPE_ENDPOINT,
  HARD_DELETE_OBJECT_ENDPOINT,
  LIST_OBJECT_TYPES_ENDPOINT,
  LIST_OBJECTS_ENDPOINT,
  RESTORE_OBJECT_ENDPOINT,
  TRASH_OBJECT_ENDPOINT,
  UPDATE_OBJECT_ENDPOINT,
  UPDATE_OBJECT_TYPE_ENDPOINT,
  type ListObjectsResponse as CoreListObjectsResponse,
  type ObjectsListQuery as CoreObjectsListQuery,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type ListObjectsResponse = CoreListObjectsResponse;

/**
 * Query filters for `GET /api/v1/objects`.
 * Matches strict route/service schemas: omit a field (or pass `undefined`) to leave it unfiltered;
 * literal `null` is not accepted as a filter value.
 */
export type ObjectsListQuery = CoreObjectsListQuery;

export interface ObjectTypesResource {
  list(): Promise<readonly ObjectTypeRecord[]>;
  get(typeId: OpenEntityType): Promise<ObjectTypeRecord>;
  create(input: CreateObjectTypeInput): Promise<ObjectTypeRecord>;
  update(typeId: OpenEntityType, input: UpdateObjectTypeInput): Promise<ObjectTypeRecord>;
  delete(typeId: OpenEntityType, expectedVersion?: number): Promise<boolean>;
}

export interface ObjectsResource {
  list(query?: ObjectsListQuery): Promise<ListObjectsResponse>;
  get(objectId: string): Promise<ObjectRecord>;
  create(
    input: CreateObjectInput,
    options?: { readonly idempotencyKey?: string | undefined },
  ): Promise<ObjectRecord>;
  update(objectId: string, input: UpdateObjectInput): Promise<ObjectRecord>;
  trash(objectId: string): Promise<ObjectRecord>;
  restore(objectId: string): Promise<ObjectRecord>;
  hardDelete(objectId: string): Promise<boolean>;
}

export function createObjectTypesResource(transport: InkadeHttpTransport): ObjectTypesResource {
  return {
    async list() {
      const res = await transport.requestContract(LIST_OBJECT_TYPES_ENDPOINT, {});
      return res.objectTypes;
    },
    async get(typeId) {
      const res = await transport.requestContract(GET_OBJECT_TYPE_ENDPOINT, {
        params: { typeId },
      });
      return res.objectType;
    },
    async create(input) {
      const res = await transport.requestContract(CREATE_OBJECT_TYPE_ENDPOINT, { body: input });
      return res.objectType;
    },
    async update(typeId, input) {
      const res = await transport.requestContract(UPDATE_OBJECT_TYPE_ENDPOINT, {
        params: { typeId },
        body: input,
      });
      return res.objectType;
    },
    async delete(typeId, expectedVersion) {
      const res = await transport.requestContract(DELETE_OBJECT_TYPE_ENDPOINT, {
        params: { typeId },
        query: { expectedVersion },
      });
      return res.deleted;
    },
  };
}

export function createObjectsResource(transport: InkadeHttpTransport): ObjectsResource {
  return {
    list(query) {
      return transport.requestContract(LIST_OBJECTS_ENDPOINT, { query });
    },
    async get(objectId) {
      const res = await transport.requestContract(GET_OBJECT_ENDPOINT, {
        params: { id: objectId },
      });
      return res.object;
    },
    async create(input, options) {
      const res = await transport.requestContract(
        CREATE_OBJECT_ENDPOINT,
        { body: input },
        options?.idempotencyKey
          ? { headers: { "Idempotency-Key": options.idempotencyKey } }
          : undefined,
      );
      return res.object;
    },
    async update(objectId, input) {
      const res = await transport.requestContract(UPDATE_OBJECT_ENDPOINT, {
        params: { id: objectId },
        body: input,
      });
      return res.object;
    },
    async trash(objectId) {
      const res = await transport.requestContract(TRASH_OBJECT_ENDPOINT, {
        params: { id: objectId },
      });
      return res.object;
    },
    async restore(objectId) {
      const res = await transport.requestContract(RESTORE_OBJECT_ENDPOINT, {
        params: { id: objectId },
      });
      return res.object;
    },
    async hardDelete(objectId) {
      const res = await transport.requestContract(HARD_DELETE_OBJECT_ENDPOINT, {
        params: { id: objectId },
      });
      return res.deleted;
    },
  };
}
