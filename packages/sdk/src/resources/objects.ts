import type {
  CreateObjectInput,
  CreateObjectTypeInput,
  ObjectRecord,
  ObjectTypeRecord,
  OpenEntityType,
  ParsedQueryObjectsInput,
  UpdateObjectInput,
  UpdateObjectTypeInput,
} from "@inkade/core";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface ListObjectsResponse {
  readonly objects: readonly ObjectRecord[];
  readonly nextCursor: string | null;
}

export interface ObjectTypesResource {
  list(): Promise<readonly ObjectTypeRecord[]>;
  get(typeId: OpenEntityType): Promise<ObjectTypeRecord>;
  create(input: CreateObjectTypeInput): Promise<ObjectTypeRecord>;
  update(typeId: OpenEntityType, input: UpdateObjectTypeInput): Promise<ObjectTypeRecord>;
  delete(typeId: OpenEntityType, expectedVersion?: number): Promise<boolean>;
}

export type ObjectsListQuery = {
  readonly [K in keyof ParsedQueryObjectsInput]?: ParsedQueryObjectsInput[K] | null;
};

export interface ObjectsResource {
  list(query?: ObjectsListQuery): Promise<ListObjectsResponse>;
  get(objectId: string): Promise<ObjectRecord>;
  create(input: CreateObjectInput): Promise<ObjectRecord>;
  update(objectId: string, input: UpdateObjectInput): Promise<ObjectRecord>;
  trash(objectId: string): Promise<ObjectRecord>;
  restore(objectId: string): Promise<ObjectRecord>;
  hardDelete(objectId: string): Promise<boolean>;
}

function queryString(query?: ObjectsListQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  const serialized = params.toString();
  return serialized.length > 0 ? `?${serialized}` : "";
}

export function createObjectTypesResource(transport: InkadeHttpTransport): ObjectTypesResource {
  return {
    async list() {
      const res = await transport.requestJson<{ readonly objectTypes: readonly ObjectTypeRecord[] }>(
        "/api/v1/object-types",
      );
      return res.objectTypes;
    },
    async get(typeId) {
      const res = await transport.requestJson<{ readonly objectType: ObjectTypeRecord }>(
        `/api/v1/object-types/${encodeURIComponent(typeId)}`,
      );
      return res.objectType;
    },
    async create(input) {
      const res = await transport.requestJson<{ readonly objectType: ObjectTypeRecord }>(
        "/api/v1/object-types",
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.objectType;
    },
    async update(typeId, input) {
      const res = await transport.requestJson<{ readonly objectType: ObjectTypeRecord }>(
        `/api/v1/object-types/${encodeURIComponent(typeId)}`,
        { method: "PATCH", body: JSON.stringify(input) },
      );
      return res.objectType;
    },
    async delete(typeId, expectedVersion) {
      const suffix =
        expectedVersion === undefined ? "" : `?expectedVersion=${encodeURIComponent(String(expectedVersion))}`;
      const res = await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/object-types/${encodeURIComponent(typeId)}${suffix}`,
        { method: "DELETE" },
      );
      return res.deleted;
    },
  };
}

export function createObjectsResource(transport: InkadeHttpTransport): ObjectsResource {
  return {
    list(query) {
      return transport.requestJson<ListObjectsResponse>(
        `/api/v1/objects${queryString(query)}`,
      );
    },
    async get(objectId) {
      const res = await transport.requestJson<{ readonly object: ObjectRecord }>(
        `/api/v1/objects/${encodeURIComponent(objectId)}`,
      );
      return res.object;
    },
    async create(input) {
      const res = await transport.requestJson<{ readonly object: ObjectRecord }>(
        "/api/v1/objects",
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.object;
    },
    async update(objectId, input) {
      const res = await transport.requestJson<{ readonly object: ObjectRecord }>(
        `/api/v1/objects/${encodeURIComponent(objectId)}`,
        { method: "PATCH", body: JSON.stringify(input) },
      );
      return res.object;
    },
    async trash(objectId) {
      const res = await transport.requestJson<{ readonly object: ObjectRecord }>(
        `/api/v1/objects/${encodeURIComponent(objectId)}`,
        { method: "DELETE" },
      );
      return res.object;
    },
    async restore(objectId) {
      const res = await transport.requestJson<{ readonly object: ObjectRecord }>(
        `/api/v1/objects/${encodeURIComponent(objectId)}/restore`,
        { method: "POST", body: "{}" },
      );
      return res.object;
    },
    async hardDelete(objectId) {
      const res = await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/objects/${encodeURIComponent(objectId)}/hard-delete`,
        { method: "POST", body: "{}" },
      );
      return res.deleted;
    },
  };
}
