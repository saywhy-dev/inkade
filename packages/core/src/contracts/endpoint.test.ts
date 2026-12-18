import { describe, expect, test } from "bun:test";
import { asWorkspaceId } from "../ids.ts";
import {
  defineEndpointDescriptor,
  interpolateEndpointPath,
  isCustomEntityType,
  manifestEntry,
  type AnyEndpointDescriptor,
  type BootstrapWorkspaceSummary,
  type ClientQueryInput,
  type ContractRequestInput,
  type CreateWorkspaceRequest,
  type DescriptorBody,
  type DescriptorParams,
  type DescriptorQuery,
  type DescriptorWireResponse,
  type EndpointDescriptor,
  type ExtractPathParams,
  type SessionBootResponse,
  type SetupOwnerRequest,
  type UploadAttachmentRequest,
} from "./index.ts";

interface TaskWire {
  readonly id: string;
  readonly title: string;
}

const updateTask = defineEndpointDescriptor<
  "PATCH",
  "/api/v1/tasks/:taskId",
  { readonly taskId: string },
  { readonly includeCompleted?: boolean | undefined; readonly tags?: readonly string[] | undefined },
  { readonly title: string },
  { readonly task: TaskWire },
  readonly [200, 201]
>({
  method: "PATCH",
  path: "/api/v1/tasks/:taskId",
  statuses: [200, 201] as const,
});

const readTask = defineEndpointDescriptor({
  method: "GET",
  path: "/api/v1/tasks/:taskId",
  statuses: [200] as const,
});

const health = defineEndpointDescriptor({
  method: "GET",
  path: "/api/v1/health",
  statuses: [200] as const,
});

type UpdateTaskParams = DescriptorParams<typeof updateTask>;
type UpdateTaskQuery = DescriptorQuery<typeof updateTask>;
type UpdateTaskBody = DescriptorBody<typeof updateTask>;
type UpdateTaskWire = DescriptorWireResponse<typeof updateTask>;
type MultiPathParams = ExtractPathParams<"/api/v1/spaces/:spaceId/tasks/:taskId">;
type HealthParams = ExtractPathParams<"/api/v1/health">;

const typedDescriptor: EndpointDescriptor<
  "PATCH",
  "/api/v1/tasks/:taskId",
  { readonly taskId: string },
  { readonly includeCompleted?: boolean | undefined; readonly tags?: readonly string[] | undefined },
  { readonly title: string },
  { readonly task: TaskWire },
  readonly [200, 201]
> = updateTask;
const anyDescriptor: AnyEndpointDescriptor = updateTask;
const updateTaskParams: UpdateTaskParams = { taskId: "tsk_1" };
const updateTaskQuery: UpdateTaskQuery = { includeCompleted: true, tags: ["work"] };
const updateTaskBody: UpdateTaskBody = { title: "Updated" };
const updateTaskWire: UpdateTaskWire = { task: { id: "tsk_1", title: "Updated" } };
const requestInput: ContractRequestInput<typeof updateTask> = {
  params: updateTaskParams,
  query: updateTaskQuery,
  body: updateTaskBody,
};
const clientQuery: ClientQueryInput<{ readonly limit: number; readonly q: string }> = {
  limit: undefined,
  q: undefined,
};
const multiPathParams: MultiPathParams = { spaceId: "spc_1", taskId: "tsk_1" };
const healthParams: HealthParams = {};
const readTaskParams: DescriptorParams<typeof readTask> = { taskId: "tsk_1" };

const sharedTypeChecks: readonly [
  BootstrapWorkspaceSummary,
  CreateWorkspaceRequest,
  SetupOwnerRequest,
  UploadAttachmentRequest,
  SessionBootResponse,
] = [
  {
    id: asWorkspaceId("ws_1"),
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  { name: "Team" },
  { name: "Owner", email: "owner@example.com", password: "password123" },
  { filename: "note.txt", data: new Uint8Array([1]) },
  {
    bootstrap: {
      initialized: true,
      hasUsers: true,
      authMode: "better-auth",
      workspace: null,
    },
    authenticated: false,
    authStatus: "unauthenticated",
  },
];

describe("@inkade/core/contracts entrypoint", () => {
  test("defineEndpointDescriptor keeps only method, path, and statuses at runtime", () => {
    expect(updateTask).toEqual({
      method: "PATCH",
      path: "/api/v1/tasks/:taskId",
      statuses: [200, 201],
    });
    expect(Object.keys(updateTask).sort()).toEqual(["method", "path", "statuses"]);
    expect(Object.keys(health).sort()).toEqual(["method", "path", "statuses"]);
    expect(readTask).toEqual({
      method: "GET",
      path: "/api/v1/tasks/:taskId",
      statuses: [200],
    });
    expect(typedDescriptor.method).toBe("PATCH");
    expect(anyDescriptor.path).toBe("/api/v1/tasks/:taskId");
    expect(requestInput.params.taskId).toBe("tsk_1");
    expect(requestInput.query?.tags).toEqual(["work"]);
    expect(requestInput.body?.title).toBe("Updated");
    expect(updateTaskWire.task.id).toBe("tsk_1");
    expect(clientQuery.limit).toBeUndefined();
    expect(readTaskParams.taskId).toBe("tsk_1");
    expect(multiPathParams).toEqual({ spaceId: "spc_1", taskId: "tsk_1" });
    expect(Object.keys(healthParams)).toEqual([]);
    expect(sharedTypeChecks.length).toBe(5);
  });

  test("interpolateEndpointPath encodes reserved characters and rejects missing params", () => {
    expect(interpolateEndpointPath("/api/v1/tasks/:taskId", { taskId: "tsk_1" })).toBe(
      "/api/v1/tasks/tsk_1",
    );
    expect(
      interpolateEndpointPath("/api/v1/spaces/:spaceId/tasks/:taskId", {
        spaceId: "spc/1",
        taskId: "tsk?a#b%c",
      }),
    ).toBe("/api/v1/spaces/spc%2F1/tasks/tsk%3Fa%23b%25c");
    expect(interpolateEndpointPath("/api/v1/health", {})).toBe("/api/v1/health");
    expect(interpolateEndpointPath("/api/v1/tasks/:taskId", { taskId: 0 })).toBe(
      "/api/v1/tasks/0",
    );
    expect(() =>
      interpolateEndpointPath("/api/v1/tasks/:taskId", { taskId: undefined }),
    ).toThrow('Missing path parameter ":taskId" for endpoint path "/api/v1/tasks/:taskId"');
    expect(() =>
      interpolateEndpointPath("/api/v1/tasks/:taskId", { taskId: null }),
    ).toThrow('Missing path parameter ":taskId" for endpoint path "/api/v1/tasks/:taskId"');
    expect(() =>
      interpolateEndpointPath("/api/v1/tasks/:taskId", {}),
    ).toThrow('Missing path parameter ":taskId" for endpoint path "/api/v1/tasks/:taskId"');
  });

  test("contracts entrypoint re-exports Zod-free isCustomEntityType", () => {
    expect(isCustomEntityType("custom:media_asset")).toBe(true);
    expect(isCustomEntityType("custom:a")).toBe(true);
    expect(isCustomEntityType("document")).toBe(false);
    expect(isCustomEntityType("custom:Bad")).toBe(false);
    expect(isCustomEntityType("custom:")).toBe(false);
  });

  test("manifestEntry derives route manifest entries from descriptors without duplicating method/path", () => {
    const defaultEntry = manifestEntry(health);
    expect(defaultEntry).toEqual({
      method: "GET",
      path: "/api/v1/health",
      category: "json_contract",
    });
    expect("reason" in defaultEntry).toBe(false);

    const explicitUndefinedReason = manifestEntry(readTask, "json_contract", undefined);
    expect(explicitUndefinedReason).toEqual({
      method: "GET",
      path: "/api/v1/tasks/:taskId",
      category: "json_contract",
    });
    expect("reason" in explicitUndefinedReason).toBe(false);

    const streamEntry = manifestEntry(
      updateTask,
      "stream_with_json_input",
      "Streams updates while validating JSON input",
    );
    expect(streamEntry).toEqual({
      method: "PATCH",
      path: "/api/v1/tasks/:taskId",
      category: "stream_with_json_input",
      reason: "Streams updates while validating JSON input",
    });
  });
});
