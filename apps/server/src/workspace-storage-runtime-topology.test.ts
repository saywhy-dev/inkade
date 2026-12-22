import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

const LARGE_BODY = "alpha beta gamma delta epsilon zeta eta theta ".repeat(2_500);
const NOW_ISO = "2999-01-01T00:00:00.000Z";

async function withTemporaryEnv(
  overrides: Readonly<Record<string, string | undefined>>,
  fn: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function seedRuntimeJobCounts(
  instance: Awaited<ReturnType<typeof startTestServer>>["instance"],
): Promise<void> {
  const { kernel } = instance;
  for (let index = 0; index < 3; index += 1) {
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: `Runtime Topology Doc ${index}`,
      contentMarkdown: `${LARGE_BODY}\n\nDOC_${index}`,
    });
  }
  const claimedFts = await kernel.searchRag.claimDuePendingIndexJobs({
    leaseOwner: "runtime-test-worker",
    nowIso: NOW_ISO,
    leaseUntilIso: "2999-01-01T00:01:00.000Z",
    limit: 1,
    maxAttempts: 1,
  });
  expect(claimedFts).toHaveLength(1);
  expect(
    await kernel.searchRag.failPendingIndexJobLease({
      entityKey: claimedFts[0]!.entityKey,
      targetVersion: claimedFts[0]!.targetVersion,
      leaseToken: claimedFts[0]!.leaseToken ?? "",
      nowIso: NOW_ISO,
      errorMessage: "runtime-topology-failure",
      nextRetryAt: NOW_ISO,
      maxAttempts: 1,
    }),
  ).toBe("failed");

  const enqueue = (id: string, priority: number, maxAttempts = 3) =>
    kernel.workerJobs.enqueueWorkerJob({
      id,
      workspaceId: DEFAULT_WORKSPACE_ID,
      jobType: "doc_summarize",
      dedupeKey: id,
      payloadJson: "{}",
      nowIso: NOW_ISO,
      priority,
      maxAttempts,
    });
  await enqueue("job_runtime_leased", 30);
  await enqueue("job_runtime_failed", 20, 1);
  await enqueue("job_runtime_pending_a", 0);
  await enqueue("job_runtime_pending_b", 0);

  const leased = await kernel.workerJobs.claimDueWorkerJobs({
    leaseOwner: "runtime-test-worker",
    nowIso: NOW_ISO,
    leaseUntilIso: "2999-01-01T00:01:00.000Z",
    limit: 1,
  });
  expect(leased.map((job) => job.id)).toEqual(["job_runtime_leased"]);
  const failing = await kernel.workerJobs.claimDueWorkerJobs({
    leaseOwner: "runtime-test-worker",
    nowIso: NOW_ISO,
    leaseUntilIso: "2999-01-01T00:01:00.000Z",
    limit: 1,
  });
  expect(failing.map((job) => job.id)).toEqual(["job_runtime_failed"]);
  expect(
    await kernel.workerJobs.failWorkerJobLease({
      jobId: failing[0]!.id,
      leaseToken: failing[0]!.leaseToken ?? "",
      nowIso: NOW_ISO,
      errorMessage: "runtime-topology-failure",
      nextRetryAt: NOW_ISO,
    }),
  ).toBe("failed");
}

afterEach(cleanupAllTestServers);

describe("GET /api/v1/workspace/storage-buckets runtimeTopology", () => {
  test("admin receives exact queue counts and a non-secret S3 bucket label; restricted tokens receive undefined", async () => {
    await withTemporaryEnv(
      {
        INKADE_BLOB_DRIVER: "s3",
        INKADE_BLOB_S3_ENDPOINT: "https://s3.internal.example.test",
        INKADE_BLOB_S3_BUCKET: "inkade-runtime-bucket",
        INKADE_BLOB_S3_ACCESS_KEY_ID: "AKIA_RUNTIME_TOPOLOGY_ACCESS",
        INKADE_BLOB_S3_SECRET_ACCESS_KEY: "runtime-topology-secret-key-value",
      },
      async () => {
        const { baseUrl, instance } = await startTestServer({
          prefix: "inkade-runtime-topology-",
          workerMode: "remote",
          workerSecret: "w".repeat(32),
        });
        await seedRuntimeJobCounts(instance);

        const adminSdk = createInkadeClient({ baseUrl });
        const buckets = await adminSdk.workspace.storageBuckets();
        expect(buckets.runtimeTopology).toEqual({
          blobDriver: "s3",
          blobBucket: "inkade-runtime-bucket",
          workerMode: "remote",
          pendingFtsJobs: 2,
          failedFtsJobs: 1,
          pendingWorkerJobs: 2,
          leasedWorkerJobs: 1,
          failedWorkerJobs: 1,
        });
        const serialized = JSON.stringify(buckets);
        expect(serialized).toContain("inkade-runtime-bucket");
        expect(serialized).not.toContain("s3.internal.example.test");
        expect(serialized).not.toContain("AKIA_RUNTIME_TOPOLOGY_ACCESS");
        expect(serialized).not.toContain("runtime-topology-secret-key-value");

        const { rawToken } = await adminSdk.tokens.create({
          name: "runtime-topology-scoped",
          scope: {
            permission: "read",
            spaceIds: [DEFAULT_SPACE_IDS.research],
            includeDescendants: true,
            denyHardDelete: true,
          },
        });
        const scopedSdk = createInkadeClient({ baseUrl, token: rawToken });
        const scopedBuckets = await scopedSdk.workspace.storageBuckets();
        expect(scopedBuckets.runtimeTopology).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(scopedBuckets, "runtimeTopology")).toBe(false);
      },
    );
  });

  test("default local/embedded runtime reports local driver and zero queue counts", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-runtime-topology-local-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const buckets = await adminSdk.workspace.storageBuckets();
    expect(buckets.runtimeTopology).toEqual({
      blobDriver: "local",
      workerMode: "embedded",
      pendingFtsJobs: 0,
      failedFtsJobs: 0,
      pendingWorkerJobs: 0,
      leasedWorkerJobs: 0,
      failedWorkerJobs: 0,
    });
  });
});
