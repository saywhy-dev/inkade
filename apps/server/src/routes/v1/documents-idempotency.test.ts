import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../../app.ts";

interface DocumentCreateBody {
  readonly document: { readonly id: string; readonly title: string; readonly version: number };
}

async function startServer(): Promise<{
  readonly app: ReturnType<typeof createInkadeApp>;
  readonly close: () => void;
}> {
  const dir = mkdtempSync(join(tmpdir(), "inkade-idempotent-create-"));
  const app = createInkadeApp({ dbPath: join(dir, "db.sqlite"), dataDir: dir, localAutoAuth: true });
  await app.ready;
  return {
    app,
    close: () => {
      app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("POST /api/v1/documents declarative idempotency", () => {
  test("first create is 201, replay is 200 with the stored body, and a payload mismatch is 409", async () => {
    const server = await startServer();
    try {
      const pokes: string[] = [];
      server.app.sseHub.onPublish((evt) => {
        if (evt.type === "sync.poke") pokes.push((evt.payload as { reason: string }).reason);
      });
      const post = (body: unknown, key: string) =>
        server.app.app.request("http://localhost/api/v1/documents", {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": key },
          body: JSON.stringify(body),
        });
      const body = {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Idempotent Article",
        contentMarkdown: "# Idempotent Article\n\nbody",
      };

      const first = await post(body, "idem-contract-key-1");
      expect(first.status).toBe(201);
      const created = (await first.json()) as DocumentCreateBody;

      const replay = await post(body, "idem-contract-key-1");
      expect(replay.status).toBe(200);
      const replayed = (await replay.json()) as DocumentCreateBody;
      expect(replayed.document.id).toBe(created.document.id);
      expect(Object.keys(replayed).sort()).toEqual(["document"]);

      const conflicting = await post({ ...body, title: "Different Payload" }, "idem-contract-key-1");
      expect(conflicting.status).toBe(409);
      const conflictBody = (await conflicting.json()) as { error: { code: string } };
      expect(conflictBody.error.code).toBe("CONFLICT");

      const documents = await server.app.kernel.proseTree.listDocumentSummaries(
        DEFAULT_WORKSPACE_ID,
        { limit: null },
      );
      expect(documents.filter((doc) => doc.title === "Idempotent Article")).toHaveLength(1);
      // Exactly one REST poke: the replayed create wrote nothing, so it must not wake peers again.
      expect(pokes).toEqual(["rest_write"]);
      expect(server.app.sseHub.currentSeq).toBeGreaterThan(0);
    } finally {
      server.close();
    }
  });
});

describe("POST /api/v1/documents/:id/attest optimistic locking", () => {
  test("stale expectedVersion is rejected with 409 and the current version attests with 200", async () => {
    const server = await startServer();
    try {
      const created = await server.app.app.request("http://localhost/api/v1/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Guidance Target",
          contentMarkdown: "Prefer small, verifiable commits.",
        }),
      });
      expect(created.status).toBe(201);
      const { document } = (await created.json()) as DocumentCreateBody;

      const attest = (body: unknown) =>
        server.app.app.request(`http://localhost/api/v1/documents/${document.id}/attest`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      const stale = await attest({ expectedVersion: document.version + 1 });
      expect(stale.status).toBe(409);
      const staleBody = (await stale.json()) as {
        error: { code: string; details?: { expectedVersion?: number; actualVersion?: number } };
      };
      expect(staleBody.error.code).toBe("CONFLICT");
      expect(staleBody.error.details).toEqual({
        expectedVersion: document.version + 1,
        actualVersion: document.version,
      });

      // The rejected attempt must not have written an attestation or bumped the version.
      const unchanged = await server.app.app.request(
        `http://localhost/api/v1/documents/${document.id}`,
      );
      expect(unchanged.status).toBe(200);
      const unchangedDoc = (await unchanged.json()) as {
        document: { readonly version: number; readonly ownerAttestedAt?: string | null | undefined };
      };
      expect(unchangedDoc.document.version).toBe(document.version);
      expect(unchangedDoc.document.ownerAttestedAt ?? null).toBeNull();

      const matching = await attest({ expectedVersion: document.version });
      expect(matching.status).toBe(200);
      const matchingBody = (await matching.json()) as {
        document: { readonly version: number; readonly ownerAttestedAt: string | null };
      };
      expect(matchingBody.document.version).toBe(document.version + 1);
      expect(matchingBody.document.ownerAttestedAt).not.toBeNull();
    } finally {
      server.close();
    }
  });
});

/**
 * Regression: a multi-megabyte body must be parsed and yielded in the lock-free `prepare` phase.
 * When the parse ran inside `BEGIN IMMEDIATE`, a 2 MiB PATCH blocked the event loop long enough for
 * `/health` to time out (see `http-body-limit.test.ts`, which only covers `POST /documents`).
 */
describe("large document bodies parse outside the write lock", () => {
  const LARGE_BODY = "D".repeat(2 * 1024 * 1024);

  test("a 2 MiB PATCH commits and keeps /health responsive", async () => {
    const server = await startServer();
    try {
      const created = await server.app.app.request("http://localhost/api/v1/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Large Body Target",
          contentMarkdown: "small body",
        }),
      });
      expect(created.status).toBe(201);
      const { document } = (await created.json()) as DocumentCreateBody;

      const healthLatencies: number[] = [];
      let sampling = true;
      const sampler = (async () => {
        while (sampling) {
          const startedAt = performance.now();
          const response = await server.app.app.request("http://localhost/api/v1/health");
          expect(response.status).toBe(200);
          healthLatencies.push(performance.now() - startedAt);
          await Bun.sleep(5);
        }
      })();

      const patched = await server.app.app.request(
        `http://localhost/api/v1/documents/${document.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contentMarkdown: LARGE_BODY }),
        },
      );
      sampling = false;
      await sampler;

      expect(patched.status).toBe(200);
      const patchedBody = (await patched.json()) as {
        document: { readonly id: string; readonly contentMarkdown: string };
      };
      expect(patchedBody.document.id).toBe(document.id);
      expect(patchedBody.document.contentMarkdown).toHaveLength(LARGE_BODY.length);
      // The parse must yield to the event loop, so `/health` is served more than once meanwhile.
      expect(healthLatencies.length).toBeGreaterThan(1);
      expect(Math.max(...healthLatencies)).toBeLessThan(200);
    } finally {
      server.close();
    }
  });
});
