import { describe, expect, test } from "bun:test";
import { asSpaceId, parseDocumentOnce, type DocumentRecord } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { updateDocumentOp } from "../services/document/update.ts";
import {
  assertOutlineInlineTagsForWrite,
  assertPreparedDocumentUpdateBrand,
  prepareDocumentCreateWrite,
  prepareDocumentUpdateWrite,
  prepareTaskCreateIntent,
  type PreparedDocumentUpdate,
} from "./pre-write-guards.ts";

registerAutoCleanup();

describe("application/pre-write-guards", () => {
  test("prepareDocumentCreateWrite enforces allowedTrustTiers unless skipTrustTierWriteCheck is true", async () => {
    const harness = await createTestApp({ prefix: "inkade-prewrite-create-", inMemory: true });
    const kernel = harness.instance.kernel;
    const allSpaces = await kernel.getCachedWorkspaceSpaces(makeOwnerPrincipal().workspaceId);
    const limitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedTrustTiers: ["owner_authored"],
      denyHardDelete: true,
    });

    const createTrustErr = await expectInkadeError(
      prepareDocumentCreateWrite(kernel, limitedToken, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        contentMarkdown: "hello #ok",
        allSpaces,
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    expect(createTrustErr.message).toContain("trust tier");

    // Skipping the post-derive write check stops at assertScope's message rather than the write-check message.
    const skippedErr = await expectInkadeError(
      prepareDocumentCreateWrite(kernel, limitedToken, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        sourceUrl: null,
        contentMarkdown: "hello #ok",
        allSpaces,
        skipTrustTierWriteCheck: true,
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    expect(skippedErr.message).toContain("is not permitted by token");
    expect(skippedErr.message).not.toContain('for "document" by token scope');

    const ownerPrepared = await prepareDocumentCreateWrite(kernel, makeOwnerPrincipal(), {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      tags: ["explicit"],
      contentMarkdown: "hello #inline",
      allSpaces,
    });
    expect(ownerPrepared.trustTier).toBe("owner_authored");
    expect(ownerPrepared.effectiveTags).toEqual(["explicit", "inline"]);
  });

  test("prepareDocumentUpdateWrite blocks trashed docs, outline body overwrites, cross-space moves, and disallowed tags", async () => {
    const harness = await createTestApp({ prefix: "inkade-prewrite-update-", inMemory: true });
    const kernel = harness.instance.kernel;
    const owner = makeOwnerPrincipal();
    const allSpaces = await kernel.getCachedWorkspaceSpaces(owner.workspaceId);

    const article = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Guard Article",
      contentMarkdown: "original body",
      tags: ["allowed"],
    });
    const outline = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Guard Outline",
      contentMarkdown: "- item",
    });

    // Trashed document fails with CONFLICT.
    const trashed: DocumentRecord = { ...article, trashedAt: "2026-12-22T00:00:00.000Z" };
    await expectInkadeError(
      prepareDocumentUpdateWrite(kernel, owner, trashed, { contentMarkdown: "new" }, allSpaces),
      { status: 409, code: "CONFLICT" },
    );

    // Outline document rejects changed markdown, allows unchanged markdown or omitted markdown.
    await expectInkadeError(
      prepareDocumentUpdateWrite(kernel, owner, outline, { contentMarkdown: "- changed" }, allSpaces),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const unchangedOutline = await prepareDocumentUpdateWrite(
      kernel,
      owner,
      outline,
      { contentMarkdown: outline.contentMarkdown },
      allSpaces,
    );
    expect(unchangedOutline.parsedDocument).toBeDefined();

    // Moving to an unauthorized space is hidden as NOT_FOUND.
    const researchOnlyToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });
    await expectInkadeError(
      prepareDocumentUpdateWrite(
        kernel,
        researchOnlyToken,
        article,
        { spaceId: DEFAULT_SPACE_IDS.inbox },
        allSpaces,
      ),
      { status: 404, code: "NOT_FOUND" },
    );

    // Same-space update with allowed tags parses markdown once and resolves targetSpaceId.
    const updated = await prepareDocumentUpdateWrite(
      kernel,
      researchOnlyToken,
      article,
      { spaceId: DEFAULT_SPACE_IDS.research, tags: ["allowed"], contentMarkdown: "updated body" },
      allSpaces,
    );
    expect(updated.targetSpaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(updated.contentMarkdown).toBe("updated body");
    expect(updated.parsedDocument).toBeDefined();

    // Disallowed tag on update is hidden as NOT_FOUND.
    const tagLimitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["allowed"],
      denyHardDelete: true,
    });
    await expectInkadeError(
      prepareDocumentUpdateWrite(kernel, tagLimitedToken, article, { tags: ["forbidden"] }, allSpaces),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      prepareDocumentUpdateWrite(
        kernel,
        tagLimitedToken,
        article,
        { contentMarkdown: "body #forbidden" },
        allSpaces,
      ),
      { status: 403, code: "FORBIDDEN" },
    );

    // Updating metadata without contentMarkdown omits parsedDocument.
    const metadataOnly = await prepareDocumentUpdateWrite(
      kernel,
      tagLimitedToken,
      article,
      { tags: ["allowed"] },
      allSpaces,
    );
    expect(metadataOnly.parsedDocument).toBeUndefined();
    expect("contentMarkdown" in metadataOnly).toBe(false);

    // Invalid target space id with non-matching token scope is hidden as NOT_FOUND.
    await expectInkadeError(
      prepareDocumentUpdateWrite(
        kernel,
        researchOnlyToken,
        article,
        { spaceId: asSpaceId("spc_other_hidden") },
        allSpaces,
      ),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("prepareDocumentUpdateWrite enforces explicit tag allowlist, missing/archived targetSpace, parsedMarkdown match, and runtime brand", async () => {
    const harness = await createTestApp({ prefix: "inkade-prewrite-brand-", inMemory: true });
    const kernel = harness.instance.kernel;
    const owner = makeOwnerPrincipal();
    const archivedSpace = await kernel.workspaceAuth.createSpace(owner.workspaceId, {
      name: "Archived Target",
      slug: "archived-target",
    });
    await kernel.workspaceAuth.archiveSpace(owner.workspaceId, archivedSpace.id);
    const allSpaces = await kernel.getCachedWorkspaceSpaces(owner.workspaceId);

    const article = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Brand Subject",
      contentMarkdown: "initial body",
      tags: ["allowed"],
    });
    const otherArticle = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Other Subject",
      contentMarkdown: "other body",
      tags: ["allowed"],
    });

    // Mixed explicit tags must reject when any tag is outside tagAllowlist (not just all).
    const tagLimitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["allowed"],
      denyHardDelete: true,
    });
    await expectInkadeError(
      prepareDocumentUpdateWrite(
        kernel,
        tagLimitedToken,
        article,
        { tags: ["allowed", "forbidden"] },
        allSpaces,
      ),
      { status: 403, code: "FORBIDDEN" },
    );

    // Authorized principal moving to missing space -> 404 Space not found.
    const missingSpaceId = asSpaceId("spc_definitely_missing");
    const missingErr = await expectInkadeError(
      prepareDocumentUpdateWrite(kernel, owner, article, { spaceId: missingSpaceId }, allSpaces),
      { status: 404, code: "NOT_FOUND" },
    );
    expect(missingErr.message).toContain(`Space "${missingSpaceId}" not found`);

    // Authorized principal moving to archived space -> 409 CONFLICT.
    const archivedErr = await expectInkadeError(
      prepareDocumentUpdateWrite(kernel, owner, article, { spaceId: archivedSpace.id }, allSpaces),
      { status: 409, code: "CONFLICT" },
    );
    expect(archivedErr.message).toContain("archived");

    // Mismatched VerifiedParsedDocument fails closed with INTERNAL_ERROR.
    await expectInkadeError(
      prepareDocumentUpdateWrite(
        kernel,
        owner,
        article,
        {
          contentMarkdown: "intended markdown",
          parsedMarkdown: {
            markdown: "stale markdown",
            parsed: parseDocumentOnce("stale markdown"),
          },
        },
        allSpaces,
      ),
      { code: "INTERNAL_ERROR" },
    );

    // Forged object without private symbol brand is rejected at runtime.
    const forgedGuard = {
      documentId: article.id,
      expectedVersion: article.version,
      properties: undefined,
      sourceMeta: undefined,
      trustTier: article.trustTier,
      targetSpaceId: article.spaceId,
      contentMarkdown: "tampered",
      parsedDocument: parseDocumentOnce("tampered"),
    } as unknown as PreparedDocumentUpdate;
    expect(() => assertPreparedDocumentUpdateBrand(forgedGuard)).toThrow();
    expect(() =>
      assertPreparedDocumentUpdateBrand(null as unknown as PreparedDocumentUpdate),
    ).toThrow();
    expect(() =>
      assertPreparedDocumentUpdateBrand("forged" as unknown as PreparedDocumentUpdate),
    ).toThrow();
    await expectInkadeError(
      updateDocumentOp(
        { kernel, sseHub: harness.instance.sseHub },
        owner,
        article.id,
        { contentMarkdown: "tampered" },
        forgedGuard,
      ),
      { code: "INTERNAL_ERROR" },
    );

    // Valid branded guard passes runtime brand assertion and cannot be replayed against another document, body, tags, or space.
    const validGuard = await prepareDocumentUpdateWrite(
      kernel,
      owner,
      article,
      { contentMarkdown: "safe body", tags: ["allowed"] },
      allSpaces,
    );
    expect(() => assertPreparedDocumentUpdateBrand(validGuard)).not.toThrow();
    await expectInkadeError(
      updateDocumentOp(
        { kernel, sseHub: harness.instance.sseHub },
        owner,
        otherArticle.id,
        { contentMarkdown: "safe body", tags: ["allowed"] },
        validGuard,
      ),
      { code: "INTERNAL_ERROR" },
    );
    await expectInkadeError(
      updateDocumentOp(
        { kernel, sseHub: harness.instance.sseHub },
        owner,
        article.id,
        { contentMarkdown: "swapped body", tags: ["allowed"] },
        validGuard,
      ),
      { code: "INTERNAL_ERROR" },
    );
    await expectInkadeError(
      updateDocumentOp(
        { kernel, sseHub: harness.instance.sseHub },
        owner,
        article.id,
        { contentMarkdown: "safe body", tags: ["allowed", "extra"] },
        validGuard,
      ),
      { code: "INTERNAL_ERROR" },
    );
    await expectInkadeError(
      updateDocumentOp(
        { kernel, sseHub: harness.instance.sseHub },
        owner,
        article.id,
        { contentMarkdown: "safe body", tags: ["allowed"], spaceId: DEFAULT_SPACE_IDS.inbox },
        validGuard,
      ),
      { code: "INTERNAL_ERROR" },
    );
  });

  test("assertOutlineInlineTagsForWrite and prepareTaskCreateIntent enforce contracts", async () => {
    const harness = await createTestApp({ prefix: "inkade-prewrite-outline-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const allSpaces = await harness.instance.kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    const tagLimitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["ok"],
      denyHardDelete: true,
    });

    expect(() =>
      assertOutlineInlineTagsForWrite(
        tagLimitedToken,
        "append",
        { spaceId: DEFAULT_SPACE_IDS.research, tags: ["ok"], trustTier: "agent_authored" },
        allSpaces,
        ["hello #ok"],
      ),
    ).not.toThrow();

    expect(() =>
      assertOutlineInlineTagsForWrite(
        tagLimitedToken,
        "write",
        { spaceId: DEFAULT_SPACE_IDS.research, tags: ["ok"], trustTier: "agent_authored" },
        allSpaces,
        ["hello #blocked"],
      ),
    ).toThrow();

    const intent = await prepareTaskCreateIntent({
      rawText: "Ship Slice 5D #ok",
      referenceDate: "2026-12-22",
      contextDefaults: { tags: ["initial"] },
    });
    expect(intent.title).toContain("Ship Slice 5D");
    expect(intent.fields.tags).toContain("ok");
  });
});
