import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { registerAutoCleanup, startTestServer } from "../../test/harness.ts";

registerAutoCleanup();

describe("Import commit atomicity", () => {
  test("rolls back the whole packet when a later document is outside token scope", async () => {
    const server = await startTestServer({ prefix: "inkade-import-atomic-" });
    const headers = { "content-type": "application/json", "x-inkade-workspace": DEFAULT_WORKSPACE_ID };

    const vaultRes = await fetch(`${server.baseUrl}/api/v1/spaces`, {
      method: "POST",
      headers,
      body: JSON.stringify({ parentId: null, name: "Vault" }),
    });
    expect(vaultRes.status).toBe(201);
    const vault = (await vaultRes.json()) as { space: { id: string } };
    const vaultId = vault.space.id;

    const before = (await (
      await fetch(`${server.baseUrl}/api/v1/documents?limit=100`, { headers })
    ).json()) as { documents?: { title?: string }[] };
    const beforeTitles = (before.documents ?? []).map((doc) => doc.title);

    const tokenRes = await fetch(`${server.baseUrl}/api/v1/tokens`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "tag-scoped importer",
        scope: {
          permission: "write",
          spaceIds: [vaultId],
          includeDescendants: true,
          tagAllowlist: ["allowed"],
          allowedEntityTypes: ["document"],
          denyHardDelete: true,
        },
      }),
    });
    expect(tokenRes.status).toBe(201);
    const token = (await tokenRes.json()) as { rawToken?: string };
    expect(token.rawToken).toBeTruthy();

    const encoder = new TextEncoder();
    const packet = zipSync({
      "a-good.md": encoder.encode(
        "---\ntitle: Atomic Good Doc\nkind: article\ntags: [allowed]\n---\n\nfirst body\n",
      ),
      "z-denied.md": encoder.encode(
        "---\ntitle: Atomic Denied Doc\nkind: article\ntags: [forbidden]\n---\n\nsecond body\n",
      ),
    });
    const importRes = await fetch(`${server.baseUrl}/api/v1/import/commit`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
        authorization: `Bearer ${token.rawToken!}`,
      },
      body: JSON.stringify({
        format: "obsidian",
        filename: "packet.zip",
        payloadBase64: Buffer.from(packet).toString("base64"),
        conflictPolicy: "rename",
        targetSpaceId: vaultId,
      }),
    });
    expect(importRes.status).toBe(403);

    const after = (await (
      await fetch(`${server.baseUrl}/api/v1/documents?limit=100`, { headers })
    ).json()) as { documents?: { title?: string }[] };
    expect((after.documents ?? []).map((doc) => doc.title)).toEqual(beforeTitles);
  });
});
