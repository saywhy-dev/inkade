import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asApiTokenId,
  asDocumentId,
  asUserId,
  computeScopeHash,
  evaluateScopeAccess,
  INKADE_ERROR_CODES,
  isInkadeError,
  resolveScopeForWorkspaceRole,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../app.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import { executeUpsertDocument, resolveDocumentRefForMcp } from "../mcp/resolvers.ts";
import type { Principal } from "../types.ts";

export const SERVER_MCP_CLI_1_PROBE_ID = "server-mcp-cli-1" as const;

interface ProbeResult {
  readonly control: boolean;
  readonly checks: Readonly<Record<string, boolean>>;
}

const SANITIZED_SLUG_CONFLICT = "Document slug is already in use in this space";

function makeOwner(): Principal {
  const userId = asUserId("usr_local_owner");
  return {
    kind: "user",
    userId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    scope: resolveScopeForWorkspaceRole("owner"),
    actorType: "human",
    actorId: userId,
  };
}

function makeRestrictedPrincipal(tokenId: string, scope: TokenScope): Principal {
  const id = asApiTokenId(tokenId);
  return {
    kind: "token",
    tokenId: id,
    tokenName: "slug-retry-probe",
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope,
    actorType: "agent",
    actorId: id,
  };
}

async function withIsolatedApp<T>(
  dir: string,
  run: (instance: ReturnType<typeof createInkadeApp>) => Promise<T>,
): Promise<T> {
  const dataDir = join(dir, `slug-retry-${randomUUID().slice(0, 8)}`);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"),
    dataDir,
    localAutoAuth: false,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  try {
    await instance.ready;
    return await run(instance);
  } finally {
    await instance.shutdown();
  }
}

async function postDocumentHttp(
  instance: ReturnType<typeof createInkadeApp>,
  body: unknown,
  token?: string,
): Promise<{ readonly status: number; readonly text: string; readonly json: Record<string, unknown> }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await instance.fetch(
    new Request("http://inkade.test/api/v1/documents", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
  const text = await res.text();
  const parsed: unknown = JSON.parse(text);
  const json =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  return { status: res.status, text, json };
}

function readError(json: Record<string, unknown>): {
  readonly code?: string | undefined;
  readonly message?: string | undefined;
} {
  const err = json.error;
  if (!err || typeof err !== "object" || Array.isArray(err)) return {};
  const rec = err as Record<string, unknown>;
  return {
    code: typeof rec.code === "string" ? rec.code : undefined,
    message: typeof rec.message === "string" ? rec.message : undefined,
  };
}

function isSanitizedConflict(err: unknown, secrets: readonly string[]): boolean {
  if (!isInkadeError(err)) return false;
  if (err.code !== INKADE_ERROR_CODES.byKey.Conflict || err.message !== SANITIZED_SLUG_CONFLICT) return false;
  const serialized = JSON.stringify({ message: err.message, details: err.details ?? null });
  return secrets.every((secret) => !serialized.includes(secret));
}

async function checkNormalizedSlugStrictNoSuffix(
  instance: ReturnType<typeof createInkadeApp>,
  token: string,
): Promise<boolean> {
  const bad = await postDocumentHttp(
    instance,
    {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Bad Slug",
      slug: "///",
    },
    token,
  );
  if (bad.status !== 400 || readError(bad.json).code !== "VALIDATION_ERROR") return false;

  const created = await postDocumentHttp(
    instance,
    {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "RoadMap Secret",
      slug: "  My RoadMap!! ",
      contentMarkdown: "v1",
      tags: ["internal"],
    },
    token,
  );
  if (created.status !== 201) return false;
  const doc = created.json.document as { readonly id?: string; readonly slug?: string } | undefined;
  if (!doc?.id || doc.slug !== "my-roadmap") return false;

  const dupLower = await postDocumentHttp(
    instance,
    { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Dup1", slug: "my-roadmap" },
    token,
  );
  const dupUpper = await postDocumentHttp(
    instance,
    { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Dup2", slug: "MY ROADMAP" },
    token,
  );
  const count = instance.sqlite
    .query<{ c: number }, [string, string]>(
      "SELECT COUNT(*) AS c FROM documents WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL AND lower(slug) LIKE 'my-roadmap%'",
    )
    .get(DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.research)?.c;

  return (
    dupLower.status === 409 &&
    readError(dupLower.json).code === "CONFLICT" &&
    readError(dupLower.json).message === SANITIZED_SLUG_CONFLICT &&
    !dupLower.text.includes(doc.id) &&
    dupUpper.status === 409 &&
    readError(dupUpper.json).code === "CONFLICT" &&
    readError(dupUpper.json).message === SANITIZED_SLUG_CONFLICT &&
    !dupUpper.text.includes("RoadMap Secret") &&
    count === 1
  );
}

async function checkCrossSpaceAndTrashSemantics(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
): Promise<boolean> {
  const docA = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "Trash Original",
    slug: "trash-slug",
    contentMarkdown: "orig",
  });
  const docB = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.projects,
    kind: "article",
    title: "Other Space Same Slug",
    slug: "trash-slug",
    contentMarkdown: "other space",
  });
  if (docB.slug !== "trash-slug" || docB.spaceId !== DEFAULT_SPACE_IDS.projects) return false;

  await instance.services.document.trashDocument(owner, docA.id);
  const replacement = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "Trash Replacement",
    slug: "trash-slug",
    contentMarkdown: "new active",
  });
  if (replacement.id === docA.id || replacement.slug !== "trash-slug") return false;

  try {
    await instance.services.document.restoreDocument(owner, docA.id);
    return false;
  } catch (err) {
    return isSanitizedConflict(err, [replacement.id, "Trash Replacement"]);
  }
}

async function checkMcpUpsertOver500Docs(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
): Promise<boolean> {
  const tsOld = "2025-01-01T00:00:00.000Z";
  const tsNew = "2026-01-01T00:00:00.000Z";
  await instance.kernel.tx.runInTx(() => {
    const insObj = instance.sqlite.query(
      `INSERT INTO objects (id, type_id, workspace_id, space_id, title, summary, trust_tier, visibility, data_json, created_at, updated_at)
       VALUES (?, 'document', ?, ?, ?, '', 'owner_authored', 'user', '{}', ?, ?)`,
    );
    const insDoc = instance.sqlite.query(
      `INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, content_markdown, content_text, excerpt, version, pinned, unread_agent_update, last_edited_by_type, created_at, updated_at)
       VALUES (?, ?, ?, 'article', ?, ?, 'user', 'owner_authored', 'f', 'f', 'f', 1, 0, 0, 'human', ?, ?)`,
    );
    for (let i = 0; i < 520; i += 1) {
      const id = asDocumentId(`doc_p500_${String(i).padStart(4, "0")}`);
      insObj.run(id, DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.inbox, `Filler ${i}`, tsNew, tsNew);
      insDoc.run(id, DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.inbox, `Filler ${i}`, `probe-filler-${i}`, tsNew, tsNew);
    }
    insObj.run("doc_p500_target", DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.inbox, "Deep Probe Target", tsOld, tsOld);
    insDoc.run("doc_p500_target", DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.inbox, "Deep Probe Target", "deep-probe-target", tsOld, tsOld);
    return Promise.resolve();
  });

  const resolved = await resolveDocumentRefForMcp(
    instance.services,
    owner,
    "inbox/deep-probe-target",
  );
  if (resolved !== asDocumentId("doc_p500_target")) return false;

  const upserted = await executeUpsertDocument(
    instance.services,
    owner,
    {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      slug: "DEEP PROBE TARGET",
      title: "Deep Probe Target v2",
      contentMarkdown: "updated",
    },
    createExecutionContext({ transport: "mcp" }),
  );
  const count = instance.sqlite
    .query<{ c: number }, [string, string]>(
      "SELECT COUNT(*) AS c FROM documents WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL",
    )
    .get(DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.inbox)?.c;

  return (
    upserted.action === "updated" &&
    upserted.document.id === asDocumentId("doc_p500_target") &&
    upserted.document.version === 2 &&
    count === 521
  );
}

async function checkConcurrentUpsertRetrySingleWinner(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
): Promise<boolean> {
  const [r1, r2] = await Promise.all([
    executeUpsertDocument(
      instance.services,
      owner,
      { spaceId: DEFAULT_SPACE_IDS.projects, slug: "race-probe-slug", title: "Race A", contentMarkdown: "a" },
      createExecutionContext({ transport: "mcp" }),
    ),
    executeUpsertDocument(
      instance.services,
      owner,
      { spaceId: DEFAULT_SPACE_IDS.projects, slug: "race-probe-slug", title: "Race B", contentMarkdown: "b" },
      createExecutionContext({ transport: "mcp" }),
    ),
  ]);
  const activeCount = instance.sqlite
    .query<{ c: number }, [string, string]>(
      "SELECT COUNT(*) AS c FROM documents WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL AND lower(slug) = 'race-probe-slug'",
    )
    .get(DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.projects)?.c;
  const actions = [r1.action, r2.action].sort();
  return activeCount === 1 && r1.document.id === r2.document.id && actions[0] === "created" && actions[1] === "updated";
}

async function checkHiddenSlugConflictNoLeak(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
): Promise<boolean> {
  const hiddenDoc = await instance.kernel.proseTree.createDocument(
    DEFAULT_WORKSPACE_ID,
    {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "HIDDEN_PROBE_SECRET_TITLE",
      slug: "hidden-probe-slug",
      contentMarkdown: "secret",
      tags: ["internal-hidden"],
    },
    { visibility: "system_hidden" },
  );
  await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.projects,
    kind: "article",
    title: "HIDDEN_PROJ_TAG_TITLE",
    slug: "mixed-probe-slug",
    contentMarkdown: "secret",
    tags: ["secret-only"],
  });
  const visible = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "Visible Probe",
    slug: "mixed-probe-slug",
    contentMarkdown: "visible",
    tags: ["work"],
  });

  const restricted = makeRestrictedPrincipal("tok_probe_hidden", {
    permission: "write",
    spaceIds: [DEFAULT_SPACE_IDS.research, DEFAULT_SPACE_IDS.projects],
    includeDescendants: true,
    tagAllowlist: ["work"],
    denyHardDelete: true,
  });

  let conflictSafe = false;
  try {
    await executeUpsertDocument(
      instance.services,
      restricted,
      { spaceId: DEFAULT_SPACE_IDS.research, slug: "hidden-probe-slug", title: "Probe", tags: ["work"] },
      createExecutionContext({ transport: "mcp" }),
    );
  } catch (err) {
    conflictSafe = isSanitizedConflict(err, [
      hiddenDoc.id,
      "HIDDEN_PROBE_SECRET_TITLE",
      "internal-hidden",
      DEFAULT_SPACE_IDS.research,
      "system_hidden",
    ]);
  }
  const resolved = await resolveDocumentRefForMcp(instance.services, restricted, "mixed-probe-slug");
  return conflictSafe && resolved === visible.id;
}

async function checkTagAndSlugCollisionR8(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
): Promise<Readonly<Record<string, boolean>>> {
  const baseScope: TokenScope = {
    permission: "write",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: true,
  };
  const scopeHashNormalized =
    computeScopeHash({ ...baseScope, tagAllowlist: ["#Work", "work"] }) ===
    computeScopeHash({ ...baseScope, tagAllowlist: ["work"] });

  const noPrefixEscalation = !evaluateScopeAccess(
    { ...baseScope, tagAllowlist: ["eng"] },
    "read",
    { entityType: "document", spaceId: DEFAULT_SPACE_IDS.research, tags: ["eng/secret"] },
    [{ id: DEFAULT_SPACE_IDS.research, parentId: null }],
  ).allowed;

  const doc = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "R8 Tag Probe",
    contentMarkdown: "Body #Alpha",
    tags: ["#Alpha"],
  });
  const view = await instance.services.savedView.createView(owner, {
    name: "R8 View",
    filter: { tag: "#Alpha", taskFilter: { tag: "#ALPHA" } },
  });
  const tok = await instance.services.token.createToken(owner, {
    name: "r8-token",
    scope: {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["alpha"],
      denyHardDelete: true,
    },
  });
  instance.sqlite
    .query("UPDATE api_tokens SET scope_json = ? WHERE id = ?")
    .run(JSON.stringify({ ...tok.token.scope, tagAllowlist: ["Alpha"] }), tok.token.id);

  await instance.kernel.object.renameOrMergeTag(DEFAULT_WORKSPACE_ID, "alpha", "beta");
  const activeTags = instance.sqlite
    .query<{ tag_key: string }, [string, string]>(
      "SELECT tag_key FROM entity_tags WHERE workspace_id = ? AND entity_id = ? AND deleted_at IS NULL",
    )
    .all(DEFAULT_WORKSPACE_ID, doc.id)
    .map((r) => r.tag_key);
  const updatedView = await instance.services.savedView.getView(owner, view.id);
  const updatedTok = await instance.kernel.workspaceAuth.getApiTokenById(DEFAULT_WORKSPACE_ID, tok.token.id);
  const renameAtomicallyRewrites =
    activeTags.length === 1 &&
    activeTags[0] === "beta" &&
    updatedView.filter.tag === "beta" &&
    updatedView.filter.taskFilter?.tag === "beta" &&
    updatedTok?.scope.tagAllowlist?.length === 1 &&
    updatedTok.scope.tagAllowlist[0] === "beta";

  const outlineDoc = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.projects,
    kind: "outline",
    title: "Hidden Node Host",
    contentMarkdown: "",
  });
  const hiddenNode = await instance.kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
    documentId: outlineDoc.id,
    parentNodeId: null,
    contentMarkdown: "Node tag",
  });
  await instance.services.tag.attachTag(owner, {
    entityType: "outline_node",
    entityId: hiddenNode.id,
    tagKey: "r8-node-shared",
  });
  const restricted = makeRestrictedPrincipal("tok_r8_node", {
    permission: "write",
    spaceIds: [DEFAULT_SPACE_IDS.research],
    includeDescendants: true,
    tagAllowlist: ["r8-node-shared"],
    denyHardDelete: true,
  });
  let outOfScopeNodeBlocked = false;
  try {
    await instance.services.tag.updateTag(restricted, "r8-node-shared", {
      renameTo: "r8-node-renamed",
    });
  } catch (err) {
    outOfScopeNodeBlocked = isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.Forbidden;
  }

  return {
    scopeHashNormalized,
    noPrefixEscalation,
    renameAtomicallyRewrites,
    outOfScopeNodeBlocked,
  };
}

export async function verifySlugRetry(dir: string): Promise<{
  readonly serverMcpCli1: ProbeResult;
  readonly tagAndSlugCollisionR8: ProbeResult;
}> {
  return withIsolatedApp(dir, async (instance) => {
    const owner = makeOwner();
    const token = await instance.services.token.createToken(owner, {
      name: "slug-retry-probe-admin",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
    });
    const rawToken = token.rawToken;
    if (!rawToken) throw new Error("Missing token for slug-retry probe");

    // Positive control: create/read/update in Space A and same slug in Space B (D1 Option A).
    const ctrlA = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Control A",
      slug: "custom-slug",
      contentMarkdown: "a",
    });
    const ctrlAUpdated = await instance.services.document.updateDocument(owner, ctrlA.id, {
      contentMarkdown: "a-v2",
    });
    const ctrlB = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Control B",
      slug: "custom-slug",
      contentMarkdown: "b",
    });
    const control =
      ctrlA.slug === "custom-slug" &&
      ctrlAUpdated.version === 2 &&
      ctrlB.slug === "custom-slug" &&
      ctrlB.spaceId === DEFAULT_SPACE_IDS.projects;

    if (!control) {
      return {
        serverMcpCli1: { control: false, checks: {} },
        tagAndSlugCollisionR8: { control: false, checks: {} },
      };
    }

    const [
      normalizedSlugStrictNoSuffix,
      crossSpaceAndTrashSemantics,
      mcpUpsertOver500Docs,
      concurrentUpsertRetrySingleWinner,
      hiddenSlugConflictNoLeak,
      r8Checks,
    ] = await Promise.all([
      checkNormalizedSlugStrictNoSuffix(instance, rawToken),
      checkCrossSpaceAndTrashSemantics(instance, owner),
      checkMcpUpsertOver500Docs(instance, owner),
      checkConcurrentUpsertRetrySingleWinner(instance, owner),
      checkHiddenSlugConflictNoLeak(instance, owner),
      checkTagAndSlugCollisionR8(instance, owner),
    ]);

    return {
      serverMcpCli1: {
        control: true,
        checks: {
          normalizedSlugStrictNoSuffix,
          crossSpaceAndTrashSemantics,
          mcpUpsertOver500Docs,
          concurrentUpsertRetrySingleWinner,
          hiddenSlugConflictNoLeak,
        },
      },
      tagAndSlugCollisionR8: {
        control: true,
        checks: r8Checks,
      },
    };
  });
}

if (import.meta.main) {
  const timer = setTimeout(() => process.exit(124), 60_000);
  const dir = mkdtempSync(join(tmpdir(), "inkade-slug-retry-probe-"));
  let exitCode = 0;
  try {
    const out = await verifySlugRetry(dir);
    console.log(JSON.stringify(out, null, 2));
    const allChecks = [
      out.serverMcpCli1.control,
      ...Object.values(out.serverMcpCli1.checks),
      out.tagAndSlugCollisionR8.control,
      ...Object.values(out.tagAndSlugCollisionR8.checks),
    ];
    if (!allChecks.every(Boolean)) exitCode = 1;
  } catch (err) {
    exitCode = 1;
    console.error("Slug retry probe failed:", err);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearTimeout(timer);
    process.exit(exitCode);
  }
}
