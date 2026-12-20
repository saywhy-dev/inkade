import { detectFatalLogcatEntries, hasNodeId } from "./mobile-android-adb.ts";
import {
  ensureConnectedToIsolatedServer,
  hasAnyId,
  logProgress,
  recordScenarioError,
  type ScenarioRunContext,
  type ScenarioRunOutput,
} from "./mobile-android-scenarios.ts";

interface ScenarioApiTaskPage {
  readonly tasks?: readonly { readonly id: string }[];
  readonly total?: number;
  readonly hasMore?: boolean;
  readonly nextCursor?: string | null;
}

async function postScenarioJson<T>(
  baseUrl: string,
  path: string,
  body: unknown,
): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`POST ${path} failed with HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

async function getScenarioJson<T>(
  baseUrl: string,
  path: string,
  token?: string,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { method: "GET", headers });
  if (!res.ok) {
    throw new Error(`GET ${path} failed with HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

async function seedMobileAndroid5Tasks(
  baseUrl: string,
  runId: string,
): Promise<{
  readonly allowedSpaceId: string;
  readonly allowedProjectId: string;
  readonly scopedToken: string;
  readonly expectedTaskIds: readonly string[];
}> {
  const suffix = runId.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 10) || "t20";
  const allowedSpace = await postScenarioJson<{ readonly space: { readonly id: string } }>(
    baseUrl,
    "/api/v1/spaces",
    { name: `Task20 Allowed ${suffix}`, slug: `t20-ok-${suffix}` },
  );
  const hiddenSpace = await postScenarioJson<{ readonly space: { readonly id: string } }>(
    baseUrl,
    "/api/v1/spaces",
    { name: `Task20 Hidden ${suffix}`, slug: `t20-no-${suffix}` },
  );
  const allowedProject = await postScenarioJson<{ readonly project: { readonly id: string } }>(
    baseUrl,
    "/api/v1/projects",
    { spaceId: allowedSpace.space.id, name: `Task20 Project ${suffix}`, keyPrefix: "T20" },
  );
  const expectedTaskIds: string[] = [];
  const BATCH_SIZE = 20;
  for (let start = 0; start < 300; start += BATCH_SIZE) {
    const end = Math.min(300, start + BATCH_SIZE);
    const created = await Promise.all(
      Array.from({ length: end - start }, (_, offset) => {
        const idx = start + offset;
        return postScenarioJson<{ readonly task: { readonly id: string } }>(
          baseUrl,
          "/api/v1/tasks",
          {
            spaceId: allowedSpace.space.id,
            projectId: allowedProject.project.id,
            title: `T20-Unsched-${String(idx + 1).padStart(3, "0")}`,
            scheduledDate: null,
            ...(idx < 40 ? { dueDate: "2026-12-30" } : {}),
          },
        );
      }),
    );
    expectedTaskIds.push(...created.map((item) => item.task.id));
  }
  await Promise.all(
    Array.from({ length: 15 }, (_, idx) =>
      postScenarioJson(baseUrl, "/api/v1/tasks", {
        spaceId: hiddenSpace.space.id,
        title: `T20-Hidden-${idx + 1}`,
        scheduledDate: null,
      }),
    ),
  );
  await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      postScenarioJson(baseUrl, "/api/v1/tasks", {
        spaceId: allowedSpace.space.id,
        projectId: allowedProject.project.id,
        title: `T20-Scheduled-${idx + 1}`,
        scheduledDate: "2026-12-22",
      }),
    ),
  );
  const tokenRes = await postScenarioJson<{ readonly rawToken?: string }>(
    baseUrl,
    "/api/v1/tokens",
    {
      name: `Task20 Scoped ${suffix}`,
      scope: { permission: "read", spaceIds: [allowedSpace.space.id] },
    },
  );
  if (!tokenRes.rawToken) {
    throw new Error("Scoped read token response did not include rawToken");
  }
  return {
    allowedSpaceId: allowedSpace.space.id,
    allowedProjectId: allowedProject.project.id,
    scopedToken: tokenRes.rawToken,
    expectedTaskIds,
  };
}

/**
 * Scenario `mobile-android-5` (#20, 6 required checks):
 * Seeds 300 authorized unscheduled tasks plus 15 unauthorized hidden-space tasks and 5 scheduled
 * tasks, verifies initial page load <= 200, badge displays exact authorized total 300, and the
 * unscheduled pane paginates through all 300 matching tasks with zero duplicates or fatals.
 */
export async function runMobileAndroid5Scenario(
  ctx: ScenarioRunContext,
): Promise<ScenarioRunOutput> {
  const { actions, server, artifactMatches, runId, stepTimeoutMs } = ctx;
  const errors: string[] = [];
  actions.clearLogcat();

  const checks: Record<string, boolean> = {
    artifactMatches,
    seeded300UnscheduledAuthorized: false,
    initialLoadBoundedTo200: false,
    badgeShowsAuthorizedTotal300: false,
    filterMatchesTotalAndPaginates: false,
    noFatals: false,
  };

  let control = artifactMatches;
  let badgeText: string | null = null;
  let serverCollectedCount = 0;
  try {
    logProgress("scenario5: seeding 300 authorized unscheduled tasks + controls");
    const seeded = await seedMobileAndroid5Tasks(server.baseUrl, runId);
    const countProbe = await getScenarioJson<ScenarioApiTaskPage>(
      server.baseUrl,
      "/api/v1/tasks?scheduledState=unscheduled&includeCompleted=false&limit=1",
      seeded.scopedToken,
    );
    checks.seeded300UnscheduledAuthorized =
      countProbe.total === 300 &&
      (countProbe.tasks?.length ?? 0) === 1 &&
      countProbe.hasMore === true;

    const page1 = await getScenarioJson<ScenarioApiTaskPage>(
      server.baseUrl,
      "/api/v1/tasks?scheduledState=unscheduled&includeCompleted=false&limit=200",
      seeded.scopedToken,
    );
    const page1Ids = (page1.tasks ?? []).map((task) => task.id);
    checks.initialLoadBoundedTo200 =
      page1.total === 300 &&
      page1Ids.length > 0 &&
      page1Ids.length <= 200 &&
      page1.hasMore === true &&
      typeof page1.nextCursor === "string" &&
      page1.nextCursor.length > 0;

    const collectedIds = new Set<string>(page1Ids);
    let cursor = page1.nextCursor ?? null;
    for (let pageIdx = 0; pageIdx < 4 && cursor; pageIdx += 1) {
      const next = await getScenarioJson<ScenarioApiTaskPage>(
        server.baseUrl,
        `/api/v1/tasks?scheduledState=unscheduled&includeCompleted=false&limit=200&cursor=${encodeURIComponent(cursor)}`,
        seeded.scopedToken,
      );
      for (const task of next.tasks ?? []) {
        collectedIds.add(task.id);
      }
      if (!next.hasMore) {
        cursor = null;
        break;
      }
      cursor = next.nextCursor ?? null;
    }
    serverCollectedCount = collectedIds.size;
    const serverSetMatches =
      collectedIds.size === 300 &&
      cursor === null &&
      seeded.expectedTaskIds.every((id) => collectedIds.has(id));

    const connected = await ensureConnectedToIsolatedServer(ctx);
    control = artifactMatches && connected;
    if (connected) {
      actions.openDeepLink(
        `inkade://tasks?projectId=${encodeURIComponent(seeded.allowedProjectId)}`,
      );
      const badgeNode = await actions.waitForNode(
        (n) =>
          hasNodeId(n, "tasks-mode-unscheduled") &&
          (n.text.includes("300") || n.contentDesc.includes("300")),
        { timeoutMs: stepTimeoutMs, label: "tasks-mode-unscheduled showing 300" },
      );
      badgeText = badgeNode ? (badgeNode.text || badgeNode.contentDesc) : null;
      checks.badgeShowsAuthorizedTotal300 =
        badgeNode !== null && !badgeText?.includes("315") && !badgeText?.includes("305");

      if (badgeNode) {
        actions.tapNode(badgeNode);
        const poolReady =
          (await actions.waitForNode((n) => hasNodeId(n, "agenda-unscheduled-pool"), {
            timeoutMs: stepTimeoutMs,
            label: "agenda-unscheduled-pool",
          })) !== null;
        const loadMoreBtn = poolReady
          ? await actions.waitForNode((n) => hasNodeId(n, "agenda-unscheduled-load-more"), {
              timeoutMs: stepTimeoutMs,
              label: "agenda-unscheduled-load-more",
            })
          : null;
        let allLoaded = false;
        if (loadMoreBtn) {
          actions.tapNode(loadMoreBtn);
          allLoaded = await actions.waitForCondition(() => {
            const nodes = actions.dumpUiNodes();
            return (
              hasAnyId(nodes, ["agenda-unscheduled-pool"]) &&
              !hasAnyId(nodes, ["agenda-unscheduled-load-more"])
            );
          }, stepTimeoutMs);
        }
        checks.filterMatchesTotalAndPaginates = serverSetMatches && poolReady && loadMoreBtn !== null && allLoaded;
      }
    }
  } catch (err) {
    recordScenarioError(errors, "mobile-android-5", err);
  }

  const fatals = detectFatalLogcatEntries(actions.readLogcat());
  checks.noFatals = fatals.length === 0;
  return {
    control,
    surface: "android-device",
    checks,
    details: { badgeText, serverCollectedCount, fatalCount: fatals.length, fatals: fatals.slice(0, 5), errors },
  };
}
