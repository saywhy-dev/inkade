import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asUserId,
  createClientDeterministicId,
  ID_PREFIXES,
  LOCAL_SYNC_STORAGE_VERSION,
  PROTOCOL_VERSION_MISMATCH,
  resolveScopeForWorkspaceRole,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { createInkadeApp } from "../app.ts";
import type { Principal } from "../types.ts";

export const SERVER_SYNC_V3_1_PROBE_ID = "server-sync-v3-1" as const;

interface ProbeResult {
  readonly control: boolean;
  readonly checks: Readonly<Record<string, boolean>>;
}

interface ParsedErrorBody {
  readonly error?: {
    readonly code?: string;
    readonly details?: Record<string, unknown>;
  };
}

function makeOwner(): Principal {
  const userId = asUserId("usr_local_owner");
  return {
    kind: "user",
    userId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    scope: resolveScopeForWorkspaceRole("owner"),
    actorType: "human",
    actorId: userId,
  };
}

async function withIsolatedApp<T>(
  dir: string,
  run: (instance: ReturnType<typeof createInkadeApp>) => Promise<T>,
): Promise<T> {
  const dataDir = join(dir, `sync-protocol-priority-${randomUUID().slice(0, 8)}`);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"),
    dataDir,
    localAutoAuth: false,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  try {
    await instance.ready;
    return await run(instance);
  } finally {
    await instance.shutdown();
  }
}

async function postSync(
  instance: ReturnType<typeof createInkadeApp>,
  path: "/api/v1/sync/push" | "/api/v1/sync/pull" | "/api/v1/sync/checksums",
  body: unknown,
  token?: string,
): Promise<{ readonly status: number; readonly json: ParsedErrorBody & Record<string, unknown> }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const res = await instance.fetch(
    new Request(`http://inkade.test${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
  const json = (await res.json()) as ParsedErrorBody & Record<string, unknown>;
  return { status: res.status, json };
}

function hasExpectedMismatchDetails(
  details: Record<string, unknown> | undefined,
  expected: Readonly<Record<string, unknown>>,
): boolean {
  if (!details) return false;
  for (const [key, value] of Object.entries(expected)) {
    if (details[key] !== value) return false;
  }
  return true;
}

function rewriteLegacyProtocolBody(path: string, rawBody: string): string {
  const parsed: unknown = JSON.parse(rawBody);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return rawBody;
  }
  const record = parsed as Record<string, unknown>;
  if (path.endsWith("/api/v1/sync/push") || path.endsWith("/api/v1/sync/checksums")) {
    return JSON.stringify({ ...record, protocolVersion: SYNC_WIRE_PROTOCOL_VERSION - 1 });
  }
  if (path.endsWith("/api/v1/sync/pull")) {
    return JSON.stringify({
      ...record,
      minProtocolVersion: 1,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION - 1,
    });
  }
  return rawBody;
}

async function verifyClientD5Path(
  instance: ReturnType<typeof createInkadeApp>,
  token: string,
  targetPath: "/api/v1/sync/push" | "/api/v1/sync/pull" | "/api/v1/sync/checksums",
): Promise<boolean> {
  const ns = `probe_d5_${targetPath.split("/").pop() ?? "sync"}_${randomUUID().slice(0, 6)}`;
  const replica = new MemoryReplicaStore(ns);
  const outbox = new MemoryOutboxStore(ns);
  let targetCalls = 0;
  let selfHealCalls = 0;
  let interceptEnabled = false;
  const origSelfHeal = replica.selfHealReset.bind(replica);
  replica.selfHealReset = () => {
    selfHealCalls += 1;
    return origSelfHeal();
  };

  const client = createInkadeClient({
    baseUrl: "http://inkade.test",
    token,
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (interceptEnabled && url.pathname === targetPath) {
        targetCalls += 1;
        const bodyText = await req.text();
        return instance.fetch(
          new Request(req.url, {
            method: req.method,
            headers: req.headers,
            body: rewriteLegacyProtocolBody(url.pathname, bodyText),
          }),
        );
      }
      return instance.fetch(req);
    },
  });

  // Pull a real baseline epoch/seq so pull & checksums paths begin in steady ready state.
  const baselinePull = await client.sync.pull({ clientId: `cli_seed_${ns}` });
  interceptEnabled = true;
  await replica.putMeta({
    key: "primary",
    syncEpoch: baselinePull.syncEpoch,
    lastSeq: baselinePull.serverCurrentSeq,
    scopeHash: baselinePull.scopeHash,
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: baselinePull.serverCurrentSeq,
    bootstrapCursor: null,
    lastChecksumAt: targetPath === "/api/v1/sync/checksums" ? null : Date.now(),
    lastPullAt: Date.now(),
    lastPushAt: Date.now(),
    serverInstanceId: baselinePull.serverInstanceId,
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: baselinePull.workspaceSchemaVersion,
  });

  const taskId = createClientDeterministicId(ID_PREFIXES.task);
  if (targetPath === "/api/v1/sync/push") {
    await outbox.enqueue({
      mutationId: `mut_d5_${randomUUID().slice(0, 8)}`,
      clientId: `cli_${ns}`,
      clientSeq: 1,
      partitionKey: `task:${taskId}`,
      groupId: null,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: taskId,
        payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Must remain pending" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
  }

  const engine = new SyncEngine({
    namespace: ns,
    clientId: `cli_${ns}`,
    replicaStore: replica,
    outboxStore: outbox,
    transport: createSdkSyncTransport(client),
    initialOnline: true,
    fallbackPullIntervalMs: 0,
    checksumCooldownMs: 0,
    requestTimeoutMs: 5_000,
  });
  await engine.start();
  try {
    await engine.syncNow();
    const state = engine.getState();
    const mutations = await outbox.listMutations();
    const deadLetters = await outbox.listDeadLetters();
    const pendingIntact =
      targetPath !== "/api/v1/sync/push" ||
      (mutations.length === 1 &&
        mutations[0]?.status === "pending" &&
        mutations[0]?.retryCount === 0);

    // Subsequent syncNow must fail closed without issuing another wire request.
    let secondCallBlocked = false;
    try {
      await engine.syncNow();
    } catch {
      secondCallBlocked = true;
    }

    return (
      targetCalls === 1 &&
      selfHealCalls === 0 &&
      state.protocolMismatchBlocked === true &&
      state.blockedReason === "protocol_version_mismatch" &&
      state.deadLetterCount === 0 &&
      deadLetters.length === 0 &&
      pendingIntact &&
      secondCallBlocked
    );
  } finally {
    await engine.stop();
  }
}

type SyncProbeApp = ReturnType<typeof createInkadeApp>;

async function verifySyncPositiveControl(instance: SyncProbeApp, rawToken: string): Promise<boolean> {
  const ctrlTaskId = createClientDeterministicId(ID_PREFIXES.task);
  const ctrlPush = await postSync(
    instance,
    "/api/v1/sync/push",
    {
      clientId: "cli_ctrl_v3",
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_ctrl_v3",
          clientId: "cli_ctrl_v3",
          clientSeq: 1,
          partitionKey: `task:${ctrlTaskId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "task",
            entityId: ctrlTaskId,
            payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Control Task" },
          },
        },
      ],
    },
    rawToken,
  );
  const ctrlPull = await postSync(
    instance,
    "/api/v1/sync/pull",
    {
      clientId: "cli_ctrl_v3",
      minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    },
    rawToken,
  );
  const ctrlChecksums = await postSync(
    instance,
    "/api/v1/sync/checksums",
    {
      clientId: "cli_ctrl_v3",
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      clientSyncSeq: typeof ctrlPull.json.serverCurrentSeq === "number" ? ctrlPull.json.serverCurrentSeq : 0,
      syncEpoch: typeof ctrlPull.json.syncEpoch === "string" ? ctrlPull.json.syncEpoch : "",
    },
    rawToken,
  );
  return ctrlPush.status === 200 && ctrlPull.status === 200 && ctrlChecksums.status === 200;
}

async function checkUnauthenticatedRejectedFirst(
  instance: SyncProbeApp,
  legacyVersion: number,
): Promise<boolean> {
  const unauthPush = await postSync(instance, "/api/v1/sync/push", {
    protocolVersion: legacyVersion,
    mutations: [{ kind: "legacy" }],
  });
  const unauthPull = await postSync(instance, "/api/v1/sync/pull", {
    minProtocolVersion: 1,
    maxProtocolVersion: legacyVersion,
    mode: "legacy_full",
  });
  const unauthChecksums = await postSync(instance, "/api/v1/sync/checksums", {
    protocolVersion: legacyVersion,
    entityTypes: ["legacy_foo"],
  });
  return (
    unauthPush.status === 401 &&
    unauthPull.status === 401 &&
    unauthChecksums.status === 401 &&
    unauthPush.json.error?.code !== PROTOCOL_VERSION_MISMATCH &&
    unauthPull.json.error?.code !== PROTOCOL_VERSION_MISMATCH &&
    unauthChecksums.json.error?.code !== PROTOCOL_VERSION_MISMATCH
  );
}

async function checkPushOldEnvelopeMismatchFirst(
  instance: SyncProbeApp,
  rawToken: string,
  legacyVersion: number,
  futureVersion: number,
): Promise<boolean> {
  const supportedDetails = {
    supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
  };
  const pushV2 = await postSync(
    instance,
    "/api/v1/sync/push",
    { clientId: "c1", protocolVersion: legacyVersion, mutations: [{ kind: "legacy.doc.update" }] },
    rawToken,
  );
  const pushV1 = await postSync(instance, "/api/v1/sync/push", { protocolVersion: 1, ops: [] }, rawToken);
  const pushV4 = await postSync(
    instance,
    "/api/v1/sync/push",
    { clientId: "c1", protocolVersion: futureVersion, mutations: [{ kind: "future.op" }] },
    rawToken,
  );
  return (
    pushV2.status === 400 &&
    pushV2.json.error?.code === PROTOCOL_VERSION_MISMATCH &&
    hasExpectedMismatchDetails(pushV2.json.error?.details, { protocolVersion: legacyVersion, ...supportedDetails }) &&
    pushV1.status === 400 &&
    pushV1.json.error?.code === PROTOCOL_VERSION_MISMATCH &&
    hasExpectedMismatchDetails(pushV1.json.error?.details, { protocolVersion: 1, ...supportedDetails }) &&
    pushV4.status === 400 &&
    pushV4.json.error?.code === PROTOCOL_VERSION_MISMATCH &&
    hasExpectedMismatchDetails(pushV4.json.error?.details, { protocolVersion: futureVersion, ...supportedDetails })
  );
}

async function checkPushValidVersionBadOp(instance: SyncProbeApp, rawToken: string): Promise<boolean> {
  const badMutation = {
    mutationId: "mut_bad",
    clientId: "c1",
    clientSeq: 1,
    partitionKey: `doc:${createClientDeterministicId(ID_PREFIXES.document)}`,
    createdAt: new Date().toISOString(),
    op: { op: "legacy.unknown" },
  };
  const pushBadOpV3 = await postSync(
    instance,
    "/api/v1/sync/push",
    { clientId: "c1", protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations: [badMutation] },
    rawToken,
  );
  const pushBadOpDefault = await postSync(
    instance,
    "/api/v1/sync/push",
    { clientId: "c1", mutations: [badMutation] },
    rawToken,
  );
  const pushZero = await postSync(
    instance,
    "/api/v1/sync/push",
    { clientId: "c1", protocolVersion: 0, mutations: [] },
    rawToken,
  );
  return (
    pushBadOpV3.status === 400 &&
    pushBadOpV3.json.error?.code === "VALIDATION_ERROR" &&
    pushBadOpDefault.status === 400 &&
    pushBadOpDefault.json.error?.code === "VALIDATION_ERROR" &&
    pushZero.status === 400 &&
    pushZero.json.error?.code === "VALIDATION_ERROR"
  );
}

async function checkPullOldRangeMismatchFirst(
  instance: SyncProbeApp,
  rawToken: string,
  legacyVersion: number,
  futureVersion: number,
): Promise<boolean> {
  const supportedDetails = {
    supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
  };
  const pullOldRange = await postSync(
    instance,
    "/api/v1/sync/pull",
    { clientId: "c1", minProtocolVersion: 1, maxProtocolVersion: legacyVersion, mode: "legacy_full" },
    rawToken,
  );
  const pullMaxOnly = await postSync(instance, "/api/v1/sync/pull", { maxProtocolVersion: legacyVersion }, rawToken);
  const pullMinOnly = await postSync(instance, "/api/v1/sync/pull", { minProtocolVersion: futureVersion }, rawToken);
  const pullBadMode = await postSync(
    instance,
    "/api/v1/sync/pull",
    {
      clientId: "c1",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "legacy_full",
    },
    rawToken,
  );
  const pullInverted = await postSync(
    instance,
    "/api/v1/sync/pull",
    { clientId: "c1", minProtocolVersion: futureVersion, maxProtocolVersion: legacyVersion },
    rawToken,
  );
  return (
    pullOldRange.status === 400 &&
    pullOldRange.json.error?.code === PROTOCOL_VERSION_MISMATCH &&
    hasExpectedMismatchDetails(pullOldRange.json.error?.details, {
      minProtocolVersion: 1,
      maxProtocolVersion: legacyVersion,
      ...supportedDetails,
    }) &&
    pullMaxOnly.status === 400 &&
    pullMaxOnly.json.error?.code === PROTOCOL_VERSION_MISMATCH &&
    hasExpectedMismatchDetails(pullMaxOnly.json.error?.details, {
      maxProtocolVersion: legacyVersion,
      ...supportedDetails,
    }) &&
    pullMinOnly.status === 400 &&
    pullMinOnly.json.error?.code === PROTOCOL_VERSION_MISMATCH &&
    hasExpectedMismatchDetails(pullMinOnly.json.error?.details, {
      minProtocolVersion: futureVersion,
      ...supportedDetails,
    }) &&
    pullBadMode.status === 400 &&
    pullBadMode.json.error?.code === "VALIDATION_ERROR" &&
    pullInverted.status === 400 &&
    pullInverted.json.error?.code === "VALIDATION_ERROR"
  );
}

async function checkChecksumsOldVersionMismatchFirst(
  instance: SyncProbeApp,
  rawToken: string,
  legacyVersion: number,
): Promise<boolean> {
  const chkOld = await postSync(
    instance,
    "/api/v1/sync/checksums",
    { clientId: "c1", protocolVersion: legacyVersion, entityTypes: ["legacy_foo"] },
    rawToken,
  );
  const chkBadTypeV3 = await postSync(
    instance,
    "/api/v1/sync/checksums",
    {
      clientId: "c1",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      clientSyncSeq: 0,
      syncEpoch: "ep_1",
      entityTypes: ["legacy_foo"],
    },
    rawToken,
  );
  const chkBadTypeDefault = await postSync(
    instance,
    "/api/v1/sync/checksums",
    { clientId: "c1", clientSyncSeq: 0, syncEpoch: "ep_1", entityTypes: ["legacy_foo"] },
    rawToken,
  );
  const chkZero = await postSync(
    instance,
    "/api/v1/sync/checksums",
    { clientId: "c1", protocolVersion: 0, clientSyncSeq: 0, syncEpoch: "ep_1" },
    rawToken,
  );
  return (
    chkOld.status === 400 &&
    chkOld.json.error?.code === PROTOCOL_VERSION_MISMATCH &&
    hasExpectedMismatchDetails(chkOld.json.error?.details, {
      protocolVersion: legacyVersion,
      supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    }) &&
    chkBadTypeV3.status === 400 &&
    chkBadTypeV3.json.error?.code === "VALIDATION_ERROR" &&
    chkBadTypeDefault.status === 400 &&
    chkBadTypeDefault.json.error?.code === "VALIDATION_ERROR" &&
    chkZero.status === 400 &&
    chkZero.json.error?.code === "VALIDATION_ERROR"
  );
}

export async function verifySyncProtocolPriority(dir: string): Promise<{
  readonly serverSyncV31: ProbeResult;
  readonly protocolErrorProjectionR8: ProbeResult;
}> {
  return withIsolatedApp(dir, async (instance) => {
    const owner = makeOwner();
    const token = await instance.services.token.createToken(owner, {
      name: "sync-protocol-priority-probe",
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const rawToken = token.rawToken;
    if (!rawToken) {
      throw new Error("Missing token for sync protocol priority probe");
    }

    if (!(await verifySyncPositiveControl(instance, rawToken))) {
      return {
        serverSyncV31: { control: false, checks: {} },
        protocolErrorProjectionR8: { control: false, checks: {} },
      };
    }

    const legacyVersion = SYNC_WIRE_PROTOCOL_VERSION - 1;
    const futureVersion = SYNC_WIRE_PROTOCOL_VERSION + 1;
    const unauthenticatedRejectedBeforeProtocolCheck = await checkUnauthenticatedRejectedFirst(
      instance,
      legacyVersion,
    );
    const pushOldEnvelopeAndLegacyOpMismatchFirst = await checkPushOldEnvelopeMismatchFirst(
      instance,
      rawToken,
      legacyVersion,
      futureVersion,
    );
    const pushValidVersionBadOpValidationError = await checkPushValidVersionBadOp(instance, rawToken);
    const pullOldRangeAndLegacyBodyMismatchFirst = await checkPullOldRangeMismatchFirst(
      instance,
      rawToken,
      legacyVersion,
      futureVersion,
    );
    const checksumsOldVersionMismatchFirst = await checkChecksumsOldVersionMismatchFirst(
      instance,
      rawToken,
      legacyVersion,
    );

    // 6. clientD5BlocksWithoutDeadLetter (push + pull + checksums against real server HTTP 400)
    const d5Push = await verifyClientD5Path(instance, rawToken, "/api/v1/sync/push");
    const d5Pull = await verifyClientD5Path(instance, rawToken, "/api/v1/sync/pull");
    const d5Checksums = await verifyClientD5Path(instance, rawToken, "/api/v1/sync/checksums");
    const clientD5BlocksWithoutDeadLetter = d5Push && d5Pull && d5Checksums;

    return {
      serverSyncV31: {
        control: true,
        checks: {
          unauthenticatedRejectedBeforeProtocolCheck,
          pushOldEnvelopeAndLegacyOpMismatchFirst,
          pushValidVersionBadOpValidationError,
          pullOldRangeAndLegacyBodyMismatchFirst,
          checksumsOldVersionMismatchFirst,
          clientD5BlocksWithoutDeadLetter,
        },
      },
      protocolErrorProjectionR8: {
        control: true,
        checks: {
          pushProtocolMismatchProjected: pushOldEnvelopeAndLegacyOpMismatchFirst,
          pullProtocolMismatchProjected: pullOldRangeAndLegacyBodyMismatchFirst,
          checksumsProtocolMismatchProjected: checksumsOldVersionMismatchFirst,
          clientD5NoDeadLetter: clientD5BlocksWithoutDeadLetter,
        },
      },
    };
  });
}

if (import.meta.main) {
  const timer = setTimeout(() => process.exit(124), 60_000);
  const dir = mkdtempSync(join(tmpdir(), "inkade-sync-proto-probe-"));
  let exitCode = 0;
  try {
    const out = await verifySyncProtocolPriority(dir);
    console.log(JSON.stringify(out, null, 2));
    const allChecks = [
      out.serverSyncV31.control,
      ...Object.values(out.serverSyncV31.checks),
      out.protocolErrorProjectionR8.control,
      ...Object.values(out.protocolErrorProjectionR8.checks),
    ];
    if (!allChecks.every(Boolean)) {
      exitCode = 1;
    }
  } catch (err) {
    exitCode = 1;
    console.error("Sync protocol priority probe failed:", err);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearTimeout(timer);
    process.exit(exitCode);
  }
}
