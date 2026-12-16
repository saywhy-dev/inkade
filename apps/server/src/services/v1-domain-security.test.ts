import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { asSpaceId, asUserId, asWorkspaceId, type TokenScope } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { resolvePrincipalContextFromRequest } from "../auth/principal.ts";
import type { InkadeAuth } from "../auth/better-auth.ts";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../test/harness.ts";
import { renderDocumentBody } from "./context-pack/entity-resolver.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

describe("Wave 1B public Digital Garden saved_view scope enforcement", () => {
  test("spaceId+query and rules-only saved views never expose private, clip, or archived-space documents", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-w1b-garden-" });
    const sdk = createInkadeClient({ baseUrl });

    const publicSpace = await sdk.spaces.create({
      parentId: null,
      name: "Public Field",
      slug: "public-field",
    });
    const privateSpace = await sdk.spaces.create({
      parentId: null,
      name: "Private Vault",
      slug: "private-vault",
    });
    const archivedSpace = await sdk.spaces.create({
      parentId: null,
      name: "Archived Field",
      slug: "archived-field",
    });

    const publicArticle = await sdk.documents.create({
      spaceId: publicSpace.id,
      kind: "article",
      title: "Public Roadmap Article",
      tags: ["public-essay"],
      contentMarkdown: "# Public roadmap",
    });
    const publicClip = await sdk.documents.create({
      spaceId: publicSpace.id,
      kind: "clip",
      title: "Public Roadmap Clip",
      tags: ["public-essay"],
      contentMarkdown: "clip body",
    });
    const privateArticle = await sdk.documents.create({
      spaceId: privateSpace.id,
      kind: "article",
      title: "Private Roadmap Plan",
      tags: ["secret"],
      contentMarkdown: "PRIVATE_CANARY_ROADMAP",
    });
    const archivedArticle = await sdk.documents.create({
      spaceId: archivedSpace.id,
      kind: "article",
      title: "Archived Roadmap Plan",
      tags: ["public-essay"],
      contentMarkdown: "ARCHIVED_CANARY_ROADMAP",
    });
    await sdk.spaces.archive(archivedSpace.id);

    const spaceQueryView = await sdk.savedViews.create({
      name: "Public Roadmap Query",
      displayMode: "table",
      filter: { spaceId: publicSpace.id, query: "roadmap" },
    });
    const spaceQuerySite = await sdk.publicSites.create({
      slug: "public-roadmap-query",
      title: "Public Roadmap Query",
      subtitle: "",
      sourceType: "saved_view",
      sourceId: spaceQueryView.id,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });

    const payloadRes = await fetch(`${baseUrl}/api/v1/public/sites/${spaceQuerySite.slug}`);
    expect(payloadRes.status).toBe(200);
    const payload = (await payloadRes.json()) as {
      readonly documents: readonly { readonly id: string }[];
    };
    expect(payload.documents.map((d) => d.id).sort()).toEqual(
      [publicArticle.id, publicClip.id].sort(),
    );
    expect(payload.documents.some((d) => d.id === privateArticle.id)).toBe(false);
    expect(payload.documents.some((d) => d.id === archivedArticle.id)).toBe(false);

    const privateDocRes = await fetch(
      `${baseUrl}/api/v1/public/sites/${spaceQuerySite.slug}/docs/${privateArticle.slug}`,
    );
    expect(privateDocRes.status).toBe(404);
    const archivedDocRes = await fetch(
      `${baseUrl}/api/v1/public/sites/${spaceQuerySite.slug}/docs/${archivedArticle.slug}`,
    );
    expect(archivedDocRes.status).toBe(404);

    const feedRes = await fetch(`${baseUrl}/site/${spaceQuerySite.slug}/feed.xml`);
    expect(feedRes.status).toBe(200);
    const feedXml = await feedRes.text();
    expect(feedXml).toContain("Public Roadmap Article");
    expect(feedXml).not.toContain("PRIVATE_CANARY_ROADMAP");
    expect(feedXml).not.toContain("ARCHIVED_CANARY_ROADMAP");
    expect(feedXml).not.toContain("Private Roadmap Plan");

    const rulesView = await sdk.savedViews.create({
      name: "Rules Only",
      displayMode: "table",
      filter: {
        rules: [
          { dimId: "kind", operator: "is", values: ["article"] },
          { dimId: "tag", operator: "is", values: ["public-essay"] },
        ],
      },
    });
    const rulesSite = await sdk.publicSites.create({
      slug: "rules-only-view",
      title: "Rules Only View",
      subtitle: "",
      sourceType: "saved_view",
      sourceId: rulesView.id,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });
    const rulesPayloadRes = await fetch(`${baseUrl}/api/v1/public/sites/${rulesSite.slug}`);
    expect(rulesPayloadRes.status).toBe(200);
    const rulesPayload = (await rulesPayloadRes.json()) as {
      readonly documents: readonly { readonly id: string }[];
    };
    expect(rulesPayload.documents.map((d) => d.id)).toEqual([publicArticle.id]);
    expect(rulesPayload.documents.some((d) => d.id === privateArticle.id)).toBe(false);
    expect(rulesPayload.documents.some((d) => d.id === archivedArticle.id)).toBe(false);
    expect(rulesPayload.documents.some((d) => d.id === publicClip.id)).toBe(false);
  });

  test("public share, site attachment, and RSS URLs honor a configured/forwarded basePath", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1b-basepath-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const space = await instance.services.space.createSpace(owner, {
      name: "Base Path Garden",
      slug: "base-path-garden",
    });
    const uploaded = await instance.services.attachment.uploadAttachment(owner, {
      filename: "diagram.png",
      mimeType: "image/png",
      bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]),
    });
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: space.id,
      kind: "article",
      title: "Base Path Doc",
      slug: "base-path-doc",
      contentMarkdown: `# Base Path Doc\n\n![diagram](/api/v1/attachments/${uploaded.attachment.id}/download)\n`,
    });
    const link = await instance.services.share.createShareLink(owner, { documentId: doc.id });
    const shared = await instance.services.share.getPublicShare(link.token, {
      basePath: "/notes",
    });
    expect(shared.document.contentMarkdown).toContain(
      `/notes/api/v1/public/shares/${link.token}/attachments/${uploaded.attachment.id}`,
    );

    const site = await instance.services.publicSite.createPublicSite(owner, {
      slug: "base-path-site",
      title: "Base Path Site",
      subtitle: "",
      sourceType: "space",
      sourceId: space.id,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });
    const detail = await instance.services.publicSite.getPublicSiteDocument(
      site.slug,
      doc.slug,
      { basePath: "/notes" },
    );
    expect(detail.document.contentMarkdown).toContain(
      `/notes/api/v1/public/sites/${site.slug}/docs/${doc.slug}/attachments/${uploaded.attachment.id}`,
    );
    const feedXml = await instance.services.publicSite.generatePublicFeedXml(site.slug, {
      origin: "https://garden.example.com/",
      format: "rss",
      basePath: "/notes",
    });
    expect(feedXml).toContain(`https://garden.example.com/notes/site/${site.slug}`);
    expect(feedXml).toContain(
      `https://garden.example.com/notes/site/${site.slug}/feed.xml`,
    );
  });
});

describe("Wave 1B server domain security hardening", () => {
  test("import preview never dedupe-matches or leaks out-of-scope documents", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-w1b-import-preview-" });
    const sdk = createInkadeClient({ baseUrl });
    const secretSpace = await sdk.spaces.create({
      parentId: null,
      name: "Secret Import Space",
      slug: "secret-import-space",
    });
    const secretDoc = await sdk.documents.create({
      spaceId: secretSpace.id,
      kind: "article",
      title: "Secret Dedupe Target",
      sourceUrl: "https://example.com/secret-source",
      contentMarkdown: "SECRET_DEDUPE_BODY",
    });
    const { rawToken } = await sdk.tokens.create({
      name: "preview-scoped",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: rawToken });
    const markdown = [
      "---",
      "title: Secret Dedupe Target",
      "sourceUrl: https://example.com/secret-source",
      "---",
      "SECRET_DEDUPE_BODY",
    ].join("\n");
    const preview = await scopedSdk.importHub.preview({
      format: "obsidian",
      filename: "probe.md",
      payloadText: markdown,
      conflictPolicy: "overwrite",
    });
    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]?.dedupeMatchedDocId).toBeNull();
    expect(preview.items[0]?.action).toBe("create");
    expect(JSON.stringify(preview)).not.toContain(secretDoc.id);
    expect(instance.kernel).toBeDefined();
  });

  test("calendar external feeds and subscriptions fail closed for restricted admin scopes", async () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Inkade Test//EN",
      "BEGIN:VEVENT",
      "UID:restricted-calendar-event",
      "DTSTAMP:20260501T000000Z",
      "DTSTART:20260504T130000Z",
      "DURATION:PT1H",
      "SUMMARY:External Restricted Calendar Event",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const { instance } = await createTestApp({
      prefix: "inkade-w1b-calendar-",
      inMemory: true,
      calendarResolveDns: () => Promise.resolve(["93.184.216.34"]),
      calendarFetch: () =>
        Promise.resolve(
          new Response(ics, { status: 200, headers: { "Content-Type": "text/calendar" } }),
        ),
    });
    const owner = makeOwnerPrincipal();
    await instance.services.calendar.createSubscription(owner, {
      name: "External Feed",
      url: "https://calendar.example.com/team.ics",
      color: "#0ea5e9",
      enabled: true,
    });
    const query = { start: "2026-05-01", end: "2026-05-10" };
    const ownerOverview = await instance.services.calendar.getScheduleOverview(owner, query);
    expect(ownerOverview.events.map((event) => event.title)).toContain(
      "External Restricted Calendar Event",
    );

    const restrictedScopes: TokenScope[] = [
      {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
        tagAllowlist: ["allowed"],
      },
      {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
        allowedTrustTiers: ["owner_authored"],
      },
      {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
        allowedEntityTypes: ["document"],
      },
    ];
    for (const [index, scope] of restrictedScopes.entries()) {
      const principal = makeScopedPrincipal(scope, { tokenId: `tok_w1b_cal_${index}` });
      const overview = await instance.services.calendar.getScheduleOverview(principal, query);
      expect(overview.events).toEqual([]);
      if (scope.allowedEntityTypes !== undefined) {
        await expectInkadeError(instance.services.calendar.listEvents(principal, query), {
          status: 403,
          code: "FORBIDDEN",
        });
        await expectInkadeError(
          instance.services.calendar.listSubscriptions(principal),
          { status: 403, code: "FORBIDDEN" },
        );
      } else {
        const events = await instance.services.calendar.listEvents(principal, query);
        expect(events).toEqual([]);
      }
    }
  });

  test("comment thread listing and context-pack summary enforce per-comment allowedTrustTiers", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1b-comment-trust-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Comment Trust Doc",
      contentMarkdown: "# Doc",
    });
    const ownerComment = await instance.services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "OWNER_AUTHORED_COMMENT",
    });
    const agentPrincipal = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
      { tokenId: "tok_w1b_comment_agent", tokenName: "comment-agent" },
    );
    const agentComment = await instance.services.entityComment.createComment(agentPrincipal, {
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "AGENT_AUTHORED_COMMENT",
    });
    expect(agentComment.trustTier).toBe("agent_authored");

    const ownerOnlyReader = makeScopedPrincipal(
      {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        allowedTrustTiers: ["owner_authored"],
      },
      { tokenId: "tok_w1b_owner_reader" },
    );
    const threads = await instance.services.entityComment.listCommentThreads(
      ownerOnlyReader,
      "document",
      doc.id,
    );
    expect(threads.map((thread) => thread.root.id)).toEqual([ownerComment.id]);
    expect(threads.flatMap((thread) => thread.replies).map((c) => c.id)).not.toContain(
      agentComment.id,
    );

    const docRecord = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(docRecord).not.toBeNull();
    const allSpaces = await instance.kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    const summaryBody = await renderDocumentBody(
      { kernel: instance.kernel, viewQuery: instance.services.viewQuery },
      ownerOnlyReader,
      docRecord!,
      true,
      allSpaces,
      {
        allowedTrustTiers: [
          "owner_authored",
          "agent_authored",
          "external_clip",
          "collaborator_input",
        ],
      },
    );
    expect(summaryBody).toContain("OWNER_AUTHORED_COMMENT");
    expect(summaryBody).not.toContain("AGENT_AUTHORED_COMMENT");
  });

  test("PDF distillation with ollama rejects DNS-rebinding private resolution unless explicitly allowlisted", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1b-pdf-ssrf-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const companion = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "PDF Companion",
      contentMarkdown: "",
    });
    const uploaded = await instance.services.attachment.uploadAttachment(owner, {
      filename: "paper.pdf",
      mimeType: "application/pdf",
      bytes: buildMinimalPdfBytes("OLLAMA_SSRF_PAGE_TEXT"),
    });
    const asset = await instance.kernel.blob.createDocumentAsset(owner.workspaceId, {
      attachmentId: uploaded.attachment.id,
      companionDocumentId: companion.id,
      assetKind: "pdf",
      pageCount: 1,
      annotations: [],
      extractedPages: [{ page: 1, text: "OLLAMA_SSRF_PAGE_TEXT" }],
    });
    await instance.kernel.workspaceAuth.upsertAiSettings(owner.workspaceId, {
      enabled: true,
      provider: "ollama",
      baseUrl: "http://rebind.example:11434",
      model: "llama3",
    });
    let fetchCalls = 0;
    instance.services.pdf.setTestTransport({
      resolveDns: () => Promise.resolve(["127.0.0.1"]),
      fetchFn: () => {
        fetchCalls += 1;
        return Promise.reject(new Error("SSRF fetch must not run"));
      },
      allowLocalForTest: false,
    });
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    let result: Awaited<ReturnType<typeof instance.services.pdf.distillPage>>;
    try {
      result = await instance.services.pdf.distillPage(owner, asset.id, { page: 1 });
    } finally {
      warnSpy.mockRestore();
    }
    expect(result.usedFallback).toBe(true);
    expect(result.summaryMarkdown).toContain("OLLAMA_SSRF_PAGE_TEXT");
    expect(fetchCalls).toBe(0);
  });

  test("bootstrap setupOwner is atomic under concurrency and authenticated requests never auto-claim the default workspace", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-w1b-bootstrap-",
      localAutoAuth: false,
    });
    const setupOne = () =>
      fetch(`${baseUrl}/api/v1/bootstrap/setup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Owner One",
          email: "owner-one@example.com",
          password: "strong-owner-password-111",
        }),
      });
    const setupTwo = () =>
      fetch(`${baseUrl}/api/v1/bootstrap/setup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Owner Two",
          email: "owner-two@example.com",
          password: "strong-owner-password-222",
        }),
      });
    const [first, second] = await Promise.all([setupOne(), setupTwo()]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const usersRow = instance.sqlite
      .query("SELECT COUNT(*) AS count FROM users")
      .get() as { readonly count: number };
    expect(usersRow.count).toBe(1);
    const workspacesWithOwner = instance.sqlite
      .query("SELECT COUNT(*) AS count FROM workspaces WHERE owner_user_id != 'usr_local_owner'")
      .get() as { readonly count: number };
    expect(workspacesWithOwner.count).toBe(1);

    const attackerId = asUserId("usr_arbitrary_claim_attempt");
    const fakeAuth = {
      api: {
        getSession: () =>
          Promise.resolve({
            user: { id: attackerId, name: "Arbitrary User", email: "arbitrary@example.com" },
            session: { id: "ses_arbitrary_claim" },
          }),
      },
    } as unknown as InkadeAuth;
    const workspaceBefore = await instance.kernel.workspaceAuth.getWorkspaceById(
      asWorkspaceId(DEFAULT_WORKSPACE_ID),
    );
    let claimRejected = false;
    try {
      await resolvePrincipalContextFromRequest(new Request("http://localhost/api/v1/whoami"), {
        kernel: instance.kernel,
        auth: fakeAuth,
        defaultWorkspaceId: asWorkspaceId(DEFAULT_WORKSPACE_ID),
        localAutoAuth: false,
      });
    } catch {
      claimRejected = true;
    }
    expect(claimRejected).toBe(true);
    const workspaceAfter = await instance.kernel.workspaceAuth.getWorkspaceById(
      asWorkspaceId(DEFAULT_WORKSPACE_ID),
    );
    expect(workspaceAfter?.ownerUserId).toBe(workspaceBefore?.ownerUserId);
    expect(workspaceAfter?.ownerUserId).not.toBe(attackerId);
    expect(
      await instance.kernel.workspaceAuth.getWorkspaceMembership(
        asWorkspaceId(DEFAULT_WORKSPACE_ID),
        attackerId,
      ),
    ).toBeNull();
  });

  test("tag replace/detach enforce per-tag tagAllowlist", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1b-tag-allowlist-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Tag Allowlist Doc",
      contentMarkdown: "body",
      tags: ["allowed", "secret"],
    });
    const restricted = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        tagAllowlist: ["allowed"],
        denyHardDelete: true,
      },
      { tokenId: "tok_w1b_tag_allow" },
    );
    await expectInkadeError(
      instance.services.tag.detachTag(restricted, {
        entityType: "document",
        entityId: doc.id,
        tagKey: "secret",
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    const afterDetachAttempt = await instance.kernel.object.listTagsForEntity(
      owner.workspaceId,
      "document",
      doc.id,
    );
    expect(afterDetachAttempt).toContain("secret");

    await expectInkadeError(
      instance.services.tag.replaceEntityTags(restricted, "document", doc.id, [
        "allowed",
        "secret",
      ]),
      { status: 403, code: "FORBIDDEN" },
    );
    const afterReplaceAttempt = await instance.kernel.object.listTagsForEntity(
      owner.workspaceId,
      "document",
      doc.id,
    );
    expect([...afterReplaceAttempt].sort()).toEqual(["allowed", "secret"]);
  });
});
