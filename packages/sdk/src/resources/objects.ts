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
  createObjectEndpoint,
  createObjectTypeEndpoint,
  deleteObjectTypeEndpoint,
  getObjectEndpoint,
  getObjectTypeEndpoint,
  hardDeleteObjectEndpoint,
  listObjectTypesEndpoint,
  listObjectsEndpoint,
  restoreObjectEndpoint,
  trashObjectEndpoint,
  updateObjectEndpoint,
  updateObjectTypeEndpoint,
  type ListObjectsResponse as CoreListObjectsResponse,
  type ObjectsListQuery as CoreObjectsListQuery,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type ListObjectsResponse = CoreListObjectsResponse;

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
  create(input: CreateObjectInput): Promise<ObjectRecord>;
  update(objectId: string, input: UpdateObjectInput): Promise<ObjectRecord>;
  trash(objectId: string): Promise<ObjectRecord>;
  restore(objectId: string): Promise<ObjectRecord>;
  hardDelete(objectId: string): Promise<boolean>;
}

export function createObjectTypesResource(transport: InkadeHttpTransport): ObjectTypesResource {
  return {
    async list() {
      const res = await transport.requestContract(listObjectTypesEndpoint, {});
      return res.objectTypes;
    },
    async get(typeId) {
      const res = await transport.requestContract(getObjectTypeEndpoint, {
        params: { typeId },
      });
      return res.objectType;
    },
    async create(input) {
      const res = await transport.requestContract(createObjectTypeEndpoint, { body: input });
      return res.objectType;
    },
    async update(typeId, input) {
      const res = await transport.requestContract(updateObjectTypeEndpoint, {
        params: { typeId },
        body: input,
      });
      return res.objectType;
    },
    async delete(typeId, expectedVersion) {
      const res = await transport.requestContract(deleteObjectTypeEndpoint, {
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
      return transport.requestContract(listObjectsEndpoint, { query });
    },
    async get(objectId) {
      const res = await transport.requestContract(getObjectEndpoint, {
        params: { id: objectId },
      });
      return res.object;
    },
    async create(input) {
      const res = await transport.requestContract(createObjectEndpoint, { body: input });
      return res.object;
    },
    async update(objectId, input) {
      const res = await transport.requestContract(updateObjectEndpoint, {
        params: { id: objectId },
        body: input,
      });
      return res.object;
    },
    async trash(objectId) {
      const res = await transport.requestContract(trashObjectEndpoint, {
        params: { id: objectId },
      });
      return res.object;
    },
    async restore(objectId) {
      const res = await transport.requestContract(restoreObjectEndpoint, {
        params: { id: objectId },
      });
      return res.object;
    },
    async hardDelete(objectId) {
      const res = await transport.requestContract(hardDeleteObjectEndpoint, {
        params: { id: objectId },
      });
      return res.deleted;
    },
  };
}
