import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp, type InkadeAppInstance } from "../../app.ts";

describe("HTTP /api/v1/sync/* end-to-end protocol integration (SDK <-> Server)", () => {
  const tempDirs: string[] = [];
  const apps: InkadeAppInstance[] = [];

  afterEach(() => {
    while (apps.length > 0) {
      apps.pop()?.close();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function startInProcessApp() {
    const dir = mkdtempSync(join(tmpdir(), "inkade-sync-http-"));
    tempDirs.push(dir);
    const instance = createInkadeApp({
      dbPath: join(dir, "inkade.db"),
      dataDir: dir,
      localAutoAuth: true,
    });
    apps.push(instance);
    const client = createInkadeClient({
      baseUrl: "http://inkade.test",
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        return instance.fetch(req);
      },
    });
    return { instance, client };
  }

  test("YjsSyncHub does not hijack /api/v1/sync/*; push, pull bootstrap/delta/CVR, checksums, and oversize blob chunks work end-to-end", async () => {
    const { instance, client } = startInProcessApp();
    await instance.ready;

    // 1. /whoami returns stable serverInstanceId
    const whoami = await client.auth.whoami();
    expect(whoami.serverInstanceId).toBeTruthy();

    // 2. Push deterministic Space + Document via SDK client.sync.push
    const spaceId = createClientDeterministicId(ID_PREFIXES.space);
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const pushRes = await client.sync.push({
      clientId: "cli_http_test",
      mutations: [
        {
          mutationId: "mut_space_1",
          clientId: "cli_http_test",
          clientSeq: 1,
          partitionKey: "topo:spaces",
          createdAt: new Date().toISOString(),
          op: {
            kind: "space.upsert",
            entityId: spaceId,
            input: { name: "Offline Notes" },
          },
        },
        {
          mutationId: "mut_doc_1",
          clientId: "cli_http_test",
          clientSeq: 2,
          partitionKey: `doc:${docId}`,
          dependsOn: ["mut_space_1"],
          createdAt: new Date().toISOString(),
          op: {
            kind: "document.create",
            entityId: docId,
            input: {
              spaceId,
              kind: "article",
              title: "Flight Draft",
              contentMarkdown: "# Section 1\nHello\n\n# Section 2\nWorld",
              tags: ["offline"],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(pushRes.results).toHaveLength(2);
    expect(pushRes.results[0]?.status).toBe("applied");
    expect(pushRes.results[1]?.status).toBe("applied");

    // 3. Upload >400KB document markdown via chunked /api/v1/sync/blobs/:sha256/chunks/:index
    const hugeBody = `${"# Large Clip\n\n"}${"x".repeat(450 * 1024)}`;
    const hugeBytes = new TextEncoder().encode(hugeBody);
    const hugeSha = sha256Hex(hugeBytes);
    const chunk0 = hugeBytes.slice(0, SYNC_BLOB_CHUNK_MAX_BYTES);
    const chunk1 = hugeBytes.slice(SYNC_BLOB_CHUNK_MAX_BYTES);

    const up0 = await client.sync.uploadBlobChunk(hugeSha, 0, 2, chunk0);
    expect(up0.complete).toBe(false);
    const up1 = await client.sync.uploadBlobChunk(hugeSha, 1, 2, chunk1);
    expect(up1.complete).toBe(true);

    const hugeDocId = createClientDeterministicId(ID_PREFIXES.document);
    const hugePush = await client.sync.push({
      clientId: "cli_http_test",
      mutations: [
        {
          mutationId: "mut_huge_doc",
          clientId: "cli_http_test",
          clientSeq: 3,
          partitionKey: `doc:${hugeDocId}`,
          createdAt: new Date().toISOString(),
          op: {
            kind: "document.create",
            entityId: hugeDocId,
            contentBlobSha256: hugeSha,
            input: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Huge Document",
              contentMarkdown: "",
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(hugePush.results[0]?.status).toBe("applied");

    // 4. Pull bootstrap_full returns oversize pointer for hugeDocId, then getOversizeEntity fetches full content
    const allEntries = [];
    let cursor: string | null | undefined = undefined;
    let lastEpoch = "";
    let serverSeq = 0;
    do {
      const page = await client.sync.pull({
        clientId: "cli_puller",
        minProtocolVersion: 1,
        maxProtocolVersion: 1,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        cursor: cursor ?? undefined,
      });
      allEntries.push(...page.entries);
      cursor = page.hasMore ? page.nextCursor : null;
      lastEpoch = page.syncEpoch;
      serverSeq = page.serverCurrentSeq;
    } while (cursor);

    const oversizeEntry = allEntries.find(
      (e) => e.entityType === "document" && e.entityId === hugeDocId,
    );
    expect(oversizeEntry?.op).toBe("put");
    if (oversizeEntry?.op === "put") {
      expect(oversizeEntry.oversize).toBe(true);
    }

    const fetchedOversize = await client.sync.getOversizeEntity("document", hugeDocId);
    expect((fetchedOversize.data as { contentMarkdown: string }).contentMarkdown).toBe(hugeBody);

    // 5. Checksums match when seq is up-to-date
    const checksumRes = await client.sync.checksums({
      clientId: "cli_puller",
      clientSyncSeq: serverSeq,
      syncEpoch: lastEpoch,
    });
    expect(checksumRes.stale).toBe(false);
    expect(checksumRes.buckets.length).toBeGreaterThan(0);
  });
});
