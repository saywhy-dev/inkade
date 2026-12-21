import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { saveClipperSettingsForTests as saveClipperSettings } from "../test-helpers/seed-connection.ts";
import { asSpaceId, SYNC_WIRE_PROTOCOL_VERSION, type SyncPushRequest } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";

import {
  createDeferredResponse,
  jsonResponse,
  makeSampleArticle,
} from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { dispatchBackgroundMessage } from "./router.ts";

const SAMPLE_ARTICLE = makeSampleArticle({
  url: "https://example.com/post",
  title: "Handler Dispatch Spec",
  markdown: "# Handler Dispatch Spec\n\nBody",
});

describe("@inkade/clipper uiClipArticle URL dedupe", () => {
  let webExt: InstalledWebExtMock;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    initInkadeI18n("zh-CN");
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve(undefined),
      tabsSendMessage: () => Promise.resolve(undefined),
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    webExt.restore();
    initInkadeI18n("zh-CN");
  });

  test("S11-F01: region clips opt out of URL dedupe so an existing clip body is never overwritten", async () => {
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_dedupe",
      defaultSpaceId: asSpaceId("spc_1"),
      saveHtmlSnapshot: false,
    });

    const existingDoc = {
      id: "doc_existing_full",
      workspaceId: "ws_1",
      spaceId: "spc_1",
      kind: "clip" as const,
      title: "Handler Dispatch Spec",
      slug: "handler-dispatch-spec",
      dailyDate: null,
      contentMarkdown: "# Handler Dispatch Spec\n\nThe complete article body.",
      contentText: "The complete article body.",
      excerpt: "The complete article body.",
      tags: ["existing-tag"],
      sourceUrl: SAMPLE_ARTICLE.url,
      sourceMeta: {},
      properties: null,
      version: 4,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T00:00:00.000Z",
    };
    // A region clip keeps the page URL but only carries the picked fragment.
    const regionArticle = makeSampleArticle({
      url: SAMPLE_ARTICLE.url,
      title: SAMPLE_ARTICLE.title,
      markdown: "One picked paragraph.",
      excerpt: "One picked paragraph.",
    });

    const lookupUrls: string[] = [];
    const pushOps: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/clips/lookup")) {
        lookupUrls.push(url);
        return Promise.resolve(
          jsonResponse({
            found: true,
            normalizedUrl: SAMPLE_ARTICLE.url,
            document: existingDoc,
            comments: [],
            threadBindings: [],
          }),
        );
      }
      if (url.endsWith("/api/v1/sync/push") && method === "POST") {
        const body = typeof init?.body === "string" ? init.body : "{}";
        const req = JSON.parse(body) as SyncPushRequest;
        const results = req.mutations.map((mut) => {
          pushOps.push(mut.op.op);
          const entityId =
            mut.op.op === "prose.patch"
              ? mut.op.documentId
              : "entityId" in mut.op && typeof mut.op.entityId === "string"
                ? mut.op.entityId
                : existingDoc.id;
          return {
            mutationId: mut.mutationId,
            status: "applied" as const,
            canonicalEntityId: entityId,
            newVersion: existingDoc.version + 1,
            entity: { ...existingDoc, id: entityId, version: existingDoc.version + 1 },
          };
        });
        return Promise.resolve(
          jsonResponse({ protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, entityTypeManifestHash: "hash_v3", syncEpoch: "ep_1", serverCurrentSeq: 3, results }),
        );
      }
      return Promise.reject(new Error(`Unexpected API request: ${method} ${url}`));
    }) as unknown as typeof globalThis.fetch;

    // Region clip (dedupeByUrl: false) must create a new clip and never look up/overwrite.
    const regionRes = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.uiClipArticle, article: regionArticle, dedupeByUrl: false },
        { tabId: 9 },
        regionRes.sendResponse,
      ),
    ).toBe(true);
    expect(await regionRes.promise).toMatchObject({ ok: true });
    expect(lookupUrls).toHaveLength(0);
    expect(pushOps).toEqual(["object.upsert"]);

    // Reader "Save" keeps the historical default: dedupe onto the existing clip body.
    const readerRes = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.uiClipArticle, article: SAMPLE_ARTICLE },
        { tabId: 9 },
        readerRes.sendResponse,
      ),
    ).toBe(true);
    expect(await readerRes.promise).toMatchObject({ ok: true });
    expect(lookupUrls).toHaveLength(1);
    expect(lookupUrls[0]).toContain(encodeURIComponent(SAMPLE_ARTICLE.url));
    expect(pushOps).toEqual(["object.upsert", "prose.patch"]);
  });
});
