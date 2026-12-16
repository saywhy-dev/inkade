import { afterEach, describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  expectInkadeError,
  makeOwnerPrincipal,
  startTestServer,
} from "../test/harness.ts";

afterEach(cleanupAllTestServers);

const startServer = () => startTestServer({ prefix: "inkade-w1-scope-daily-mirror-" });

function obsidianZip(): Uint8Array {
  return zipSync({
    "Sub Folder/Nested Note.md": new TextEncoder().encode(
      ["---", "tags: [secret]", "---", "# Nested Note", "", "Nested body."].join("\n"),
    ),
    "Top Note.md": new TextEncoder().encode("# Top Note\n\nTop body."),
  });
}

describe("W1 S07-P1-3: import commit cannot escape space/kind/tag scope", () => {
  test("includeDescendants:false refuses to create child spaces", async () => {
    const { baseUrl } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });
    const token = await ownerSdk.tokens.create({
      name: "no-descendants-importer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: false,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: token.rawToken });

    await expectInkadeError(
      scopedSdk.importHub.commit({
        format: "obsidian",
        filename: "obsidian.zip",
        payloadBase64: Buffer.from(obsidianZip()).toString("base64"),
        targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      }),
      { status: 403 },
    );

    const spaces = await ownerSdk.spaces.list();
    expect(spaces.some((space) => space.name === "Sub Folder")).toBe(false);
  });

  test("allowedEntityTypes and tagAllowlist are enforced for every imported document", async () => {
    const { baseUrl } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });
    const token = await ownerSdk.tokens.create({
      name: "task-and-public-importer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        allowedEntityTypes: ["task"],
        tagAllowlist: ["public"],
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: token.rawToken });

    // Obsidian notes import as document entities, outside the token's allowedEntityTypes.
    await expectInkadeError(
      scopedSdk.importHub.commit({
        format: "obsidian",
        filename: "obsidian.zip",
        payloadBase64: Buffer.from(obsidianZip()).toString("base64"),
        targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      }),
      { status: 403 },
    );

    const docs = await ownerSdk.documents.list({ spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox) });
    expect(docs.some((doc) => doc.title === "Top Note")).toBe(false);

    // A kind/tag-compatible token still imports successfully (regression control).
    const allowedToken = await ownerSdk.tokens.create({
      name: "article-importer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const allowedSdk = createInkadeClient({ baseUrl, token: allowedToken.rawToken });
    const committed = await allowedSdk.importHub.commit({
      format: "obsidian",
      filename: "obsidian.zip",
      payloadBase64: Buffer.from(obsidianZip()).toString("base64"),
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });
    expect(committed.createdDocumentIds.length).toBeGreaterThanOrEqual(2);
  });
});

describe("W1 S06-04: daily outline is audited and read-only principals get 404, not 403", () => {
  test("a read-only principal sees an existing daily, gets 404 when missing, and creation is audited", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();

    const readToken = await ownerSdk.tokens.create({
      name: "daily-reader",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const readSdk = createInkadeClient({ baseUrl, token: readToken.rawToken });

    const missingDate = "2026-03-04";
    await expectInkadeError(readSdk.documents.getDaily(missingDate), { status: 404 });

    // The seeded workspace already owns today's Daily, so a fresh date proves the create path.
    const date = "2026-03-05";
    const created = await ownerSdk.documents.getDaily(date);
    expect(created.created).toBe(true);

    const auditLogs = await instance.services.audit.listLogs(owner, { limit: 50 });
    expect(
      auditLogs.some(
        (entry) => entry.action === "daily_outline.create" && entry.documentId === created.document.id,
      ),
    ).toBe(true);

    const existing = await readSdk.documents.getDaily(date);
    expect(existing.created).toBe(false);
    expect(existing.document.id).toBe(created.document.id);
  });

  test("MCP get_daily_outline and REST GET are pure reads; POST ensure creates idempotently", async () => {
    const { baseUrl } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });
    const token = await ownerSdk.tokens.create({
      name: "daily-pure-read",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const date = "2027-04-01";
    const authHeaders = {
      authorization: `Bearer ${token.rawToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };

    const listRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const listBody = (await listRes.json()) as {
      result?: { tools?: readonly { name: string; annotations?: { readOnlyHint?: boolean } }[] };
    };
    const tool = (listBody.result?.tools ?? []).find((entry) => entry.name === "get_daily_outline");
    expect(tool?.annotations?.readOnlyHint).toBe(true);

    const mcpRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_daily_outline", arguments: { date } },
      }),
    });
    const mcpBody = (await mcpRes.json()) as {
      result?: { isError?: boolean; content?: readonly { text?: string }[] };
    };
    expect(mcpBody.result?.isError).not.toBe(true);
    const mcpPayload = JSON.parse(
      (mcpBody.result?.content ?? []).map((part) => part.text ?? "").join(""),
    ) as { document: unknown; nodes: readonly unknown[]; created: boolean };
    expect(mcpPayload).toEqual({ document: null, nodes: [], created: false });

    const getRes = await fetch(`${baseUrl}/api/v1/documents/daily/${date}`, {
      headers: { authorization: `Bearer ${token.rawToken}` },
    });
    expect(getRes.status).toBe(404);

    const ensureRes = await fetch(`${baseUrl}/api/v1/documents/daily/${date}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token.rawToken}` },
    });
    expect(ensureRes.status).toBe(201);
    const ensured = (await ensureRes.json()) as { created: boolean; document: { id: string } };
    expect(ensured.created).toBe(true);

    const readBack = await fetch(`${baseUrl}/api/v1/documents/daily/${date}`, {
      headers: { authorization: `Bearer ${token.rawToken}` },
    });
    expect(readBack.status).toBe(200);
    const readBackBody = (await readBack.json()) as { created: boolean; document: { id: string } };
    expect(readBackBody.created).toBe(false);
    expect(readBackBody.document.id).toBe(ensured.document.id);
  });
});

describe("W1 S07-P2-3: an out-of-scope mirrored sibling no longer blocks the source edit", () => {
  test("a scoped token edits its own node while the private mirror target is skipped", async () => {
    const { baseUrl } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const sourceDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Inbox Source Outline",
      contentMarkdown: "",
    });
    const sourceNode = await ownerSdk.outlineNodes.create({
      documentId: sourceDoc.id,
      parentNodeId: null,
      contentMarkdown: "Original source text",
    });

    const privateDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Private Research Mirror",
      contentMarkdown: "",
    });
    const mirrored = await ownerSdk.outlineNodes.create({
      documentId: privateDoc.id,
      parentNodeId: null,
      contentMarkdown: "Original source text",
      mirrorOfNodeId: sourceNode.id,
    });

    const token = await ownerSdk.tokens.create({
      name: "inbox-only-outline-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: false,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: token.rawToken });

    const updated = await scopedSdk.outlineNodes.update(sourceNode.id, {
      contentMarkdown: "Edited by scoped token",
    });
    expect(updated.contentMarkdown).toBe("Edited by scoped token");

    // The out-of-scope mirror target is skipped rather than written or blocking the edit.
    const privateNodes = await ownerSdk.outlineNodes.list(privateDoc.id);
    const privateNode = privateNodes.find((node) => node.id === mirrored.id);
    expect(privateNode?.contentMarkdown).toBe("Original source text");

    const ownerSourceNode = (await ownerSdk.outlineNodes.list(sourceDoc.id)).find(
      (node) => node.id === sourceNode.id,
    );
    expect(ownerSourceNode?.contentMarkdown).toBe("Edited by scoped token");
  });
});
