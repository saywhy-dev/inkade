import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_HOST_KIND } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

const startOpenHostServer = () =>
  startTestServer({ prefix: "inkade-open-host-test-" });

afterEach(cleanupAllTestServers);

describe("Phase 1 open host model and atomic claiming", () => {
  test("creates queued bindings with neutral host and atomically claims into concrete host slugs", async () => {
    const { baseUrl } = await startOpenHostServer();
    const client = createInkadeClient({ baseUrl });

    const doc = await client.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Open Host Dispatch Spec",
      contentMarkdown: "# Open Host\nReady for any host.",
    });

    const pendingOne = await client.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      anchor: null,
      adeKind: DEFAULT_HOST_KIND,
      externalThreadId: "thr_pending_open_1",
      title: "Pending task 1",
      status: "queued",
      unreadResult: false,
    });
    expect(pendingOne.adeKind).toBe("any");

    const claimedCursor = await client.threadBindings.claim(pendingOne.id, {
      adeKind: "Cursor",
      externalThreadId: "cur_1",
      deepLink: "cursor://thread/cur_1",
    });
    expect(claimedCursor.adeKind).toBe("cursor");
    expect(claimedCursor.externalThreadId).toBe("cur_1");
    expect(claimedCursor.deepLink).toBe("cursor://thread/cur_1");
    expect(claimedCursor.status).toBe("running");

    const pendingTwo = await client.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      anchor: null,
      adeKind: DEFAULT_HOST_KIND,
      externalThreadId: "thr_pending_open_2",
      title: "Pending task 2",
      status: "queued",
      unreadResult: false,
    });

    // Claiming duplicate (cursor, cur_1) must return 409 CONFLICT
    const dupRes = await fetch(
      `${baseUrl}/api/v1/thread-bindings/${encodeURIComponent(pendingTwo.id)}/claim`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          adeKind: "cursor",
          externalThreadId: "cur_1",
        }),
      },
    );
    expect(dupRes.status).toBe(409);

    // Same externalThreadId under a different open host slug ("opencode") succeeds
    const claimedOpencode = await client.threadBindings.claim(pendingTwo.id, {
      adeKind: "opencode",
      externalThreadId: "cur_1",
    });
    expect(claimedOpencode.adeKind).toBe("opencode");
    expect(claimedOpencode.externalThreadId).toBe("cur_1");

    // Arbitrary dotted/hyphenated host slug is also accepted directly
    const customBinding = await client.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      anchor: null,
      adeKind: "custom.ade-1",
      externalThreadId: "ext_custom_1",
      title: "Custom ADE run",
      status: "running",
      unreadResult: false,
    });
    expect(customBinding.adeKind).toBe("custom.ade-1");

    const listed = await client.threadBindings.list({
      targetType: "document",
      targetId: doc.id,
    });
    expect(listed.map((b) => b.adeKind).sort()).toEqual(["cursor", "custom.ade-1", "opencode"]);
  });
});
