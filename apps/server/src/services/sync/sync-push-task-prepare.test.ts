import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

const noopBlobReader: SyncBlobReader = {
  readAssembledUtf8: () => Promise.resolve(null),
  releaseAssembledBlob: () => Promise.resolve(true),
};

let seqCounter = 1;

function makeEnvelope(
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
  groupId?: string,
): SyncMutationEnvelope {
  const clientSeq = seqCounter++;
  return {
    mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
    clientId,
    clientSeq,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
    ...(groupId !== undefined ? { groupId } : {}),
  };
}

function makePushRequest(
  clientId: string,
  mutations: readonly SyncMutationEnvelope[],
): SyncPushRequest {
  return {
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    clientId,
    mutations,
  };
}

async function setupService() {
  const harness = await createTestApp({
    prefix: "inkade-sync-task-prepare-",
    inMemory: true,
  });
  const { kernel, services, sseHub } = harness.instance;
  const service = new SyncPushService({
    kernel,
    sseHub,
    documentService: services.document,
    outlineService: services.outline,
    blobReader: noopBlobReader,
  });
  return { harness, instance: harness.instance, service };
}

describe("Wave P1b task lock-free prepare & authorization guards", () => {
  test("atomic sync group creates a new space and a quick-syntax task inside it without INTERNAL_ERROR", async () => {
    const { instance, service } = await setupService();
    const owner = makeOwnerPrincipal();
    const spaceId = createClientDeterministicId(ID_PREFIXES.space);
    const taskId = createClientDeterministicId(ID_PREFIXES.task);

    const res = await service.push(
      owner,
      makePushRequest("cli_grp_space_task", [
        makeEnvelope(
          "cli_grp_space_task",
          "topo:spaces",
          {
            op: "object.upsert",
            entityType: "space",
            entityId: spaceId,
            payload: { name: "New Atomic Space", parentId: null },
          },
          "grp_new_space_task",
        ),
        makeEnvelope(
          "cli_grp_space_task",
          `tsk:${taskId}`,
          {
            op: "object.upsert",
            entityType: "task",
            entityId: taskId,
            payload: {
              spaceId,
              title: "Ship release #ok",
              tags: [],
              parseQuickSyntax: true,
            },
          },
          "grp_new_space_task",
        ),
      ]),
    );

    expect(res.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const saved = await instance.kernel.work.getTaskById(owner.workspaceId, taskId);
    expect(saved).not.toBeNull();
    expect(saved?.spaceId).toBe(spaceId);
    expect(saved?.title).toBe("Ship release");
    expect(saved?.tags).toContain("ok");
  });

  test("atomic sync group reopens and re-completes a completed recurring task without INTERNAL_ERROR", async () => {
    const { instance, service } = await setupService();
    const owner = makeOwnerPrincipal();
    const created = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Daily check-in",
      scheduledDate: "2026-06-10",
      recurrenceRule: "daily",
      recurrenceMode: "schedule",
    });
    const completed = await instance.services.task.completeTask(owner, created.id, true);
    expect(completed.completedAt).not.toBeNull();
    expect(completed.spawnedNextTaskId).not.toBeNull();

    const res = await service.push(
      owner,
      makePushRequest("cli_grp_reopen_complete", [
        makeEnvelope(
          "cli_grp_reopen_complete",
          `tsk:${created.id}`,
          {
            op: "object.patch",
            entityType: "task",
            entityId: created.id,
            patch: { completed: false },
          },
          "grp_reopen_complete",
        ),
        makeEnvelope(
          "cli_grp_reopen_complete",
          `tsk:${created.id}`,
          {
            op: "object.patch",
            entityType: "task",
            entityId: created.id,
            patch: { completed: true },
          },
          "grp_reopen_complete",
        ),
      ]),
    );

    expect(res.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const refreshed = await instance.kernel.work.getTaskById(owner.workspaceId, created.id);
    expect(refreshed?.completedAt).not.toBeNull();
    expect(refreshed?.spawnedNextTaskId).not.toBeNull();
  });

  test("REST task create accepts inline quick-syntax tag within tagAllowlist and rejects disallowed inline tag", async () => {
    const { instance } = await setupService();
    const owner = makeOwnerPrincipal();
    const createdToken = await instance.services.token.createToken(owner, {
      name: "tag-scoped-task-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        allowedEntityTypes: ["task"],
        tagAllowlist: ["ok"],
        denyHardDelete: true,
      },
    });

    const okRes = await instance.fetch(
      new Request("http://localhost/api/v1/tasks", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${createdToken.rawToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Ship tagged task #ok",
          tags: [],
          parseQuickSyntax: true,
        }),
      }),
    );
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as {
      readonly task: { readonly tags: readonly string[]; readonly title: string };
    };
    expect(okBody.task.title).toBe("Ship tagged task");
    expect(okBody.task.tags).toContain("ok");

    const deniedRes = await instance.fetch(
      new Request("http://localhost/api/v1/tasks", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${createdToken.rawToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Ship blocked task #bad",
          tags: [],
          parseQuickSyntax: true,
        }),
      }),
    );
    expect(deniedRes.status).toBe(404);
    const deniedBody = (await deniedRes.json()) as { readonly error?: { readonly code?: string } };
    expect(deniedBody.error?.code).toBe("NOT_FOUND");
  });

  test("REST task create rejects document-only and append tokens without lazy-loading schedule-runtime", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "inkade-no-sched-load-"));
    const stdoutPath = join(tempDir, "stdout.txt");
    const stderrPath = join(tempDir, "stderr.txt");
    const script = `
      import { DEFAULT_SPACE_IDS } from "@inkade/db";
      import { cleanupAllTestServers, createTestApp, makeOwnerPrincipal } from "./src/test/harness.ts";

      try {
        const { instance } = await createTestApp({ prefix: "inkade-sub-no-sched-", inMemory: true });
        const owner = makeOwnerPrincipal();
        const docOnly = await instance.services.token.createToken(owner, {
          name: "doc-only",
          scope: {
            permission: "write",
            spaceIds: [DEFAULT_SPACE_IDS.research],
            includeDescendants: true,
            allowedEntityTypes: ["document"],
            denyHardDelete: true,
          },
        });
        const appendOnly = await instance.services.token.createToken(owner, {
          name: "append-only",
          scope: {
            permission: "append",
            spaceIds: [DEFAULT_SPACE_IDS.research],
            includeDescendants: true,
            allowedEntityTypes: ["task"],
            denyHardDelete: true,
          },
        });
        const isChronoModule = (k: string) =>
          k.includes("schedule-runtime") || k.includes("chrono-node");
        const r1 = await instance.fetch(new Request("http://localhost/api/v1/tasks", {
          method: "POST",
          headers: { Authorization: "Bearer " + docOnly.rawToken, "Content-Type": "application/json" },
          body: JSON.stringify({ spaceId: DEFAULT_SPACE_IDS.research, title: "tomorrow #blocked", parseQuickSyntax: true }),
        }));
        const r2 = await instance.fetch(new Request("http://localhost/api/v1/tasks", {
          method: "POST",
          headers: { Authorization: "Bearer " + appendOnly.rawToken, "Content-Type": "application/json" },
          body: JSON.stringify({ spaceId: DEFAULT_SPACE_IDS.research, title: "tomorrow #blocked", parseQuickSyntax: true }),
        }));
        const loadedChrono = Object.keys(require.cache).filter(isChronoModule);
        const b1 = await r1.json();
        const b2 = await r2.json();
        console.log(JSON.stringify({ s1: r1.status, s2: r2.status, c1: b1?.error?.code, c2: b2?.error?.code, loadedChrono }));
      } finally {
        await cleanupAllTestServers();
      }
      process.exit(0);
    `;
    const serverDir = join(process.cwd().replace(/\/apps\/server$/, ""), "apps/server");
    const proc = Bun.spawn([process.execPath, "-e", script], {
      cwd: serverDir,
      stdout: Bun.file(stdoutPath),
      stderr: Bun.file(stderrPath),
    });
    const timer = setTimeout(() => {
      proc.kill();
    }, 20_000);
    try {
      const exitCode = await proc.exited;
      const stdout = await Bun.file(stdoutPath).text();
      const stderr = await Bun.file(stderrPath).text();
      expect(exitCode, stderr).toBe(0);
      const parsed = JSON.parse(stdout.trim()) as {
        readonly s1: number;
        readonly s2: number;
        readonly c1?: string;
        readonly c2?: string;
        readonly loadedChrono: readonly string[];
      };
      expect(parsed.s1).toBe(404);
      expect(parsed.s2).toBe(404);
      expect(parsed.c1).toBe("NOT_FOUND");
      expect(parsed.c2).toBe("NOT_FOUND");
      expect(parsed.loadedChrono).toEqual([]);
    } finally {
      clearTimeout(timer);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("non-wildcard descendant-scoped token creates child space and quick-syntax task atomically", async () => {
    const { instance, service } = await setupService();
    const owner = makeOwnerPrincipal();
    const principal = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedEntityTypes: ["space", "task"],
      denyHardDelete: true,
    });

    const childSpaceId = createClientDeterministicId(ID_PREFIXES.space);
    const taskId = createClientDeterministicId(ID_PREFIXES.task);

    const res = await service.push(
      principal,
      makePushRequest("cli_grp_child_space", [
        makeEnvelope(
          "cli_grp_child_space",
          "topo:spaces",
          {
            op: "object.upsert",
            entityType: "space",
            entityId: childSpaceId,
            payload: { name: "Research Child", parentId: DEFAULT_SPACE_IDS.research },
          },
          "grp_child_space_task",
        ),
        makeEnvelope(
          "cli_grp_child_space",
          `tsk:${taskId}`,
          {
            op: "object.upsert",
            entityType: "task",
            entityId: taskId,
            payload: {
              spaceId: childSpaceId,
              title: "Child task #nested",
              tags: [],
              parseQuickSyntax: true,
            },
          },
          "grp_child_space_task",
        ),
      ]),
    );

    expect(res.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const saved = await instance.kernel.work.getTaskById(owner.workspaceId, taskId);
    expect(saved?.spaceId).toBe(childSpaceId);
    expect(saved?.title).toBe("Child task");
    expect(saved?.tags).toContain("nested");
  });

  test("external_clip-only token completes an existing external_clip recurring task via sync without INTERNAL_ERROR", async () => {
    const { instance, service } = await setupService();
    const owner = makeOwnerPrincipal();
    const clipTask = await instance.kernel.withTx(() =>
      instance.kernel.work.createTask(
        owner.workspaceId,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Clipped recurring follow-up",
          scheduledDate: "2026-06-10",
          recurrenceRule: "daily",
          recurrenceMode: "schedule",
          parseQuickSyntax: false,
        },
        { trustTier: "external_clip" },
      ),
    );
    const principal = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedEntityTypes: ["task"],
      allowedTrustTiers: ["external_clip"],
      denyHardDelete: true,
    });

    const res = await service.push(
      principal,
      makePushRequest("cli_clip_complete", [
        makeEnvelope("cli_clip_complete", `tsk:${clipTask.id}`, {
          op: "object.patch",
          entityType: "task",
          entityId: clipTask.id,
          patch: { completed: true },
        }),
      ]),
    );

    expect(res.results.map((r) => r.status)).toEqual(["applied"]);
    const updated = await instance.kernel.work.getTaskById(owner.workspaceId, clipTask.id);
    expect(updated?.completedAt).not.toBeNull();
    expect(updated?.spawnedNextTaskId).not.toBeNull();
  });

  test("invalid quick-syntax schedule span rejects only that sync op without aborting siblings or leaking before auth", async () => {
    const { service } = await setupService();
    const owner = makeOwnerPrincipal();
    const badTaskId = createClientDeterministicId(ID_PREFIXES.task);
    const healthyDocId = createClientDeterministicId(ID_PREFIXES.document);

    const batchRes = await service.push(
      owner,
      makePushRequest("cli_bad_span_batch", [
        makeEnvelope("cli_bad_span_batch", `tsk:${badTaskId}`, {
          op: "object.upsert",
          entityType: "task",
          entityId: badTaskId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Ship 2026-12-30",
            scheduledEndDate: "2026-12-20",
            parseQuickSyntax: true,
          },
        }),
        makeEnvelope("cli_bad_span_batch", `doc:${healthyDocId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: healthyDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Healthy sibling",
            contentMarkdown: "Still committed",
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );

    expect(batchRes.results.map((r) => r.status)).toEqual(["rejected", "applied"]);
    expect(batchRes.results[0]?.errorCode).toBe("VALIDATION_ERROR");

    const restricted = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedEntityTypes: ["task"],
      denyHardDelete: true,
    });
    const forbiddenTaskId = createClientDeterministicId(ID_PREFIXES.task);
    const authOrderRes = await service.push(
      restricted,
      makePushRequest("cli_bad_span_auth", [
        makeEnvelope("cli_bad_span_auth", `tsk:${forbiddenTaskId}`, {
          op: "object.upsert",
          entityType: "task",
          entityId: forbiddenTaskId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            title: "Ship 2026-12-30",
            scheduledEndDate: "2026-12-20",
            parseQuickSyntax: true,
          },
        }),
      ]),
    );
    expect(authOrderRes.results[0]?.status).toBe("rejected");
    expect(authOrderRes.results[0]?.errorCode).toBe("NOT_FOUND");
  });
});
