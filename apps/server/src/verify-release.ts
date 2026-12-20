import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp } from "./app.ts";
import { verifyAttachment } from "./release-probes/attachments.ts";
import { verifyBackupImport } from "./release-probes/backup-import.ts";
import { SERVER_MCP_CLI_4_PROBE_ID, verifyCliHookTimeoutAndTransport } from "./release-probes/cli-hook-timeout.ts";
import { verifyContentLimit } from "./release-probes/content-limit.ts";
import { verifyErrorProjection } from "./release-probes/error-projection.ts";
import { observe } from "./release-probes/helpers.ts";
import { verifyInputBoundary } from "./release-probes/input-boundary.ts";
import { verifyLargeDocWrite13 } from "./release-probes/large-doc-write.ts";
import { verifyOutlineLiveness } from "./release-probes/outline-liveness.ts";
import { verifyProjectionParityR3 } from "./release-probes/projection-parity.ts";
import { verifyQueryContract } from "./release-probes/query-contract.ts";
import { verifySearchPaginationB7a } from "./release-probes/search-pagination.ts";
import { verifyFtsAndOutlineParityR7, verifySearchFreeze16 } from "./release-probes/search-fts.ts";
import { verifyDocOverwrite, verifyTrashLifecycleR4 } from "./release-probes/session-trash.ts";
import { SERVER_MCP_CLI_1_PROBE_ID, verifySlugRetry } from "./release-probes/slug-retry.ts";
import { verifyStaging, verifyStagingLifecycle } from "./release-probes/staging.ts";
import { SERVER_SYNC_V3_1_PROBE_ID, verifySyncProtocolPriority } from "./release-probes/sync-protocol-priority.ts";
import { verifyTrash } from "./release-probes/trash.ts";
import { verifyRecoveryR1, verifyWorkPlanning120 } from "./release-probes/work-planning-recovery.ts";
import { verifyWriteLimits } from "./release-probes/write-limits.ts";

async function run(dir: string) {
  // A caller-supplied directory must never reopen an existing database or staging area.
  const dataDir = join(dir, "isolated-app");
  mkdirSync(dataDir, { recursive: false, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"), dataDir, localAutoAuth: true,
    seedMode: "structure_only", authSecret: randomUUID(), basePath: "",
  });
  try {
    await instance.ready;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, http) => instance.fetch(req, http) });
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const owner = createInkadeClient({ baseUrl });
      const b1Projection = await verifyErrorProjection(dir).catch(() => ({
        serverMcpCli3: { control: false, checks: {} },
        r8: { control: false, checks: {} },
      }));
      const b2Sync = await verifySyncProtocolPriority(dir).catch(() => ({
        serverSyncV31: { control: false, checks: {} },
        protocolErrorProjectionR8: { control: false, checks: {} },
      }));
      const b2Input = await verifyInputBoundary(dir).catch(() => ({
        control: false,
        checks: {},
      }));
      const b4Slug = await verifySlugRetry(dir).catch(() => ({
        serverMcpCli1: { control: false, checks: {} },
        tagAndSlugCollisionR8: { control: false, checks: {} },
      }));
      const b5Query = await verifyQueryContract(dir).catch(() => ({
        control: false,
        checks: {},
      }));
      const b6Transport = await verifyCliHookTimeoutAndTransport().catch(() => ({
        serverMcpCli4: { control: false, checks: {} },
        r10Transport: { control: false, checks: {} },
      }));
      const b7Pagination = await verifySearchPaginationB7a(dir).catch(() => ({
        control: false,
        checks: {
          restSearch12By5AndCursorGuards: false,
          mcpSearchKeywordEnvelopeAndGuards: false,
          sdkSearchEnvelopePreserved: false,
          docsRegularAndTrashKeysetAndGuards: false,
          legacyOffsetRemoved: false,
          queryEntities5Types100DeepPages10Of10: false,
          summariesOmitFullBodyAndBoundedOutline: false,
          tasksScheduledStateAuthorizedTotal300: false,
        },
      }));
      const syncAndInputErrorProjectionR8 =
        b2Sync.protocolErrorProjectionR8.control &&
        Object.values(b2Sync.protocolErrorProjectionR8.checks).length > 0 &&
        Object.values(b2Sync.protocolErrorProjectionR8.checks).every(Boolean) &&
        b2Input.control &&
        Object.values(b2Input.checks).length > 0 &&
        Object.values(b2Input.checks).every(Boolean);
      const tagAndSlugCollisionR8 =
        b4Slug.tagAndSlugCollisionR8.control &&
        Object.values(b4Slug.tagAndSlugCollisionR8.checks).length > 0 &&
        Object.values(b4Slug.tagAndSlugCollisionR8.checks).every(Boolean);
      const queryContractR8 =
        b5Query.control &&
        Object.values(b5Query.checks).length > 0 &&
        Object.values(b5Query.checks).every(Boolean);
      const results = {
        "server-api-scope-1": await observe(() => verifyBackupImport(dir)),
        [SERVER_SYNC_V3_1_PROBE_ID]: await observe(() => Promise.resolve(b2Sync.serverSyncV31)),
        "server-sync-v3-2": await observe(() => verifyContentLimit(owner)),
        "server-sync-v3-3": await observe(() => verifyStaging(owner, baseUrl)),
        "server-sync-v3-4": await observe(() => verifyLargeDocWrite13(dir)),
        R5: await observe(() => verifyStagingLifecycle(owner, baseUrl, instance.services.syncBlobStore, dir)),
        R2: await observe(() => verifyOutlineLiveness(owner)),
        R3: await observe(() => verifyProjectionParityR3(owner, dir)),
        "web-capture-docs-1": await observe(() => verifyTrash(owner)),
        "web-capture-docs-2": await observe(() => verifyDocOverwrite(owner)),
        "server-api-scope-3": await observe(() => verifyAttachment(owner, baseUrl)),
        R6: await observe(() => verifyWriteLimits(owner, baseUrl)),
        R4: await observe(() =>
          verifyTrashLifecycleR4({
            owner,
            baseUrl,
            kernel: instance.kernel,
            services: instance.services,
            dataDir,
          }),
        ),
        "server-api-scope-5": await observe(() => verifySearchFreeze16(dir)),
        R7: await observe(() => verifyFtsAndOutlineParityR7(instance, owner)),
        "web-work-planning-1": await observe(() => verifyWorkPlanning120(owner)),
        R1: await observe(() => verifyRecoveryR1(owner)),
        [SERVER_MCP_CLI_1_PROBE_ID]: await observe(() => Promise.resolve(b4Slug.serverMcpCli1)),
        "server-api-scope-2": await observe(() =>
          Promise.resolve({
            control: b7Pagination.control,
            checks: {
              restSearch12By5AndCursorGuards: b7Pagination.checks.restSearch12By5AndCursorGuards,
            },
          }),
        ),
        "server-mcp-cli-2": await observe(() =>
          Promise.resolve({
            control: b7Pagination.control,
            checks: {
              mcpSearchKeywordEnvelopeAndGuards: b7Pagination.checks.mcpSearchKeywordEnvelopeAndGuards,
              sdkSearchEnvelopePreserved: b7Pagination.checks.sdkSearchEnvelopePreserved,
            },
          }),
        ),
        "server-api-scope-4": await observe(() =>
          Promise.resolve({
            control: b7Pagination.control,
            checks: {
              docsRegularAndTrashKeysetAndGuards: b7Pagination.checks.docsRegularAndTrashKeysetAndGuards,
              legacyOffsetRemoved: b7Pagination.checks.legacyOffsetRemoved,
            },
          }),
        ),
        "server-mcp-cli-3": await observe(() => Promise.resolve(b1Projection.serverMcpCli3)),
        [SERVER_MCP_CLI_4_PROBE_ID]: await observe(() => Promise.resolve(b6Transport.serverMcpCli4)),
        R9: await observe(() =>
          Promise.resolve({
            control: b7Pagination.control,
            checks: {
              queryEntities5Types100DeepPages10Of10:
                b7Pagination.checks.queryEntities5Types100DeepPages10Of10,
              summariesOmitFullBodyAndBoundedOutline:
                b7Pagination.checks.summariesOmitFullBodyAndBoundedOutline,
              tasksScheduledStateAuthorizedTotal300:
                b7Pagination.checks.tasksScheduledStateAuthorizedTotal300,
            },
          }),
        ),
        R8: await observe(() =>
          Promise.resolve({
            control:
              b1Projection.r8.control &&
              b2Sync.protocolErrorProjectionR8.control &&
              b2Input.control &&
              b4Slug.tagAndSlugCollisionR8.control &&
              b5Query.control,
            checks: {
              ...b1Projection.r8.checks,
              syncAndInputErrorProjectionR8,
              tagAndSlugCollisionR8,
              queryContractR8,
            },
          }),
        ),
        R10: await observe(() => Promise.resolve(b6Transport.r10Transport)),
      };
      writeFileSync(join(dir, "observations.json"), JSON.stringify(results), { flag: "wx" });
    } finally {
      await server.stop(true);
    }
  } finally {
    await instance.shutdown();
  }
}

if (import.meta.main) {
  const timer = setTimeout(() => process.exit(124), 150_000);
  let code = 0;
  try {
    const dir = process.argv[2];
    if (!dir) throw new Error("Use bun run release:gate to allocate isolated storage");
    await run(dir);
  } catch (error) {
    code = 2;
    console.error("Release probe setup failed:", error instanceof Error ? error.name : "unknown");
  } finally {
    clearTimeout(timer);
    process.exit(code);
  }
}
