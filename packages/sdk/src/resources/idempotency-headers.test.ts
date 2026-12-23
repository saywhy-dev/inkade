import { describe, expect, test } from "bun:test";
import { asDocumentId, asEntityCommentId, asProjectId, asSpaceId } from "@inkade/core";
import { InkadeClient } from "../client.ts";
import type { FetchLike } from "../http-transport.ts";
import { jsonResponse } from "../test-helpers/index.ts";

interface CapturedCall {
  readonly url: string;
  readonly method: string;
  readonly idempotencyKey: string | null;
}

function createCapturingClient(): {
  readonly client: InkadeClient;
  readonly calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fetchFn: FetchLike = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? "GET",
      idempotencyKey: headers.get("Idempotency-Key"),
    });
    if (url.includes("/spaces")) return Promise.resolve(jsonResponse({ space: { id: "spc_1" } }, 201));
    if (url.includes("/projects")) return Promise.resolve(jsonResponse({ project: { id: "prj_1" } }, 201));
    if (url.includes("/objects")) return Promise.resolve(jsonResponse({ object: { id: "obj_1" } }, 201));
    if (url.includes("/entity-links")) return Promise.resolve(jsonResponse({ link: { id: "lnk_1" } }, 201));
    if (url.includes("/comments")) return Promise.resolve(jsonResponse({ comment: { id: "cmt_1" } }, 201));
    return Promise.resolve(jsonResponse({}, 200));
  };
  return {
    client: new InkadeClient({ baseUrl: "http://localhost", fetch: fetchFn }),
    calls,
  };
}

describe("SDK create() Idempotency-Key header forwarding", () => {
  test("forwards Idempotency-Key for spaces, projects, objects, and entityLinks when provided", async () => {
    const { client, calls } = createCapturingClient();

    await client.spaces.create(
      { parentId: null, name: "Notes", slug: "notes" },
      { idempotencyKey: "idem-sdk-space-1" },
    );
    await client.projects.create(
      { spaceId: asSpaceId("spc_1"), name: "Alpha" },
      { idempotencyKey: "idem-sdk-proj-1" },
    );
    await client.objects.create(
      { typeId: "custom:book", spaceId: asSpaceId("spc_1"), title: "DDIA" },
      { idempotencyKey: "idem-sdk-obj-1" },
    );
    await client.links.create(
      {
        srcType: "document",
        srcId: asDocumentId("doc_1"),
        dstType: "project",
        dstId: asProjectId("prj_1"),
        relationKind: "relates_to",
      },
      { idempotencyKey: "idem-sdk-link-1" },
    );

    expect(calls).toEqual([
      { url: "http://localhost/api/v1/spaces", method: "POST", idempotencyKey: "idem-sdk-space-1" },
      { url: "http://localhost/api/v1/projects", method: "POST", idempotencyKey: "idem-sdk-proj-1" },
      { url: "http://localhost/api/v1/objects", method: "POST", idempotencyKey: "idem-sdk-obj-1" },
      { url: "http://localhost/api/v1/entity-links", method: "POST", idempotencyKey: "idem-sdk-link-1" },
    ]);
  });

  test("omits Idempotency-Key header when options are absent", async () => {
    const { client, calls } = createCapturingClient();

    await client.spaces.create({ parentId: null, name: "Plain", slug: "plain" });
    await client.projects.create({ spaceId: asSpaceId("spc_1"), name: "Plain" });
    await client.objects.create({
      typeId: "custom:book",
      spaceId: asSpaceId("spc_1"),
      title: "Plain",
    });
    await client.links.create({
      srcType: "document",
      srcId: asDocumentId("doc_1"),
      dstType: "project",
      dstId: asProjectId("prj_1"),
      relationKind: "relates_to",
    });

    expect(calls.every((call) => call.idempotencyKey === null)).toBe(true);
  });

  test("forwards Idempotency-Key for comments.create and comments.reply without adding root core values", async () => {
    const { client, calls } = createCapturingClient();
    await client.comments.create(
      {
        targetType: "document",
        targetId: "doc_1",
        anchorKind: "entity",
        bodyMarkdown: "keyed",
      },
      { idempotencyKey: "idem-sdk-comment-1" },
    );
    await client.comments.reply(
      asEntityCommentId("cmt_1"),
      { bodyMarkdown: "reply" },
      { idempotencyKey: "idem-sdk-reply-1" },
    );
    expect(calls).toEqual([
      {
        url: "http://localhost/api/v1/comments",
        method: "POST",
        idempotencyKey: "idem-sdk-comment-1",
      },
      {
        url: "http://localhost/api/v1/comments/cmt_1/replies",
        method: "POST",
        idempotencyKey: "idem-sdk-reply-1",
      },
    ]);
  });
});
