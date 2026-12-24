import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { asAttachmentId, asSpaceId, asUserId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { verifyQueryContract } from "../../release-probes/query-contract.ts";
import {
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";

registerAutoCleanup();

describe("generic open-object REST lifecycle", () => {
  test("creates a type and object, enforces optimistic locks, then trashes and restores", async () => {
    const harness = await startTestServer({ prefix: "inkade-objects-", inMemory: true });
    const client = createInkadeClient({ baseUrl: harness.baseUrl });

    const type = await client.objectTypes.create({
      typeId: "custom:media_asset",
      name: "Media asset",
      pluralName: "Media assets",
      allowAgentWrite: true,
    });
    expect(type.typeId).toBe("custom:media_asset");

    const created = await client.objects.create({
      typeId: type.typeId,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Hero image",
      data: { width: 1200 },
    });
    expect(created.version).toBe(1);

    await expectInkadeError(
      client.objects.update(created.id, { title: "stale", expectedVersion: 99 }),
      { status: 409 },
    );

    const updated = await client.objects.update(created.id, {
      title: "Renamed hero image",
      expectedVersion: 1,
    });
    expect(updated.version).toBe(2);

    const trashed = await client.objects.trash(created.id);
    expect(trashed.trashedAt).not.toBeNull();
    const restored = await client.objects.restore(created.id);
    expect(restored.trashedAt).toBeNull();

    const listed = await client.objects.list({ typeId: "custom:media_asset" });
    expect(listed.objects.some((item) => item.id === created.id)).toBe(true);

    expect(await client.objects.hardDelete(created.id)).toBe(true);
    await expectInkadeError(client.objects.get(created.id), { status: 404 });
  });

  test("F-P0-02: GET /api/v1/objects without typeId enforces allowedTrustTiers and custom:* wildcard visibility", async () => {
    const harness = await startTestServer({ prefix: "inkade-objects-fp002-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();
    await owner.objectTypes.create({
      typeId: "custom:canary_asset",
      name: "Canary asset",
      pluralName: "Canary assets",
      allowAgentWrite: true,
    });
    const visibleObj = await harness.instance.services.objects.createObject(ownerPrincipal, {
      typeId: "custom:canary_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Owner authored object",
    });
    const externalObj = await harness.instance.services.objects.createObject(ownerPrincipal, {
      typeId: "custom:canary_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "EXTERNAL_INGEST_CANARY",
      trustTier: "external_ingest",
    });
    const ownerTierToken = await owner.tokens.create({
      name: "fp002-owner-tier",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        allowedTrustTiers: ["owner_authored"],
        denyHardDelete: true,
      },
    });
    const scoped = createInkadeClient({
      baseUrl: harness.baseUrl,
      token: ownerTierToken.rawToken,
    });
    const ownerTierList = await scoped.objects.list();
    expect(ownerTierList.objects.some((item) => item.id === visibleObj.id)).toBe(true);
    expect(ownerTierList.objects.some((item) => item.id === externalObj.id)).toBe(false);
    expect(JSON.stringify(ownerTierList)).not.toContain("EXTERNAL_INGEST_CANARY");
    const wildcardToken = await owner.tokens.create({
      name: "fp002-custom-wildcard",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        allowedEntityTypes: ["custom:*"],
        denyHardDelete: true,
      },
    });
    const wildcard = createInkadeClient({
      baseUrl: harness.baseUrl,
      token: wildcardToken.rawToken,
    });
    const wildcardList = await wildcard.objects.list();
    expect(wildcardList.objects.some((item) => item.id === visibleObj.id)).toBe(true);
    expect(wildcardList.objects.some((item) => item.id === externalObj.id)).toBe(true);
  });

  test("P0-2: blocks cross-space relocation & cross-workspace spaceId, and stops agent trustTier escalation", async () => {
    const harness = await startTestServer({ prefix: "inkade-objects-p02-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    await owner.objectTypes.create({
      typeId: "custom:sec_asset",
      name: "Security asset",
      pluralName: "Security assets",
      allowAgentWrite: true,
    });

    const otherWorkspace = await harness.instance.kernel.workspaceAuth.createWorkspace({
      slug: "foreign-objects-ws",
      name: "Foreign WS",
      ownerUserId: asUserId("usr_foreign_owner"),
    });
    const foreignSpace = await harness.instance.kernel.workspaceAuth.createSpace(otherWorkspace.id, {
      name: "Foreign Space",
      parentId: null,
    });

    const researchToken = await owner.tokens.create({
      name: "research-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const researchClient = createInkadeClient({
      baseUrl: harness.baseUrl,
      token: researchToken.rawToken,
    });

    // External agent creating without trustTier must receive agent_authored, never owner_authored.
    const defaultAgentObj = await researchClient.objects.create({
      typeId: "custom:sec_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Default agent object",
    });
    expect(defaultAgentObj.trustTier).toBe("agent_authored");

    // External agent trying to forge trustTier: "owner_authored" on create or PATCH is clamped.
    const forgedCreate = await researchClient.objects.create({
      typeId: "custom:sec_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Forged trust create",
      trustTier: "owner_authored",
    });
    expect(forgedCreate.trustTier).toBe("agent_authored");

    const clipByOwner = await owner.objects.create({
      typeId: "custom:sec_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "External clip item",
      trustTier: "external_clip",
    });
    const patchEscalated = await researchClient.objects.update(clipByOwner.id, {
      trustTier: "owner_authored",
      expectedVersion: 1,
    });
    expect(patchEscalated.trustTier).toBe("external_clip");

    // Token restricted to owner_authored cannot write agent_authored objects even when claiming owner_authored.
    const ownerTierToken = await owner.tokens.create({
      name: "owner-tier-only-agent",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        allowedTrustTiers: ["owner_authored"],
        denyHardDelete: true,
      },
    });
    const ownerTierClient = createInkadeClient({
      baseUrl: harness.baseUrl,
      token: ownerTierToken.rawToken,
    });
    await expectInkadeError(
      ownerTierClient.objects.create({
        typeId: "custom:sec_asset",
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Blocked owner tier forgery",
        trustTier: "owner_authored",
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    // Cross-space relocation to unauthorized space and cross-workspace spaceId are both rejected.
    await expectInkadeError(
      researchClient.objects.update(defaultAgentObj.id, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        expectedVersion: 1,
      }),
      { status: 404 },
    );
    await expectInkadeError(
      researchClient.objects.update(defaultAgentObj.id, {
        spaceId: foreignSpace.id,
        expectedVersion: 1,
      }),
      { status: 404, code: "NOT_FOUND" },
    );
    const reloaded = await owner.objects.get(defaultAgentObj.id);
    expect(reloaded.spaceId).toBe(DEFAULT_SPACE_IDS.research);
  });

  test("P1-3: GET /api/v1/objects coerces limit/includeTrashed/tags and pushes down parentId/q/tags", async () => {
    const harness = await startTestServer({ prefix: "inkade-objects-p13-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    await owner.objectTypes.create({
      typeId: "custom:query_asset",
      name: "Query asset",
      pluralName: "Query assets",
    });

    const parent = await owner.objects.create({
      typeId: "custom:query_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Parent Folder",
      summary: "Root container",
    });
    const alphaOnly = await owner.objects.create({
      typeId: "custom:query_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      parentId: parent.id,
      title: "Alpha Only Item",
      summary: "Missing beta",
    });
    const matchOne = await owner.objects.create({
      typeId: "custom:query_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      parentId: parent.id,
      title: "First 100% Match",
      summary: "needle keyword alpha",
    });
    const matchTwo = await owner.objects.create({
      typeId: "custom:query_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      parentId: parent.id,
      title: "Second Match",
      summary: "needle keyword beta",
    });
    const trashed = await owner.objects.create({
      typeId: "custom:query_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      parentId: parent.id,
      title: "Trashed Match",
      summary: "needle trashed",
    });
    await owner.entityTags.attach({ entityType: "custom:query_asset", entityId: alphaOnly.id, tagKey: "alpha" });
    await owner.entityTags.attach({ entityType: "custom:query_asset", entityId: matchOne.id, tagKey: "alpha" });
    await owner.entityTags.attach({ entityType: "custom:query_asset", entityId: matchOne.id, tagKey: "beta" });
    await owner.entityTags.attach({ entityType: "custom:query_asset", entityId: matchTwo.id, tagKey: "alpha" });
    await owner.entityTags.attach({ entityType: "custom:query_asset", entityId: matchTwo.id, tagKey: "beta" });
    await owner.entityTags.attach({ entityType: "custom:query_asset", entityId: trashed.id, tagKey: "alpha" });
    await owner.entityTags.attach({ entityType: "custom:query_asset", entityId: trashed.id, tagKey: "beta" });
    await owner.objects.trash(trashed.id);

    // SDK list with limit: 1 + tags: ["alpha", "beta"] + parentId + q + includeTrashed: false must not return empty page 1.
    const page1 = await owner.objects.list({
      typeId: "custom:query_asset",
      parentId: parent.id,
      tags: ["alpha", "beta"],
      q: "needle",
      includeTrashed: false,
      limit: 1,
    });
    expect(page1.objects).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await owner.objects.list({
      typeId: "custom:query_asset",
      parentId: parent.id,
      tags: ["alpha", "beta"],
      q: "needle",
      includeTrashed: false,
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.objects).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    expect(
      [page1.objects[0]?.id, page2.objects[0]?.id].sort(),
    ).toEqual([matchOne.id, matchTwo.id].sort());

    // includeTrashed: true reveals the trashed item as well.
    const withTrashed = await owner.objects.list({
      typeId: "custom:query_asset",
      parentId: parent.id,
      tags: ["alpha", "beta"],
      includeTrashed: true,
    });
    expect(withTrashed.objects.map((o) => o.id).sort()).toEqual(
      [matchOne.id, matchTwo.id, trashed.id].sort(),
    );

    // Literal '%' in q must be escaped (only matches First 100% Match).
    const percentMatches = await owner.objects.list({
      typeId: "custom:query_asset",
      q: "100%",
    });
    expect(percentMatches.objects.map((o) => o.id)).toEqual([matchOne.id]);

    // Repeated ?tags=alpha&tags=beta query param works, and bogus includeTrashed returns 400.
    const repeatedRes = await fetch(
      `${harness.baseUrl}/api/v1/objects?typeId=custom%3Aquery_asset&tags=alpha&tags=beta`,
      { headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID } },
    );
    expect(repeatedRes.status).toBe(200);
    const repeatedBody = (await repeatedRes.json()) as { objects: Array<{ id: string }> };
    expect(repeatedBody.objects.map((o) => o.id).sort()).toEqual([matchOne.id, matchTwo.id].sort());

    const badBoolRes = await fetch(
      `${harness.baseUrl}/api/v1/objects?includeTrashed=maybe`,
      { headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID } },
    );
    expect(badBoolRes.status).toBe(400);
  });

  test("P1-4: dead cover does not block restore, and non-admin scoped token downloads readable standalone cover", async () => {
    const harness = await startTestServer({ prefix: "inkade-objects-p14-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    await owner.objectTypes.create({
      typeId: "custom:cover_asset",
      name: "Cover asset",
      pluralName: "Cover assets",
      capabilities: ["scope", "attachments", "trustTier"],
    });

    // 1. Standalone cover deleted -> restore still succeeds with coverBlobId: null.
    const deadCoverUpload = await owner.attachments.upload({
      filename: "dead-cover.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });
    const host = await owner.objects.create({
      typeId: "custom:cover_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Cover host",
      coverBlobId: deadCoverUpload.attachment.id,
    });
    await owner.objects.trash(host.id);
    await harness.instance.services.attachment.deleteAttachment(
      makeOwnerPrincipal(),
      asAttachmentId(deadCoverUpload.attachment.id),
    );
    harness.instance.sqlite
      .query("UPDATE objects SET cover_blob_id = ? WHERE id = ?")
      .run(deadCoverUpload.attachment.id, host.id);
    const restored = await owner.objects.restore(host.id);
    expect(restored.trashedAt).toBeNull();
    expect(restored.coverBlobId).toBeNull();

    // 2. Non-admin scoped token downloads standalone cover on readable object, fails closed on out-of-scope/low-trust covers.
    const readableCover = await owner.attachments.upload({
      filename: "readable-cover.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });
    const inboxCover = await owner.attachments.upload({
      filename: "inbox-cover.png",
      mimeType: "image/png",
      data: new Uint8Array([9, 8, 7, 6]),
    });
    const untrustedCover = await owner.attachments.upload({
      filename: "untrusted-cover.png",
      mimeType: "image/png",
      data: new Uint8Array([5, 4, 3, 2]),
    });
    await owner.objects.create({
      typeId: "custom:cover_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Readable owned cover",
      coverBlobId: readableCover.attachment.id,
      trustTier: "owner_authored",
    });
    await owner.objects.create({
      typeId: "custom:cover_asset",
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Secret inbox cover",
      coverBlobId: inboxCover.attachment.id,
      trustTier: "owner_authored",
    });
    await owner.objects.create({
      typeId: "custom:cover_asset",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Low trust cover",
      coverBlobId: untrustedCover.attachment.id,
      trustTier: "external_ingest",
    });

    const readerToken = await owner.tokens.create({
      name: "scoped-cover-reader",
      scope: {
        permission: "read",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
        includeDescendants: true,
        allowedTrustTiers: ["owner_authored"],
        denyHardDelete: true,
      },
    });
    const scopedClient = createInkadeClient({
      baseUrl: harness.baseUrl,
      token: readerToken.rawToken,
    });

    const downloaded = await scopedClient.attachments.download(
      asAttachmentId(readableCover.attachment.id),
    );
    expect(downloaded).toEqual(TINY_PNG_BYTES);
    await expectInkadeError(
      scopedClient.attachments.download(asAttachmentId(inboxCover.attachment.id)),
      { status: 404 },
    );
    await expectInkadeError(
      scopedClient.attachments.download(asAttachmentId(untrustedCover.attachment.id)),
      { status: 404 },
    );
  });

  test("R8 queryContractR8 release probe verifies strict list filtering and PATCH tri-state null clearing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-query-contract-test-"));
    try {
      const result = await verifyQueryContract(dir);
      expect(result.control).toBe(true);
      expect(result.checks).toEqual({
        objectsListRejectsUnknownAndNullLiteral: true,
        documentPatchTriStateNullClears: true,
        taskPatchTriStateNullClears: true,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
