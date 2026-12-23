import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { asDocumentId, asTaskId, type SavedView } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  buildPublicWikilinkKeySet,
  excerptMayLeakPrivateKey,
  normalizeWikilinkLookupCandidates,
  sanitizePublicWikilinksInText,
} from "../public-view-renderer.ts";
import { cleanupAllTestServers, startTestServer } from "../../test/harness.ts";

afterEach(cleanupAllTestServers);

describe("S5.3 public boundary adversarial invariants (W13-W15)", () => {
  test("never leaks private, trashed, or system document titles via wikilink, excerpt, outline, backlink, embedded view, RSS/Atom feed, or ZIP export", async () => {
    const { baseUrl, instance } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const privateTitle = "Confidential Board Compensation 2027";
    const trashedTitle = "Scrapped Layoff Memo Draft";
    const systemTitle = "Internal System Audit Index";

    const privateDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: privateTitle,
      tags: ["confidential"],
      contentMarkdown: "Private payload referencing [[Public Handbook]].",
    });

    const trashedDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: trashedTitle,
      contentMarkdown: "Trashed payload referencing [[Public Handbook]].",
    });

    const systemDoc = await instance.kernel.proseTree.createDocument(
      privateDoc.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: systemTitle,
        contentMarkdown: "System payload referencing [[Public Handbook]].",
      },
      { actorType: "system", visibility: "system_hidden" },
    );

    const publicPeer = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Peer Guide",
      tags: ["public"],
      contentMarkdown: "Peer guide linking back to [[Public Handbook]].",
    });

    const publicOutline = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Public Outline Map",
      tags: ["public"],
    });
    await adminSdk.outlineNodes.create({
      documentId: publicOutline.id,
      parentNodeId: null,
      contentMarkdown: `See [[${privateTitle}]] and [[${privateTitle}|our internal plan]] and [[${trashedTitle}]] and [[ade:bind_secret:cursor|ADE Summary]].`,
      noteMarkdown: `Private note ref [[${systemTitle}]].`,
    });

    const publicDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Handbook",
      tags: ["public"],
      contentMarkdown: [
        `Intro referencing [[${privateTitle}]] right at the start.`,
        "",
        `Alias link [[${privateTitle}|safe alias text]].`,
        `Slug link [[${privateDoc.slug}]].`,
        `Id link [[${privateDoc.id}]].`,
        `Trashed ref [[${trashedTitle}]].`,
        `System ref [[${systemTitle}]].`,
        `ADE ref [[ade:bind_xyz:codex|external context]].`,
        `Public peer link [[Public Peer Guide]].`,
        `Unresolved plain concept [[Open Knowledge Graph]].`,
        "",
        "```inkade-view",
        '{"mode":"table"}',
        "```",
      ].join("\n"),
    });

    // Explicit backlink edges from private/trashed/publicPeer docs -> publicDoc (trash AFTER linking)
    for (const srcId of [privateDoc.id, trashedDoc.id, publicPeer.id]) {
      await adminSdk.links.create({
        srcType: "document",
        srcId,
        dstType: "document",
        dstId: publicDoc.id,
        relationKind: "wikilink",
      });
    }
    await adminSdk.documents.delete(trashedDoc.id);
    // Insert system backlink edge directly to verify read-side defense-in-depth
    await instance.kernel.object.createLink(privateDoc.workspaceId, {
      srcType: "document",
      srcId: systemDoc.id,
      srcSpaceId: DEFAULT_SPACE_IDS.research,
      dstType: "document",
      dstId: publicDoc.id,
      dstSpaceId: DEFAULT_SPACE_IDS.research,
      relationKind: "wikilink",
    });

    // Bind a real attachment to publicDoc so preview reports attachmentCount >= 1
    const uploadRes = await adminSdk.attachments.upload({
      filename: "public-diagram.txt",
      mimeType: "text/plain",
      data: new TextEncoder().encode("diagram-content"),
      documentId: publicDoc.id,
    });
    const attachedBlobId = uploadRes.attachment.id;

    // 1) Read-only publish scope preview before creating site
    const preview = await instance.services.publicSite.previewPublicSiteScope(
      {
        kind: "user",
        workspaceId: privateDoc.workspaceId,
        userId: "usr_owner" as import("@inkade/core").UserId,
        workspaceRole: "owner",
        actorType: "human",
        actorId: "usr_owner" as import("@inkade/core").UserId,
        scope: {
          permission: "admin",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: false,
          allowGovernanceMutation: true,
        },
      },
      { sourceType: "space", sourceId: DEFAULT_SPACE_IDS.research },
    );
    expect(preview.isDynamicRule).toBe(true);
    expect(preview.documents.some((d) => d.id === publicDoc.id)).toBe(true);
    expect(preview.documents.some((d) => d.id === publicPeer.id)).toBe(true);
    expect(preview.documents.some((d) => d.id === publicOutline.id)).toBe(true);
    expect(preview.documentCount).toBe(preview.documents.length);
    expect(preview.attachmentCount).toBe(1);
    expect(preview.warnings).toContain("dynamic_source_auto_publishes_future_matches");
    expect(preview.documents.some((d) => d.title === privateTitle)).toBe(false);
    expect(preview.documents.some((d) => d.title === trashedTitle)).toBe(false);
    expect(preview.documents.some((d) => d.title === systemTitle)).toBe(false);

    // 2) Publish garden
    const site = await adminSdk.publicSites.create({
      slug: "strict-garden",
      title: "Strict Public Garden",
      subtitle: "Zero leak test",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });

    const assertNoPrivateLeak = (text: string): void => {
      expect(text).not.toContain(privateTitle);
      expect(text).not.toContain(privateDoc.slug);
      expect(text).not.toContain(privateDoc.id);
      expect(text).not.toContain(trashedTitle);
      expect(text).not.toContain(systemTitle);
      expect(text).not.toContain("ade:bind_");
    };

    // Index payload
    const siteRes = await fetch(`${baseUrl}/api/v1/public/sites/strict-garden`);
    expect(siteRes.status).toBe(200);
    assertNoPrivateLeak(await siteRes.text());

    // Article detail payload
    const docRes = await fetch(
      `${baseUrl}/api/v1/public/sites/strict-garden/docs/${publicDoc.slug}`,
    );
    expect(docRes.status).toBe(200);
    const docText = await docRes.text();
    assertNoPrivateLeak(docText);
    const docJson = JSON.parse(docText) as {
      document: {
        contentMarkdown: string;
        backlinks: Array<{ id: string; title: string }>;
        embeddedViews?: Record<string, { documents: Array<{ id: string; title: string }> }>;
      };
    };
    expect(docJson.document.contentMarkdown).toContain("safe alias text");
    expect(docJson.document.contentMarkdown).toContain("external context");
    expect(docJson.document.contentMarkdown).toContain("[[Public Peer Guide]]");
    expect(docJson.document.contentMarkdown).toContain("Open Knowledge Graph");
    expect(docJson.document.contentMarkdown).not.toContain("[[Open Knowledge Graph]]");
    expect(docJson.document.backlinks.map((b) => b.id)).toEqual([publicPeer.id]);
    const embeddedDocs = Object.values(docJson.document.embeddedViews ?? {})[0]?.documents ?? [];
    expect(embeddedDocs.some((d) => d.id === privateDoc.id)).toBe(false);

    // Outline detail payload (checks node content, notes & internal ID scrubbing)
    const outlineRes = await fetch(
      `${baseUrl}/api/v1/public/sites/strict-garden/docs/${publicOutline.slug}`,
    );
    expect(outlineRes.status).toBe(200);
    const outlineText = await outlineRes.text();
    assertNoPrivateLeak(outlineText);
    const outlineJson = JSON.parse(outlineText) as {
      document: {
        outlineNodes?: Array<{
          contentMarkdown: string;
          sourceBindingId: string | null;
          authorId: string | null;
          mirrorOfNodeId: string | null;
          rolledOverToDocId: string | null;
        }>;
      };
    };
    expect(outlineJson.document.outlineNodes?.[0]?.contentMarkdown).toContain("our internal plan");
    expect(outlineJson.document.outlineNodes?.[0]?.contentMarkdown).toContain("ADE Summary");
    expect(outlineJson.document.outlineNodes?.[0]?.sourceBindingId).toBeNull();
    expect(outlineJson.document.outlineNodes?.[0]?.authorId).toBeNull();

    // RSS & Atom feeds
    const rssRes = await fetch(`${baseUrl}/site/strict-garden/feed.xml`);
    expect(rssRes.status).toBe(200);
    assertNoPrivateLeak(await rssRes.text());

    const atomRes = await fetch(`${baseUrl}/site/strict-garden/feed.xml?format=atom`);
    expect(atomRes.status).toBe(200);
    assertNoPrivateLeak(await atomRes.text());

    // Static ZIP export
    const zipBytes = await adminSdk.publicSites.exportZip(site.id);
    const archive = unzipSync(zipBytes);
    for (const [, bytes] of Object.entries(archive)) {
      assertNoPrivateLeak(strFromU8(bytes));
    }

    // Attachment works while live
    const attLiveRes = await fetch(
      `${baseUrl}/api/v1/public/sites/strict-garden/docs/${publicDoc.slug}/attachments/${attachedBlobId}`,
    );
    expect(attLiveRes.status).toBe(200);

    // 3) Pausing site invalidates JSON, doc, feed, and attachment immediately
    await adminSdk.publicSites.update(site.id, { enabled: false });
    expect((await fetch(`${baseUrl}/api/v1/public/sites/strict-garden`)).status).toBe(404);
    expect(
      (await fetch(`${baseUrl}/api/v1/public/sites/strict-garden/docs/${publicDoc.slug}`)).status,
    ).toBe(404);
    expect((await fetch(`${baseUrl}/site/strict-garden/feed.xml`)).status).toBe(404);
    expect(
      (
        await fetch(
          `${baseUrl}/api/v1/public/sites/strict-garden/docs/${publicDoc.slug}/attachments/${attachedBlobId}`,
        )
      ).status,
    ).toBe(404);

    // 4) SavedView filter tightening invalidates selection cache immediately (no stale doc!)
    const dynamicView = await adminSdk.savedViews.create({
      name: "Dynamic Filter View",
      displayMode: "table",
      filter: { tag: "public" },
    });
    const viewSite = await adminSdk.publicSites.create({
      slug: "dynamic-view-site",
      title: "Dynamic View Site",
      subtitle: "",
      sourceType: "saved_view",
      sourceId: dynamicView.id,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });
    const beforeTighten = (await fetch(`${baseUrl}/api/v1/public/sites/dynamic-view-site`)).json() as Promise<{
      documents: Array<{ id: string }>;
    }>;
    expect((await beforeTighten).documents.some((d) => d.id === publicPeer.id)).toBe(true);

    // Tighten saved view filter so it matches NO documents
    await adminSdk.savedViews.update(dynamicView.id, {
      filter: { tag: "nonexistent-strict-tag" },
    });
    const afterTighten = (await fetch(`${baseUrl}/api/v1/public/sites/dynamic-view-site`)).json() as Promise<{
      documents: Array<{ id: string }>;
    }>;
    expect((await afterTighten).documents).toHaveLength(0);
    expect(
      (await fetch(`${baseUrl}/api/v1/public/sites/dynamic-view-site/docs/${publicPeer.slug}`)).status,
    ).toBe(404);

    await adminSdk.publicSites.delete(viewSite.id);
    await adminSdk.publicSites.delete(site.id);
  });

  test("revoked share link immediately returns 404 and share-links routes set Cache-Control: no-store", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Shareable Brief",
      contentMarkdown: "Public brief text.",
    });

    const listRes = await fetch(`${baseUrl}/api/v1/share-links`);
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("no-store");

    const link = await adminSdk.shareLinks.create({ documentId: doc.id });
    const liveRes = await fetch(`${baseUrl}/api/v1/public/shares/${link.token}`);
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("cache-control")).toContain("no-store");

    await adminSdk.shareLinks.revoke(link.id);
    const revokedRes = await fetch(`${baseUrl}/api/v1/public/shares/${link.token}`);
    expect(revokedRes.status).toBe(404);
    expect(revokedRes.headers.get("cache-control")).toContain("no-store");

    const expiredLink = await adminSdk.shareLinks.create({
      documentId: doc.id,
      expiresAt: "2020-01-01T00:00:00.000Z",
    });
    const expiredRes = await fetch(`${baseUrl}/api/v1/public/shares/${expiredLink.token}`);
    expect(expiredRes.status).toBe(404);
    expect(expiredRes.headers.get("cache-control")).toContain("no-store");

    const att = await adminSdk.attachments.upload({
      filename: "share-no-store.txt",
      mimeType: "text/plain",
      data: new TextEncoder().encode("secret-once-revoked"),
      documentId: doc.id,
    });
    const liveAttDoc = await adminSdk.documents.update(doc.id, {
      contentMarkdown: `Public brief with [file](/api/v1/attachments/${att.attachment.id}/download).`,
    });
    const attLink = await adminSdk.shareLinks.create({ documentId: liveAttDoc.id });
    const liveAttRes = await fetch(
      `${baseUrl}/api/v1/public/shares/${attLink.token}/attachments/${att.attachment.id}`,
    );
    expect(liveAttRes.status).toBe(200);
    expect(liveAttRes.headers.get("cache-control")).toContain("no-store");

    await adminSdk.shareLinks.revoke(attLink.id);
    const revokedAttRes = await fetch(
      `${baseUrl}/api/v1/public/shares/${attLink.token}/attachments/${att.attachment.id}`,
    );
    expect(revokedAttRes.status).toBe(404);
    expect(revokedAttRes.headers.get("cache-control")).toContain("no-store");
  });

  test("single-document public share embedded inkade-view scrubs private titles, ade refs, and short CJK truncations", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const privateDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Confidential Board Compensation 2027",
      contentMarkdown: "Internal compensation table.",
    });
    const shortCjkPrivate = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "私有机",
      contentMarkdown: "中文短标题机密。",
    });

    const embeddedSharedDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Shared Target With Private Refs",
      tags: ["shared-target"],
      contentMarkdown:
        "Summary referencing [[Confidential Board Compensation 2027]] and [[ade:thr_embed_777]] and [[私有机]].",
    });
    await adminSdk.shareLinks.create({ documentId: embeddedSharedDoc.id });

    const hostDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Host Shared Index",
      contentMarkdown: [
        "Overview",
        "",
        "```inkade-view",
        '{"mode":"table","tag":"shared-target"}',
        "```",
      ].join("\n"),
    });
    const hostShare = await adminSdk.shareLinks.create({ documentId: hostDoc.id });

    const res = await fetch(`${baseUrl}/api/v1/public/shares/${hostShare.token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const raw = await res.text();
    expect(raw).not.toContain("Confidential Board Compensation 2027");
    expect(raw).not.toContain("ade:thr_embed_777");
    expect(raw).not.toContain("私有机");
    expect(raw).not.toContain(privateDoc.id);
    expect(raw).not.toContain(shortCjkPrivate.id);

    const parsed = JSON.parse(raw) as {
      embeddedViews?: Record<string, { documents: Array<{ id: string; excerpt: string }> }>;
    };
    const docs = Object.values(parsed.embeddedViews ?? {})[0]?.documents ?? [];
    expect(docs.some((d) => d.id === embeddedSharedDoc.id)).toBe(true);
    for (const item of docs) {
      expect(item.excerpt).not.toContain("Confidential Board Compensation 2027");
      expect(item.excerpt).not.toContain("ade:");
      expect(item.excerpt).not.toContain("私有机");
    }

    // Seat2 P2 unit guard: 3-char CJK private title truncated to 2 chars before `…` is flagged
    const keySet = buildPublicWikilinkKeySet(
      [],
      [
        {
          id: shortCjkPrivate.id,
          slug: shortCjkPrivate.slug,
          title: "私有机",
          excerpt: "",
          dailyDate: null,
        },
      ],
    );
    expect(excerptMayLeakPrivateKey("摘要内容包含私有…", keySet)).toBe(true);
    expect(excerptMayLeakPrivateKey("完全无关的公开摘要…", keySet)).toBe(false);
  });

  test("POST /api/v1/public-sites/preview evaluates canonical saved-view filter.rules and enforces admin scope", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const matched = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Canonical Rule Match",
      tags: ["garden-rule"],
      contentMarkdown: "Matched via canonical rules.",
    });
    await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Canonical Rule Miss",
      tags: ["other-tag"],
      contentMarkdown: "Should not match.",
    });
    const ruleView = await adminSdk.savedViews.create({
      targetEntityType: "document",
      name: "Canonical Tag View",
      filter: {
        rules: [{ dimId: "tag", operator: "is_any_of", values: ["garden-rule"] }],
      },
    });

    const preview = await adminSdk.publicSites.preview({
      sourceType: "saved_view",
      sourceId: ruleView.id,
    });
    expect(preview.isDynamicRule).toBe(true);
    expect(preview.documentCount).toBe(1);
    expect(preview.documents.map((d) => d.id)).toEqual([matched.id]);
    expect(preview.warnings).toContain("dynamic_source_auto_publishes_future_matches");

    const restricted = await adminSdk.tokens.create({
      name: "preview-denied",
      scope: { permission: "read", spaceIds: [DEFAULT_SPACE_IDS.research] },
    });
    const restrictedRes = await fetch(`${baseUrl}/api/v1/public-sites/preview`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${restricted.rawToken}`,
      },
      body: JSON.stringify({ sourceType: "saved_view", sourceId: ruleView.id }),
    });
    expect(restrictedRes.status).toBe(403);
  });

  test("L1-P1-1 normalizes wikilink lookup candidates and fails closed on private paths, markdown suffixes, and document IDs", () => {
    expect(normalizeWikilinkLookupCandidates("Folder\\Sub/Private Title.MD")).toEqual([
      "folder\\sub/private title.md",
      "folder/sub/private title.md",
      "folder/sub/private title",
      "private title",
    ]);

    const publicDoc = {
      id: asDocumentId("doc_public_handbook"),
      slug: "public-handbook",
      title: "Public Handbook",
      excerpt: "",
      dailyDate: null,
    };
    const privateDoc = {
      id: asDocumentId("doc_private_secret"),
      slug: "private-slug",
      title: "Private Title",
      excerpt: "",
      dailyDate: null,
    };
    const keySet = buildPublicWikilinkKeySet([publicDoc], [publicDoc, privateDoc]);

    const sanitized = sanitizePublicWikilinksInText(
      [
        "[[Folder/Private Title]]",
        "[[Private Title.md]]",
        "[[sub/private-slug.md#sec]]",
        "[[Folder/Private Title|Safe Alias]]",
        "[[Unresolved/Path.md]]",
        "[[doc_secret_123]]",
        "[[Open Knowledge Graph]]",
        "[[Public Handbook]]",
        "[[Public Handbook#Intro]]",
      ].join("\n"),
      keySet,
      { preservePublicWikilink: false },
    );
    expect(sanitized.split("\n")).toEqual([
      "",
      "",
      "",
      "Safe Alias",
      "",
      "",
      "Open Knowledge Graph",
      "Public Handbook",
      "Public Handbook#Intro",
    ]);
    expect(excerptMayLeakPrivateKey("Truncated excerpt with doc_secret_123…", keySet)).toBe(true);
    expect(excerptMayLeakPrivateKey("Truncated excerpt with notes/leak.md…", keySet)).toBe(true);
    expect(excerptMayLeakPrivateKey("Unrelated public summary…", keySet)).toBe(false);
  });

  test("L1-P1-1 public site, share, RSS, and excerpts never leak private path, markdown-suffix, or doc-id wikilinks", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const privateTitle = "Private Title";
    const privateDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: privateTitle,
      contentMarkdown: "Private inbox payload.",
    });
    const publicDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Boundary Target Article",
      tags: ["public-boundary"],
      contentMarkdown: [
        `[[Folder/${privateTitle}]]`,
        `[[${privateTitle}.md]]`,
        `[[sub/${privateDoc.slug}.md#sec]]`,
        `[[Folder/${privateTitle}|Safe Alias]]`,
        "[[Unresolved/Path.md]]",
        "[[doc_secret_123]]",
        "[[Open Knowledge Graph]]",
      ].join("\n\n"),
    });

    await adminSdk.publicSites.create({
      slug: "wikilink-boundary-garden",
      title: "Wikilink Boundary Garden",
      subtitle: "",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });
    const shareLink = await adminSdk.shareLinks.create({ documentId: publicDoc.id });

    const indexText = await (
      await fetch(`${baseUrl}/api/v1/public/sites/wikilink-boundary-garden`)
    ).text();
    const docText = await (
      await fetch(
        `${baseUrl}/api/v1/public/sites/wikilink-boundary-garden/docs/${publicDoc.slug}`,
      )
    ).text();
    const feedText = await (
      await fetch(`${baseUrl}/site/wikilink-boundary-garden/feed.xml`)
    ).text();
    const shareText = await (
      await fetch(`${baseUrl}/api/v1/public/shares/${shareLink.token}`)
    ).text();

    const assertNoLeak = (text: string): void => {
      expect(text).not.toContain(privateTitle);
      expect(text).not.toContain(privateDoc.slug);
      expect(text).not.toContain(privateDoc.id);
      expect(text).not.toContain("Folder/");
      expect(text).not.toContain("sub/");
      expect(text).not.toContain("Unresolved/Path");
      expect(text).not.toContain("doc_secret_123");
    };
    for (const text of [indexText, docText, feedText, shareText]) {
      assertNoLeak(text);
    }

    expect(indexText).toContain("Boundary Target Article");
    for (const text of [docText, shareText]) {
      expect(text).toContain("Safe Alias");
      expect(text).toContain("Open Knowledge Graph");
      expect(text).not.toContain("[[");
    }
    expect(feedText).toContain("Open Knowledge Graph");
  });

  test("EXT-9 public site outline nodes strip embeddedEntity and internal binding fields", async () => {
    const { baseUrl, instance } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const outlineDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Public Embed Outline",
      tags: ["public-outline"],
    });
    const secretTaskId = asTaskId("tsk_secret_1");
    await instance.kernel.work.createTask(
      outlineDoc.workspaceId,
      { spaceId: DEFAULT_SPACE_IDS.research, title: "Secret Embedded Task" },
      { id: secretTaskId },
    );
    await adminSdk.outlineNodes.create({
      documentId: outlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "Public outline bullet [[Open Knowledge Graph]]",
      noteMarkdown: "Public outline note",
      embeddedEntity: { entityType: "task", entityId: secretTaskId },
    });

    await adminSdk.publicSites.create({
      slug: "embed-boundary-garden",
      title: "Embed Boundary Garden",
      subtitle: "",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });

    const res = await fetch(
      `${baseUrl}/api/v1/public/sites/embed-boundary-garden/docs/${outlineDoc.slug}`,
    );
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain("tsk_secret_1");
    const parsed = JSON.parse(raw) as {
      document: {
        outlineNodes?: Array<{
          contentMarkdown: string;
          embeddedEntity: unknown;
          mirrorOfNodeId: unknown;
          rolledOverToDocId: unknown;
          authorId: unknown;
          sourceBindingId: unknown;
        }>;
      };
    };
    const node = parsed.document.outlineNodes?.[0];
    expect(node).toBeDefined();
    expect(node?.contentMarkdown).toContain("Open Knowledge Graph");
    expect(node?.embeddedEntity).toBeNull();
    expect(node?.mirrorOfNodeId).toBeNull();
    expect(node?.rolledOverToDocId).toBeNull();
    expect(node?.authorId).toBeNull();
    expect(node?.sourceBindingId).toBeNull();

    const indexText = await (
      await fetch(`${baseUrl}/api/v1/public/sites/embed-boundary-garden`)
    ).text();
    expect(indexText).not.toContain("tsk_secret_1");
  });

  test("L1-P2-5 malformed saved-view rules with empty or missing values fail closed and publish nothing", async () => {
    const { baseUrl, instance } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const privateDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Private Inbox Saved View Secret",
      contentMarkdown: "PRIVATE_SAVED_VIEW_CANARY",
    });
    const view = await adminSdk.savedViews.create({
      name: "Malformed Rule View",
      displayMode: "table",
      filter: { tag: "public" },
    });
    const malformedFilters = [
      { rules: [{ dimId: "space", operator: "is_any_of", values: [] }] },
      { rules: [{ dimId: "space", operator: "is_any_of" }] },
    ];
    let currentView: SavedView = view;
    const savedViewSpy = spyOn(instance.kernel.object, "getSavedViewById").mockImplementation(
      (_workspaceId, viewId) => Promise.resolve(viewId === view.id ? currentView : null),
    );

    try {
      for (const [index, filter] of malformedFilters.entries()) {
        currentView = JSON.parse(
          JSON.stringify({
            ...view,
            filter,
            updatedAt: `2026-01-01T00:00:0${index}.000Z`,
          }),
        ) as SavedView;
        const site = await adminSdk.publicSites.create({
          slug: `malformed-rule-site-${index}`,
          title: `Malformed Rule Site ${index}`,
          subtitle: "",
          sourceType: "saved_view",
          sourceId: view.id,
          exposedFields: [],
          enableRss: true,
          enabled: true,
        });

        const res = await fetch(`${baseUrl}/api/v1/public/sites/${site.slug}`);
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).not.toContain(privateDoc.id);
        expect(text).not.toContain("PRIVATE_SAVED_VIEW_CANARY");
        const payload = JSON.parse(text) as { documents: Array<{ id: string }> };
        expect(payload.documents).toEqual([]);
        const docRes = await fetch(
          `${baseUrl}/api/v1/public/sites/${site.slug}/docs/${privateDoc.slug}`,
        );
        expect(docRes.status).toBe(404);
      }
    } finally {
      savedViewSpy.mockRestore();
    }
  });

  test("EXT-24: malformed saved_view filter_json fails closed for public sites instead of publishing all documents", async () => {
    const { baseUrl, instance } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });
    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public View Doc",
      tags: ["public-view"],
      contentMarkdown: "body",
    });
    const view = await adminSdk.savedViews.create({
      name: "Broken Filter View",
      filter: { tag: "public-view" },
    });
    await adminSdk.publicSites.create({
      slug: "broken-filter-site",
      title: "Broken Filter Site",
      subtitle: "",
      sourceType: "saved_view",
      sourceId: view.id,
      exposedFields: [],
      enableRss: false,
      enabled: true,
    });
    const before = (await (await fetch(`${baseUrl}/api/v1/public/sites/broken-filter-site`)).json()) as {
      documents: Array<{ id: string }>;
    };
    expect(before.documents.some((item) => item.id === doc.id)).toBe(true);

    instance.kernel.sqlite
      .query("UPDATE saved_views SET filter_json = ? WHERE id = ?")
      .run("{\"rules\":\"not-an-array\"", view.id);
    const stored = await instance.kernel.object.getSavedViewById(doc.workspaceId, view.id);
    expect(stored?.filter.rules?.length).toBe(1);
    const afterRes = await fetch(`${baseUrl}/api/v1/public/sites/broken-filter-site`);
    expect(afterRes.status).toBe(200);
    const afterBody = (await afterRes.json()) as { documents: Array<{ id: string }> };
    expect(afterBody.documents).toEqual([]);
  });

  test("public site and share wikilink key sets cache/invalidate with document changes and avoid full summary scans on warm reads", async () => {
    const { baseUrl, instance } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });
    const publicA = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Cached Public A",
      tags: ["cached-public"],
      contentMarkdown: "See [[Later Secret]] here.",
    });
    const publicB = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Cached Public B",
      tags: ["cached-public"],
      contentMarkdown: "Second doc body.",
    });
    await adminSdk.publicSites.create({
      slug: "cached-key-site",
      title: "Cached Key Site",
      subtitle: "",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      exposedFields: [],
      enableRss: false,
      enabled: true,
    });
    const share = await adminSdk.shareLinks.create({ documentId: publicA.id });

    const originalList = instance.kernel.proseTree.listDocumentSummaries.bind(
      instance.kernel.proseTree,
    );
    const calls: Array<{ readonly limit?: number | null | undefined }> = [];
    instance.kernel.proseTree.listDocumentSummaries = (ws, opts) => {
      calls.push({ limit: opts?.limit });
      return originalList(ws, opts);
    };
    try {
      const firstDocA = (await (
        await fetch(`${baseUrl}/api/v1/public/sites/cached-key-site/docs/${publicA.slug}`)
      ).json()) as { document: { contentMarkdown: string } };
      expect(firstDocA.document.contentMarkdown).toContain("Later Secret");

      calls.length = 0;
      const docB = await fetch(
        `${baseUrl}/api/v1/public/sites/cached-key-site/docs/${publicB.slug}`,
      );
      expect(docB.status).toBe(200);
      expect(calls.filter((call) => call.limit === null)).toHaveLength(0);

      const firstShare = await instance.services.share.getPublicShare(share.token);
      expect(firstShare.document.contentMarkdown).toContain("Later Secret");
      calls.length = 0;
      const secondShare = await instance.services.share.getPublicShare(share.token);
      expect(secondShare.document.contentMarkdown).toContain("Later Secret");
      expect(calls.every((call) => call.limit === 50)).toBe(true);

      await adminSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "Later Secret",
        contentMarkdown: "private body",
      });

      const afterPrivateDoc = (await (
        await fetch(`${baseUrl}/api/v1/public/sites/cached-key-site/docs/${publicA.slug}`)
      ).json()) as { document: { contentMarkdown: string } };
      expect(afterPrivateDoc.document.contentMarkdown).not.toContain("Later Secret");
      const shareAfter = await instance.services.share.getPublicShare(share.token);
      expect(shareAfter.document.contentMarkdown).not.toContain("Later Secret");
    } finally {
      instance.kernel.proseTree.listDocumentSummaries = originalList;
    }
  });

  test("EXT-28 public site, share, RSS, and excerpts never leak nested-bracket aliases or HTML-block wikilinks", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const privateTitle = "Secret Plan";
    const secondPrivateTitle = "Hidden Second Doc";
    await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: privateTitle,
      contentMarkdown: "PRIVATE_EXT28_BODY",
    });
    await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: secondPrivateTitle,
      contentMarkdown: "PRIVATE_EXT28_SECOND",
    });
    await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Doc",
      contentMarkdown: "Safe public destination.",
    });
    const hostDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "EXT28 Public Host",
      contentMarkdown: [
        `[[${privateTitle}|see [note]]]`,
        `[[${privateTitle}|[[Public Doc]]]]`,
        `[[${privateTitle}|[[${secondPrivateTitle}]]]]`,
        `<p>[[${privateTitle}]]</p>`,
        `<!-- [[${privateTitle}]] -->`,
        "[[Open Knowledge Graph]]",
      ].join("\n\n"),
    });

    await adminSdk.publicSites.create({
      slug: "ext28-garden",
      title: "EXT28 Garden",
      subtitle: "",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });
    const shareLink = await adminSdk.shareLinks.create({ documentId: hostDoc.id });

    const siteText = await (await fetch(`${baseUrl}/api/v1/public/sites/ext28-garden`)).text();
    const docText = await (
      await fetch(`${baseUrl}/api/v1/public/sites/ext28-garden/docs/${hostDoc.slug}`)
    ).text();
    const feedText = await (await fetch(`${baseUrl}/site/ext28-garden/feed.xml`)).text();
    const shareText = await (await fetch(`${baseUrl}/api/v1/public/shares/${shareLink.token}`)).text();

    for (const payload of [siteText, docText, feedText]) {
      expect(payload).not.toContain(privateTitle);
      expect(payload).not.toContain(secondPrivateTitle);
      expect(payload).toContain("Open Knowledge Graph");
      expect(payload).toContain("Public Doc");
      expect(payload).toContain("see [note]");
    }
    expect(shareText).not.toContain(privateTitle);
    expect(shareText).not.toContain(secondPrivateTitle);
    expect(shareText).not.toContain("Public Doc");
    expect(shareText).toContain("Open Knowledge Graph");
    expect(shareText).toContain("see [note]");
    const shareJson = JSON.parse(shareText) as {
      document: { contentMarkdown: string; excerpt: string };
    };
    expect(shareJson.document.excerpt).not.toContain(privateTitle);
    expect(shareJson.document.excerpt).not.toContain(secondPrivateTitle);
    expect(shareJson.document.contentMarkdown).not.toContain("[[");
  });

  test("EXT-46 unbalanced malformed wikilink brackets fail closed across body, excerpt, RSS, static HTML export, and public share", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const privateTitle = "Secret Plan";
    await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: privateTitle,
      contentMarkdown: "PRIVATE_EXT46_BODY",
    });
    await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Doc",
      contentMarkdown: "Safe public destination.",
    });
    const hostDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "EXT46 Malformed Bracket Host",
      contentMarkdown: [
        `[[${privateTitle}|see [unclosed]]`,
        `[[${privateTitle}|see [note]]`,
        `[[${privateTitle}|see [note]] and [[Public Doc]]`,
        `[[${privateTitle}|see [note]]]`,
        `[[${privateTitle}|[[Public Doc]]]]`,
        "[[Public Doc]]",
      ].join("\n\n"),
    });

    const site = await adminSdk.publicSites.create({
      slug: "ext46-garden",
      title: "EXT46 Garden",
      subtitle: "",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });
    const shareLink = await adminSdk.shareLinks.create({ documentId: hostDoc.id });

    const siteText = await (await fetch(`${baseUrl}/api/v1/public/sites/ext46-garden`)).text();
    const docText = await (
      await fetch(`${baseUrl}/api/v1/public/sites/ext46-garden/docs/${hostDoc.slug}`)
    ).text();
    const feedText = await (await fetch(`${baseUrl}/site/ext46-garden/feed.xml`)).text();
    const shareText = await (await fetch(`${baseUrl}/api/v1/public/shares/${shareLink.token}`)).text();
    const zipBytes = await adminSdk.publicSites.exportZip(site.id);
    const archive = unzipSync(zipBytes);
    const zipHtmls = Object.values(archive).map((bytes) => strFromU8(bytes));

    for (const payload of [siteText, docText, feedText, shareText, ...zipHtmls]) {
      expect(payload).not.toContain(privateTitle);
    }
    expect(docText).toContain("Public Doc");
    expect(feedText).toContain("Public Doc");
    const shareJson = JSON.parse(shareText) as {
      document: { contentMarkdown: string; excerpt: string };
    };
    expect(shareJson.document.excerpt).not.toContain(privateTitle);
    expect(shareJson.document.contentMarkdown).not.toContain(privateTitle);
    expect(shareJson.document.contentMarkdown).toContain("see [unclosed");
    expect(shareJson.document.contentMarkdown).toContain("see [note]");
    expect(shareJson.document.contentMarkdown).not.toContain("[[");
  });

  test("EXT-46 nested unclosed [[ prefixes and malformed [[ aliases fail closed without leaking private titles", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const privateTitle = "Secret Plan";
    const secondPrivateTitle = "Private Two";
    await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: privateTitle,
      contentMarkdown: "PRIVATE_ONE_BODY",
    });
    await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: secondPrivateTitle,
      contentMarkdown: "PRIVATE_TWO_BODY",
    });
    await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Doc",
      contentMarkdown: "Safe public destination.",
    });
    const hostDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "EXT46 Nested Unclosed Host",
      contentMarkdown: [
        `[[unclosed [[${privateTitle}]]`,
        `[[unclosed [[${privateTitle}|safe nested alias]]`,
        `[[${privateTitle}|[[${secondPrivateTitle}]]`,
        `[[Public Doc|[[${secondPrivateTitle}]]`,
        `[[${privateTitle}|[[Public Doc]] [[${secondPrivateTitle}]]`,
        `[[${privateTitle}|see [unclosed [[${secondPrivateTitle}]]`,
        "[[Public Doc]]",
      ].join("\n\n"),
    });

    const site = await adminSdk.publicSites.create({
      slug: "ext46-nested-garden",
      title: "EXT46 Nested Garden",
      subtitle: "",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });
    const shareLink = await adminSdk.shareLinks.create({ documentId: hostDoc.id });

    const siteText = await (await fetch(`${baseUrl}/api/v1/public/sites/ext46-nested-garden`)).text();
    const docText = await (
      await fetch(`${baseUrl}/api/v1/public/sites/ext46-nested-garden/docs/${hostDoc.slug}`)
    ).text();
    const feedText = await (await fetch(`${baseUrl}/site/ext46-nested-garden/feed.xml`)).text();
    const shareText = await (await fetch(`${baseUrl}/api/v1/public/shares/${shareLink.token}`)).text();
    const zipBytes = await adminSdk.publicSites.exportZip(site.id);
    const archive = unzipSync(zipBytes);
    const zipHtmls = Object.values(archive).map((bytes) => strFromU8(bytes));

    for (const payload of [siteText, docText, feedText, shareText, ...zipHtmls]) {
      expect(payload).not.toContain(privateTitle);
      expect(payload).not.toContain(secondPrivateTitle);
    }
    expect(docText).toContain("safe nested alias");
    expect(docText).toContain("Public Doc");
    expect(feedText).toContain("Public Doc");
    const shareJson = JSON.parse(shareText) as {
      document: { contentMarkdown: string; excerpt: string };
    };
    expect(shareJson.document.excerpt).not.toContain(privateTitle);
    expect(shareJson.document.excerpt).not.toContain(secondPrivateTitle);
    expect(shareJson.document.contentMarkdown).toContain("safe nested alias");
  });
});
