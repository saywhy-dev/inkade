import { describe, expect, it } from "bun:test";
import {
  asWorkflowStateId,
  asWorkspaceId,
  type WorkflowStateCategory,
  type WorkflowStateRecord,
} from "@inkade/core";
import { MemoryReplicaStore } from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { buildReplicaEntityRecord } from "../replica/replica-readers.ts";
import {
  hasReplicaEntityAdvanced,
  resolveTaskStatusIdForCategory,
} from "./sync-hook-helpers.ts";

function makeState(
  id: string,
  category: WorkflowStateCategory,
  isDefault = false,
): WorkflowStateRecord {
  return {
    id: asWorkflowStateId(id),
    workspaceId: asWorkspaceId("ws_1"),
    scopeType: "workspace",
    scopeId: null,
    name: id,
    category,
    color: "slate",
    position: 0,
    isDefault,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

async function makeReplicaStore(states: readonly WorkflowStateRecord[]): Promise<MemoryReplicaStore> {
  const store = new MemoryReplicaStore("ns-test");
  await store.applyEntriesMonotonic(
    states.map((state) =>
      buildReplicaEntityRecord("workflow_state", state.id, state, {
        version: 1,
        updatedAt: state.updatedAt,
      }),
    ),
  );
  return store;
}

describe("resolveTaskStatusIdForCategory", () => {
  it("prefers the requested open category over a completed state stored first", async () => {
    const store = await makeReplicaStore([
      makeState("wst_done", "completed"),
      makeState("wst_todo", "unstarted", true),
    ]);

    const resolved = await resolveTaskStatusIdForCategory(store, new QueryClient(), [
      "unstarted",
      "backlog",
      "triage",
    ]);

    expect(resolved).toBe(asWorkflowStateId("wst_todo"));
  });

  it("never substitutes a closed state when the requested category is missing", async () => {
    const store = await makeReplicaStore([makeState("wst_done", "completed")]);

    const resolved = await resolveTaskStatusIdForCategory(store, new QueryClient(), [
      "unstarted",
      "backlog",
      "triage",
    ]);

    expect(resolved).toBeNull();
  });

  it("never substitutes an open state when only closed categories are requested", async () => {
    const store = await makeReplicaStore([
      makeState("wst_done", "completed"),
      makeState("wst_progress", "started"),
    ]);

    const resolvedClosed = await resolveTaskStatusIdForCategory(
      store,
      new QueryClient(),
      ["canceled"],
    );
    expect(resolvedClosed).toBeNull();

    const resolvedOpen = await resolveTaskStatusIdForCategory(
      store,
      new QueryClient(),
      ["unstarted", "backlog", "triage"],
    );
    expect(resolvedOpen).toBe(asWorkflowStateId("wst_progress"));
  });

  it("falls back to the cached workflow-state query when the replica has no states yet", async () => {
    const store = await makeReplicaStore([]);
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.workflowStates({}), [
      makeState("wst_done", "completed"),
      makeState("wst_todo", "unstarted", true),
    ]);

    expect(
      await resolveTaskStatusIdForCategory(store, queryClient, ["completed"]),
    ).toBe(asWorkflowStateId("wst_done"));
    expect(
      await resolveTaskStatusIdForCategory(store, queryClient, ["unstarted", "backlog", "triage"]),
    ).toBe(asWorkflowStateId("wst_todo"));
  });
});

describe("hasReplicaEntityAdvanced", () => {
  it("detects when replica version or syncSeq advanced past the pre-enqueue snapshot", () => {
    const prev = buildReplicaEntityRecord(
      "project",
      "prj_1",
      { id: "prj_1", version: 3 },
      { version: 3, updatedAt: "2026-12-01T00:00:00.000Z" },
    );
    const same = buildReplicaEntityRecord(
      "project",
      "prj_1",
      { id: "prj_1", version: 3 },
      { existing: prev, version: 3, updatedAt: "2026-12-01T00:01:00.000Z" },
    );
    const higherVersion = buildReplicaEntityRecord(
      "project",
      "prj_1",
      { id: "prj_1", version: 4 },
      { version: 4, updatedAt: "2026-12-01T00:01:00.000Z" },
    );
    const higherSeq = {
      ...prev,
      syncSeq: 5,
    };

    expect(hasReplicaEntityAdvanced(null, prev)).toBe(false);
    expect(hasReplicaEntityAdvanced(same, prev)).toBe(false);
    expect(hasReplicaEntityAdvanced(higherVersion, prev)).toBe(true);
    expect(hasReplicaEntityAdvanced(higherSeq, prev)).toBe(true);
    expect(hasReplicaEntityAdvanced(prev, null)).toBe(true);
  });
});
