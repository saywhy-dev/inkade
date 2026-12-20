import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../test/harness.ts";
import { resolveMcpToolWritePlan } from "./handlers/tool-command.ts";

registerAutoCleanup();

describe("manage_object MCP write classification", () => {
  test("read subactions stay outside the write pipeline", () => {
    for (const [tool, action] of [
      ["manage_object_type", "list"],
      ["manage_object_type", "get"],
      ["manage_object", "list"],
      ["manage_object", "get"],
    ] as const) {
      const plan = resolveMcpToolWritePlan(tool, { action }, true);
      expect(plan.throughPipeline).toBe(false);
      expect(plan.mutating).toBe(false);
      expect(plan.mutatesSync).toBe(false);
    }
  });

  test("write subactions go through the pipeline with a sync poke", () => {
    for (const [tool, action] of [
      ["manage_object_type", "create"],
      ["manage_object_type", "update"],
      ["manage_object_type", "delete"],
      ["manage_object", "create"],
      ["manage_object", "update"],
      ["manage_object", "trash"],
      ["manage_object", "restore"],
      ["manage_object", "hard_delete"],
    ] as const) {
      const plan = resolveMcpToolWritePlan(tool, { action }, true);
      expect(plan.throughPipeline).toBe(true);
      expect(plan.mutating).toBe(true);
      expect(plan.mutatesSync).toBe(true);
    }
  });
});

describe("manage_object MCP hard_delete and read-only error projection", () => {
  test("returns HARD_DELETE_BLOCKED on visible target with denyHardDelete, FORBIDDEN on read-only/allowHardDelete, and NOT_FOUND on hidden", async () => {
    const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
    const owner = makeOwnerPrincipal();
    const secretSpace = await instance.services.space.createSpace(owner, {
      name: "MCP Secret Space",
      slug: "mcp-secret-obj-b1",
    });
    await instance.services.objectTypes.createType(owner, {
      typeId: "custom:mcp_b1_item",
      name: "MCP B1 Item",
      pluralName: "MCP B1 Items",
      allowAgentWrite: true,
    });
    const visibleObj = await instance.services.objects.createObject(owner, {
      typeId: "custom:mcp_b1_item",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Visible MCP Object",
    });
    const hiddenObj = await instance.services.objects.createObject(owner, {
      typeId: "custom:mcp_b1_item",
      spaceId: secretSpace.id,
      title: "Hidden MCP Object",
    });
    const tagHiddenObj = await instance.services.objects.createObject(owner, {
      typeId: "custom:mcp_b1_item",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Tag Hidden MCP Object",
    });
    await instance.kernel.object.replaceTagsForEntity(
      owner.workspaceId,
      DEFAULT_SPACE_IDS.research,
      { entityType: tagHiddenObj.typeId, entityId: tagHiddenObj.id },
      ["secret"],
    );

    const callMcp = async (token: string, args: Record<string, unknown>) => {
      const res = await instance.fetch(
        new Request("http://inkade.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "manage_object", arguments: args },
          }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
      };
      expect(body.result?.isError).toBe(true);
      return JSON.parse(body.result?.content?.[0]?.text ?? "{}") as {
        error?: { code?: string; message?: string; fix?: string };
        executionStatus?: string;
      };
    };

    const adminDeny = await instance.services.token.createToken(owner, {
      name: "mcp-admin-deny-hard",
      scope: {
        permission: "admin",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        tagAllowlist: ["public"],
        denyHardDelete: true,
      },
    });
    const adminDenyAllTags = await instance.services.token.createToken(owner, {
      name: "mcp-admin-deny-all-tags",
      scope: {
        permission: "admin",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const writeAllowHard = await instance.services.token.createToken(owner, {
      name: "mcp-write-allow-hard",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: false,
      },
    });

    const denyVisible = await callMcp(adminDenyAllTags.rawToken, {
      action: "hard_delete",
      objectId: visibleObj.id,
    });
    expect(denyVisible.error?.code).toBe("HARD_DELETE_BLOCKED");
    expect(denyVisible.error?.fix).toContain("manage_object(action:'trash')");

    const allowNonAdmin = await callMcp(writeAllowHard.rawToken, {
      action: "hard_delete",
      objectId: visibleObj.id,
    });
    expect(allowNonAdmin.error?.code).toBe("FORBIDDEN");

    const denyHiddenSpace = await callMcp(adminDenyAllTags.rawToken, {
      action: "hard_delete",
      objectId: hiddenObj.id,
    });
    expect(denyHiddenSpace.error?.code).toBe("NOT_FOUND");

    const denyHiddenTag = await callMcp(adminDeny.rawToken, {
      action: "hard_delete",
      objectId: tagHiddenObj.id,
    });
    expect(denyHiddenTag.error?.code).toBe("NOT_FOUND");

    expect((await instance.services.objects.getObject(owner, visibleObj.id)).id).toBe(visibleObj.id);
  });
});
