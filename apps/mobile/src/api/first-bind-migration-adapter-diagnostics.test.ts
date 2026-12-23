import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openFirstBindMigrationStore } from "../storage/first-bind-migration-store.ts";
import {
  buildMigrationBindingTuple,
  executeFirstBindMigrationAdapter,
} from "./first-bind-migration-adapter.ts";
import {
  openTempVaultFixture,
  patchStoredEntityData,
  resolveRequestUrl,
  SAMPLE_WHOAMI,
} from "./first-bind-migration-test-helpers.ts";

describe("first-bind-migration-adapter C2 diagnostics", () => {
  test("records explicit diagnostic when space guidanceDocId patch fails", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-c2-guidance-fail-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    try {
      await writer.upsertSpace({ id: "spc_g", slug: "space-g", name: "Space G" });
      await patchStoredEntityData(handle, "space", "spc_g", { guidanceDocId: "doc_g" });
      await writer.upsertDocument({
        id: "doc_g",
        spaceId: "spc_g",
        kind: "article",
        title: "Guide",
        contentMarkdown: "Body",
      });
      const fetchImpl: typeof globalThis.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(resolveRequestUrl(input));
          const method = init?.method ?? "GET";
          if (method === "GET" && url.pathname === "/api/v1/whoami") {
            return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/migration/target-preflight") {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  workspaceId: "ws_mig_target",
                  state: "truly_empty",
                  pristineSeedDocuments: [],
                  userDocumentCount: 0,
                  userTaskCount: 0,
                  userProjectCount: 0,
                }),
                { status: 200 },
              ),
            );
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces") {
            return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_rg" } }), { status: 201 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") {
            return Promise.resolve(new Response(JSON.stringify({ document: { id: "doc_rg" } }), { status: 201 }));
          }
          if (method === "PATCH" && url.pathname === "/api/v1/spaces/spc_rg") {
            return Promise.resolve(
              new Response(JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }), { status: 500 }),
            );
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
        { preconnect: () => undefined },
      );
      const migStore = await openFirstBindMigrationStore(vaultId, {
        executor: makeExecutor(migDb),
      });
      const bunTest = await import("bun:test");
      const spy = bunTest
        .spyOn(await import("../storage/first-bind-migration-store.ts"), "openFirstBindMigrationStore")
        .mockResolvedValueOnce(migStore);
      try {
        const res = await executeFirstBindMigrationAdapter("start", {
          runId: "run_c2_guidance_fail",
          baseUrl: "https://inkade.example.com",
          authHeaders: { Authorization: "Bearer tok_mig_1" },
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: vaultId,
          sourceHandle: handle,
          blobs,
          fetchImpl,
          backupStorage: {
            writeBackup: () => Promise.resolve(),
            readBackupSha256: () => Promise.resolve(null),
          },
          readKey,
          writeKey,
        });
        expect(res.phase).toBe("paused_retryable");
        expect(res.errorCode).toBe("SPACE_GUIDANCE_PATCH_FAILED");
        expect(res.errorMessage).toContain("guidanceDocId");
      } finally {
        spy.mockRestore();
      }
    } finally {
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
