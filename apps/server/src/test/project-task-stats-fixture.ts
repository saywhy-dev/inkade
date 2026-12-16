import {
  asProjectId,
  asWorkflowStateId,
  type ContentTrustTier,
  type ProjectId,
  type SpaceId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import type { TestAppHarness } from "./harness.ts";

const P1_11_TS = "2026-12-20T00:00:00.000Z";
const WS = DEFAULT_WORKSPACE_ID;
const OPEN_STATE = asWorkflowStateId("wfs_p1_11_open");
const DONE_STATE = asWorkflowStateId("wfs_p1_11_done");

export interface P1_11Fixture {
  readonly projectIds: ReadonlyMap<string, ProjectId>;
  readonly taskIdsByProject: ReadonlyMap<string, readonly string[]>;
}

function insertWorkflowStates(app: TestAppHarness): void {
  const sqlite = app.instance.sqlite;
  for (const [id, name, category, position] of [
    [OPEN_STATE, "P1-11 Open", "unstarted", 100],
    [DONE_STATE, "P1-11 Done", "completed", 101],
  ] as const) {
    sqlite.query(
      `INSERT INTO workflow_states (id, workspace_id, scope_type, scope_id, name, category, color, position, is_default, created_at, updated_at)
       VALUES (?, ?, 'workspace', NULL, ?, ?, 'slate', ?, 0, ?, ?)`,
    ).run(id, WS, name, category, position, P1_11_TS, P1_11_TS);
  }
}

async function createProject(
  app: TestAppHarness,
  suffix: string,
  spaceId: SpaceId,
): Promise<ProjectId> {
  const id = asProjectId(`prj_p1_11_${suffix}`);
  await app.instance.kernel.work.createProject(
    WS,
    {
      spaceId,
      slug: `p1-11-${suffix}`,
      keyPrefix: `P${suffix.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 6)}`,
      name: `P1-11 ${suffix}`,
      summary: "",
      color: "indigo",
      status: "in_progress",
      sortOrder: 0,
    },
    { id },
  );
  app.instance.sqlite.query(
    `INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at, deleted_at)
     VALUES (?, ?, ?, 'project', ?, 'visible', ?, NULL)`,
  ).run(`etg_${id}`, WS, spaceId, id, P1_11_TS);
  return id;
}

interface TaskSeed {
  readonly projectId: ProjectId;
  readonly count: number;
  readonly completed?: boolean;
  readonly tag?: string;
  readonly trustTier?: ContentTrustTier;
  readonly spaceId?: SpaceId;
  readonly idPrefix: string;
}

function seedTasks(app: TestAppHarness, seed: TaskSeed): string[] {
  const sqlite = app.instance.sqlite;
  const ids: string[] = [];
  const spaceId = seed.spaceId ?? DEFAULT_SPACE_IDS.research;
  const insert = sqlite.transaction((index: number) => {
    const id = `tsk_p1_11_${seed.idPrefix}_${String(index + 1).padStart(3, "0")}`;
    const title = `P1-11 ${seed.idPrefix} task ${index + 1}`;
    ids.push(id);
    sqlite.query(
      `INSERT INTO objects (id, type_id, workspace_id, space_id, title, trust_tier, visibility,
        data_json, version, sync_seq, created_at, updated_at)
       VALUES (?, 'task', ?, ?, ?, 'owner_authored', 'user', '{}', 1, 0, ?, ?)`,
    ).run(id, WS, spaceId, title, P1_11_TS, P1_11_TS);
    sqlite.query(
      `INSERT INTO tasks (id, workspace_id, space_id, project_id, order_key, title, status_id, trust_tier,
        completed_at, trashed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      id,
      WS,
      spaceId,
      seed.projectId,
      `a${seed.idPrefix}${String(index + 1).padStart(6, "0")}`,
      title,
      seed.completed ? DONE_STATE : OPEN_STATE,
      seed.trustTier ?? "owner_authored",
      seed.completed ? P1_11_TS : null,
      P1_11_TS,
      P1_11_TS,
    );
    if (seed.tag) {
      sqlite.query(
        `INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at, deleted_at)
         VALUES (?, ?, ?, 'task', ?, ?, ?, NULL)`,
      ).run(`etg_${id}`, WS, spaceId, id, seed.tag, P1_11_TS);
    }
  });
  for (let index = 0; index < seed.count; index += 1) insert(index);
  return ids;
}

/**
 * Seeds the P1-11 boundary matrix: 0/99/100/101/199/200/207 tasks across interleaved
 * projects, with the completed tasks of the 207 project deliberately on the last page.
 * The restricted principal sees only research + `visible` + owner-authored tasks:
 * n207 -> 7/7 and n200 -> 5/5.
 */
export async function seedP1_11Fixture(app: TestAppHarness): Promise<P1_11Fixture> {
  insertWorkflowStates(app);
  const projectIds = new Map<string, ProjectId>();
  const taskIdsByProject = new Map<string, readonly string[]>();

  for (const [suffix, total, completed] of [
    ["zero", 0, 0],
    ["n99", 99, 1],
    ["n100", 100, 2],
    ["n101", 101, 3],
    ["n199", 199, 4],
    ["n200", 200, 5],
    ["n207", 207, 7],
  ] as const) {
    const projectId = await createProject(app, suffix, DEFAULT_SPACE_IDS.research);
    projectIds.set(suffix, projectId);
    if (suffix === "n207") {
      const hidden = seedTasks(app, { projectId, count: 200, tag: "hidden", idPrefix: "n207_hidden" });
      const visibleDone = seedTasks(app, {
        projectId,
        count: 7,
        completed: true,
        tag: "visible",
        idPrefix: "n207_visible_done",
      });
      taskIdsByProject.set(suffix, [...hidden, ...visibleDone]);
    } else if (suffix === "n200") {
      const hidden = seedTasks(app, { projectId, count: 185, tag: "hidden", idPrefix: "n200_hidden" });
      const agent = seedTasks(app, {
        projectId,
        count: 10,
        tag: "visible",
        trustTier: "agent_authored",
        idPrefix: "n200_agent",
      });
      const visibleDone = seedTasks(app, {
        projectId,
        count: 5,
        completed: true,
        tag: "visible",
        idPrefix: "n200_visible_done",
      });
      taskIdsByProject.set(suffix, [...hidden, ...agent, ...visibleDone]);
    } else {
      const open = seedTasks(app, {
        projectId,
        count: total - completed,
        idPrefix: `${suffix}_open`,
      });
      const done = seedTasks(app, {
        projectId,
        count: completed,
        completed: true,
        idPrefix: `${suffix}_done`,
      });
      taskIdsByProject.set(suffix, [...open, ...done]);
    }
  }

  await createProject(app, "inbox", DEFAULT_SPACE_IDS.inbox);
  seedTasks(app, {
    projectId: asProjectId("prj_p1_11_inbox"),
    count: 5,
    tag: "visible",
    idPrefix: "inbox",
    spaceId: DEFAULT_SPACE_IDS.inbox,
  });

  return {
    projectIds,
    taskIdsByProject,
  };
}
