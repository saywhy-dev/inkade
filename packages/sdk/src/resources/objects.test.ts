import { describe, expect, test } from "bun:test";
import { asObjectId } from "@inkade/core";
import { InkadeClient } from "../client.ts";
import type { FetchLike } from "../http-transport.ts";
import { jsonResponse } from "../test-helpers/index.ts";

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
}

function fakeFetch(handler: (url: string, method: string) => unknown): {
  readonly client: InkadeClient;
  readonly requests: readonly RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetchFn: FetchLike = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    requests.push({ url, method });
    return Promise.resolve(jsonResponse(handler(url, method)));
  };
  return {
    client: new InkadeClient({ baseUrl: "http://localhost", fetch: fetchFn }),
    requests,
  };
}

describe("SDK open-object resources", () => {
  test("map every method to the documented REST route", async () => {
    const objectType = {
      typeId: "custom:media_asset",
      name: "Media asset",
      pluralName: "Media assets",
      version: 1,
    };
    const object = { id: "obj_1", typeId: "custom:media_asset", title: "Asset" };
    const { client, requests } = fakeFetch((url) => {
      if (url.includes("/object-types")) return { objectTypes: [objectType], objectType };
      if (url.includes("/objects?")) return { objects: [object], nextCursor: null };
      if (url.includes("/hard-delete")) return { deleted: true };
      if (url.includes("/objects/")) return { object };
      return { deleted: true };
    });

    expect(await client.objectTypes.list()).toHaveLength(1);
    expect((await client.objectTypes.get("custom:media_asset")).typeId).toBe("custom:media_asset");
    const listed = await client.objects.list({ typeId: "custom:media_asset" });
    expect(listed.objects).toHaveLength(1);
    expect(listed.nextCursor).toBeNull();
    expect((await client.objects.get("obj_1")).id).toBe(asObjectId("obj_1"));
    expect((await client.objects.trash("obj_1")).id).toBe(asObjectId("obj_1"));
    expect((await client.objects.restore("obj_1")).id).toBe(asObjectId("obj_1"));
    expect(await client.objects.hardDelete("obj_1")).toBe(true);

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET http://localhost/api/v1/object-types",
      "GET http://localhost/api/v1/object-types/custom%3Amedia_asset",
      "GET http://localhost/api/v1/objects?typeId=custom%3Amedia_asset",
      "GET http://localhost/api/v1/objects/obj_1",
      "DELETE http://localhost/api/v1/objects/obj_1",
      "POST http://localhost/api/v1/objects/obj_1/restore",
      "POST http://localhost/api/v1/objects/obj_1/hard-delete",
    ]);
  });
});

describe("SDK open-object query serialization", () => {
  test("omits undefined query parameters and forwards optimistic versions", async () => {
    const { client, requests } = fakeFetch((url) => {
      if (url.includes("/object-types")) return { objectTypes: [], objectType: { typeId: "custom:media_asset" } };
      if (url.includes("/objects")) return { objects: [], nextCursor: null };
      return { deleted: true };
    });

    await client.objects.list();
    await client.objects.list({ typeId: undefined, spaceId: undefined });
    await client.objects.list({ typeId: undefined, spaceId: undefined, limit: 10 });
    await client.objects.list({ tags: ["alpha", "beta"], includeTrashed: true });
    await client.objectTypes.delete("custom:media_asset", 3);
    await client.objectTypes.delete("custom:media_asset");

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET http://localhost/api/v1/objects",
      "GET http://localhost/api/v1/objects",
      "GET http://localhost/api/v1/objects?limit=10",
      "GET http://localhost/api/v1/objects?tags=alpha%2Cbeta&includeTrashed=true",
      "DELETE http://localhost/api/v1/object-types/custom%3Amedia_asset?expectedVersion=3",
      "DELETE http://localhost/api/v1/object-types/custom%3Amedia_asset",
    ]);
  });
});
