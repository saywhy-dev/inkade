import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { unzipSync } from "fflate";
import {
  asApprovalId,
  asAuditBatchId,
  asUserId,
  createId,
  ID_PREFIXES,
  sha256Hex,
  todayLocalDateString,
  SYNC_WIRE_PROTOCOL_VERSION,
  type ApiTokenId,
  type TokenScope,
} from "@inkade/core";
import { INKADE_EMBED_PROTOCOL } from "@inkade/core/pure";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { Principal } from "./types.ts";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  createCookieFetch,
  startTestServer,
} from "./test/harness.ts";

afterEach(cleanupAllTestServers);

function readToolText(result: Record<string, unknown>): string {
  const items = Array.isArray(result.content) ? result.content : [];
  return items.map((c) => (c as { text?: string }).text ?? "").join("\n");
}

type ActorKey = "readOnly" | "appendOnly" | "wrongKind" | "revoked";

interface RestDeniedCase {
  readonly name: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  readonly body?: unknown;
  readonly actors: readonly ActorKey[];
}

interface RestIsolatedCase {
  readonly name: string;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  readonly body?: unknown;
  readonly buildBody?: ((actor: ActorKey) => unknown) | undefined;
  readonly actors: readonly Exclude<ActorKey, "revoked">[];
  readonly expectedStatuses?: readonly number[] | undefined;
  readonly assertClean: (rawBody: string, actor: Exclude<ActorKey, "revoked">, status: number) => void;
}

const PUBLIC_API_V1_ALLOWLIST = new Set<string>([
  "GET /api/v1/health",
  "GET /api/v1/bootstrap",
  "GET /api/v1/session/boot",
  "POST /api/v1/bootstrap/setup",
  "GET /api/v1/public/shares/:token",
  "GET /api/v1/public/shares/:token/attachments/:id",
  "GET /api/v1/public/sites/:slug",
  "GET /api/v1/public/sites/:slug/docs/:docSlug",
  "GET /api/v1/public/sites/:slug/docs/:docSlug/attachments/:id",
  "GET /api/v1/invitations/:token",
  "POST /api/v1/auth/embed-ticket/exchange",
  "POST /api/v1/ingest/:webhookToken",
]);

function matchRegisteredApiV1Route(
  method: string,
  rawPath: string,
  registeredRoutes: readonly { readonly method: string; readonly path: string }[],
): string | null {
  const pathname = rawPath.split("?")[0] ?? rawPath;
  const upperMethod = method.toUpperCase();
  const candidates = registeredRoutes
    .filter((r) => r.method === upperMethod)
    .filter((r) => {
      const pattern = r.path
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/:[^/]+/g, "[^/]+");
      return new RegExp(`^${pattern}$`).test(pathname);
    })
    .sort((a, b) => {
      // Prefer static routes over parameterized routes (e.g. /ingest/audio over /ingest/:webhookToken)
      const aParams = (a.path.match(/:[^/]+/g) ?? []).length;
      const bParams = (b.path.match(/:[^/]+/g) ?? []).length;
      if (aParams !== bParams) return aParams - bParams;
      return b.path.length - a.path.length;
    });
  const matched = candidates[0];
  return matched ? `${matched.method} ${matched.path}` : null;
}

interface McpDeniedCase {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly actors: readonly Exclude<ActorKey, "revoked">[];
}

interface McpIsolatedCase {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly actors: readonly Exclude<ActorKey, "revoked">[];
  readonly assertClean: (text: string, actor: Exclude<ActorKey, "revoked">) => void;
}

describe("SZ-10 Full Permission Matrix (REST + MCP 100% Fail-Closed)", () => {
  test("enforces 100% fail-closed boundaries across REST endpoints and MCP tools for restricted & revoked tokens", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-permission-matrix-",
    });
    const adminSdk = createInkadeClient({ baseUrl });
    const SECRET_CANARY = "CANARY_SECRET_9911";

    // Configure AI settings with secret so we verify zero leakage
    instance.services.aiRewrite.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
    });
    const askUpstreamRequestBodies: string[] = [];
    instance.services.ask.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: (_url, init) => {
        if (typeof init?.body === "string") {
          askUpstreamRequestBodies.push(init.body);
        }
        const sse = [
          `data: ${JSON.stringify({ id: "cmpl_matrix", object: "chat.completion.chunk", created: 1, model: "gpt-4o-mini", choices: [{ index: 0, delta: { role: "assistant", content: "Scoped answer only." }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "cmpl_matrix", object: "chat.completion.chunk", created: 1, model: "gpt-4o-mini", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return Promise.resolve(
          new Response(sse, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      },
    });
    await adminSdk.ai.updateSettings({
      enabled: true,
      provider: "openai",
      baseUrl: "https://api.openai.invalid/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-matrix-secret-9911",
    });

    // Multi-space setup: spc_allowed & spc_secret
    const spcAllowed = await adminSdk.spaces.create({
      name: "Allowed Space",
      slug: "spc-allowed",
    });
    const spcSecret = await adminSdk.spaces.create({
      name: "Secret Space",
      slug: "spc-secret",
    });

    // Seed documents across article / outline / clip in both spaces
    const allowedArticle = await adminSdk.documents.create({
      spaceId: spcAllowed.id,
      kind: "article",
      title: "Allowed Spec",
      contentMarkdown: "# Allowed Spec\n\n## Intro\n\nPublic workspace notes.",
      tags: ["allowed"],
    });
    const allowedOutline = await adminSdk.documents.create({
      spaceId: spcAllowed.id,
      kind: "outline",
      title: "Allowed Outline",
      contentMarkdown: "- Allowed task",
      tags: ["allowed"],
    });
    const allowedClip = await adminSdk.documents.create({
      spaceId: spcAllowed.id,
      kind: "clip",
      title: "Allowed Clip",
      contentMarkdown: "Allowed clipped article.",
      tags: ["allowed"],
    });

    const secretArticle = await adminSdk.documents.create({
      spaceId: spcSecret.id,
      kind: "article",
      title: `Secret Spec ${SECRET_CANARY}`,
      contentMarkdown: `# ${SECRET_CANARY}\n\n## Vault\n\nConfidential payroll ${SECRET_CANARY}.`,
      tags: ["secret"],
    });
    const secretOutline = await adminSdk.documents.create({
      spaceId: spcSecret.id,
      kind: "outline",
      title: `Secret Outline ${SECRET_CANARY}`,
      contentMarkdown: `- Secret task ${SECRET_CANARY}`,
      tags: ["secret"],
    });
    const secretClip = await adminSdk.documents.create({
      spaceId: spcSecret.id,
      kind: "clip",
      title: `Secret Clip ${SECRET_CANARY}`,
      contentMarkdown: `Confidential clip ${SECRET_CANARY}.`,
      tags: ["secret"],
    });

    const allowedNode = await adminSdk.outlineNodes.create({
      documentId: allowedOutline.id,
      contentMarkdown: "Allowed checklist item",
      checked: false,
    });
    const secretNode = await adminSdk.outlineNodes.create({
      documentId: secretOutline.id,
      contentMarkdown: `Secret checklist item ${SECRET_CANARY}`,
      checked: false,
    });

    const allowedAttRecord = await instance.kernel.blob.createAttachment(DEFAULT_WORKSPACE_ID, {
      id: createId(ID_PREFIXES.attachment),
      filename: "allowed.txt",
      mimeType: "text/plain",
      byteSize: 13,
      sha256: sha256Hex("allowed bytes"),
      storageKey: `${DEFAULT_WORKSPACE_ID}/allowed.txt`,
    });
    await instance.kernel.blob.bindEntityAttachment(DEFAULT_WORKSPACE_ID, {
      spaceId: spcAllowed.id,
      entityType: "document",
      entityId: allowedArticle.id,
      attachmentId: allowedAttRecord.id,
      role: "inline",
    });
    const allowedAtt = { attachment: allowedAttRecord };

    const secretAttRecord = await instance.kernel.blob.createAttachment(DEFAULT_WORKSPACE_ID, {
      id: createId(ID_PREFIXES.attachment),
      filename: "secret.txt",
      mimeType: "text/plain",
      byteSize: 16,
      sha256: sha256Hex(`secret bytes ${SECRET_CANARY}`),
      storageKey: `${DEFAULT_WORKSPACE_ID}/secret.txt`,
    });
    await instance.kernel.blob.bindEntityAttachment(DEFAULT_WORKSPACE_ID, {
      spaceId: spcSecret.id,
      entityType: "document",
      entityId: secretArticle.id,
      attachmentId: secretAttRecord.id,
      role: "inline",
    });
    const secretAtt = { attachment: secretAttRecord };

    const orphanAttRecord = await instance.kernel.blob.createAttachment(DEFAULT_WORKSPACE_ID, {
      id: createId(ID_PREFIXES.attachment),
      filename: "orphan-matrix.txt",
      mimeType: "text/plain",
      byteSize: 16,
      sha256: sha256Hex(`orphan bytes ${SECRET_CANARY}`),
      storageKey: `${DEFAULT_WORKSPACE_ID}/orphan-matrix.txt`,
    });
    const orphanAtt = { attachment: orphanAttRecord };

    const allowedBinding = await adminSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: allowedArticle.id },
      adeKind: "codex",
      externalThreadId: "thr_matrix_allowed",
      title: "Allowed Thread",
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_matrix_allowed"),
        action: "Publish allowed note",
        risk: "low",
      },
    });
    const secretBinding = await adminSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: secretArticle.id },
      adeKind: "codex",
      externalThreadId: "thr_matrix_secret",
      title: `Secret Thread ${SECRET_CANARY}`,
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_matrix_secret"),
        action: `Approve ${SECRET_CANARY}`,
        risk: "high",
      },
    });

    const allowedComment = await adminSdk.comments.create({
      targetType: "document",
      targetId: allowedArticle.id,
      anchorKind: "text_quote",
      anchor: { quote: "Public workspace notes." },
      color: "amber",
      bodyMarkdown: "Allowed comment",
    });
    const secretComment = await adminSdk.comments.create({
      targetType: "document",
      targetId: secretArticle.id,
      anchorKind: "text_quote",
      anchor: { quote: `Confidential payroll ${SECRET_CANARY}.` },
      color: "rose",
      bodyMarkdown: `Secret review comment ${SECRET_CANARY}`,
    });
    const secretTask = await adminSdk.tasks.create({
      spaceId: spcSecret.id,
      title: `Secret Task ${SECRET_CANARY}`,
    });

    const ownerPrincipal: Principal = {
      kind: "user",
      userId: asUserId("usr_local_owner"),
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "owner",
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
        allowGovernanceMutation: true,
      },
      actorType: "human",
      actorId: asUserId("usr_local_owner"),
    };

    const secretReply = await adminSdk.comments.reply(secretComment.id, {
      bodyMarkdown: `Secret reply ${SECRET_CANARY}`,
    });
    expect(secretReply.id).toBeTruthy();

    const secretProject = await instance.services.project.createProject(ownerPrincipal, {
      spaceId: spcSecret.id,
      name: `Secret Project ${SECRET_CANARY}`,
      keyPrefix: "SEC",
    });
    const secretMilestone = await instance.services.project.createMilestone(
      ownerPrincipal,
      secretProject.id,
      { name: `Secret Milestone ${SECRET_CANARY}` },
    );
    const secretWorkflowState = await instance.services.workflowState.createState(ownerPrincipal, {
      scopeType: "space",
      scopeId: spcSecret.id,
      name: `Secret State ${SECRET_CANARY}`,
      category: "started",
      color: "slate",
      isDefault: false,
    });
    const secretEntityLink = await instance.services.entityLink.createLink(ownerPrincipal, {
      srcType: "document",
      srcId: secretArticle.id,
      dstType: "task",
      dstId: secretTask.id,
      relationKind: "relates_to",
    });
    const secretPropertySchema = await instance.services.entityPropertySchema.upsertSchema(
      ownerPrincipal,
      {
        entityType: "document",
        scopeType: "space",
        scopeId: spcSecret.id,
        fields: [{ key: "stage", label: "Stage", type: "text", requiredByAgent: false }],
      },
    );
    const secretReminder = await instance.services.task.createReminder(ownerPrincipal, secretTask.id, {
      fireAt: "2026-12-31T10:00:00.000Z",
      channel: "in_app",
    });
    const secretFocusSession = await instance.services.task.startFocusSession(ownerPrincipal, {
      taskId: secretTask.id,
      mode: "pomodoro",
    });

    const secretArtifactRes = await instance.services.artifact.createArtifact(
      ownerPrincipal,
      secretArticle.id,
      {
        title: `Secret Artifact ${SECRET_CANARY}`,
        htmlSource: "<!doctype html><html><head><title>Secret</title></head><body><div>Secret</div></body></html>",
        capabilities: {},
        sources: [],
        fallbackMarkdown: `Secret artifact fallback ${SECRET_CANARY}`,
        heightPx: 320,
      },
    );

    const secretBriefingJob = await instance.services.briefing.createJob(ownerPrincipal, {
      name: `Secret Briefing ${SECRET_CANARY}`,
      cronExpr: "0 9 * * *",
      promptTemplate: "Summarize {{space}}",
      sources: { spaceIds: [spcSecret.id], includeClipsLastDays: 7 },
      target: { mode: "space_article", targetSpaceId: spcSecret.id },
      enabled: false,
    });

    // Create a batch edit & audit log on secretArticle
    const secretBatchId = asAuditBatchId("bat_matrix_secret");
    await fetch(`${baseUrl}/api/v1/documents/${secretArticle.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "x-inkade-batch-id": secretBatchId,
      },
      body: JSON.stringify({ contentMarkdown: `# ${SECRET_CANARY}\n\nUpdated secret` }),
    });
    const secretLogs = await adminSdk.auditLogs.list({ documentId: secretArticle.id });
    const secretUpdateLog = secretLogs.find((l) => l.reversible);
    expect(secretUpdateLog).toBeDefined();

    const articleTemplates = await adminSdk.templates.list("article");
    const defaultArticleTemplateId = articleTemplates[0]!.id;

    // Create a Context Pack scoping BOTH allowed and secret spaces
    const matrixPack = await adminSdk.contextPacks.create({
      name: "Matrix Mixed Pack",
      slug: "matrix-mixed-pack",
      maxTokens: 1000,
      rules: {
        spaceIds: [spcSecret.id, spcAllowed.id],
        recentDays: 30,
        excludeSystem: true,
      },
    });
    expect(matrixPack.slug).toBe("matrix-mixed-pack");

    // Set owner viewer context to secretArticle
    await adminSdk.documents.updateViewerContext({
      documentId: secretArticle.id,
      viewMode: "editor",
      selectedQuote: `Secret quote ${SECRET_CANARY}`,
    });

    // Seed additional domain entities in spcSecret for 100% /api/v1/* route coverage
    const secretPdfAtt = await instance.kernel.blob.createAttachment(DEFAULT_WORKSPACE_ID, {
      id: createId(ID_PREFIXES.attachment),
      filename: "secret-matrix.pdf",
      mimeType: "application/pdf",
      byteSize: 64,
      sha256: sha256Hex(`Secret PDF ${SECRET_CANARY}`),
      storageKey: `${DEFAULT_WORKSPACE_ID}/secret-matrix.pdf`,
    });
    await instance.kernel.blob.bindEntityAttachment(DEFAULT_WORKSPACE_ID, {
      spaceId: spcSecret.id,
      entityType: "document",
      entityId: secretOutline.id,
      attachmentId: secretPdfAtt.id,
      role: "source_pdf",
    });
    const secretPdfUpload = {
      document: secretOutline,
      attachment: secretPdfAtt,
      asset: await instance.kernel.blob.createDocumentAsset(DEFAULT_WORKSPACE_ID, {
        attachmentId: secretPdfAtt.id,
        companionDocumentId: secretOutline.id,
        assetKind: "pdf",
        pageCount: 1,
        annotations: [],
        extractedPages: [{ page: 1, text: `Secret PDF ${SECRET_CANARY}` }],
      }),
    };
    const secretPdfAnnotation = await instance.services.pdf.createAnnotation(
      ownerPrincipal,
      secretPdfUpload.asset.id,
      {
        page: 1,
        rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
        quote: `Secret quote ${SECRET_CANARY}`,
        color: "amber",
      },
    );
    const secretWebhook = await instance.services.ingest.createWebhook(ownerPrincipal, {
      name: `Secret Webhook ${SECRET_CANARY}`,
      targetSpaceId: spcSecret.id,
      defaultKind: "clip",
      tags: ["secret"],
    });
    const secretFeed = await instance.kernel.object.createRssFeed(DEFAULT_WORKSPACE_ID, {
      title: `Secret Feed ${SECRET_CANARY}`,
      url: "https://feeds.example.com/secret.xml",
      targetSpaceId: spcSecret.id,
      enabled: true,
    });
    const secretCalSub = await instance.kernel.work.createCalendarSubscription(
      DEFAULT_WORKSPACE_ID,
      {
        name: `Secret Calendar ${SECRET_CANARY}`,
        url: "https://calendar.example.com/secret.ics",
        color: "#ef4444",
        enabled: true,
      },
    );
    const secretSavedView = await adminSdk.savedViews.create({
      name: `Secret View ${SECRET_CANARY}`,
      filter: { spaceId: spcSecret.id },
    });
    const secretScopeRule = await instance.services.scopeRule.createRule(ownerPrincipal, {
      matchType: "repo_name",
      pattern: "secret-matrix-repo",
      writableSpaceIds: [spcSecret.id],
    });
    const secretShareLink = await instance.services.share.createShareLink(ownerPrincipal, {
      documentId: secretArticle.id,
    });
    const secretPublicSite = await instance.services.publicSite.createPublicSite(ownerPrincipal, {
      title: `Secret Garden ${SECRET_CANARY}`,
      slug: "secret-matrix-garden",
      sourceType: "space",
      sourceId: spcSecret.id,
    });
    const secretTemplate = await instance.services.template.createTemplate(ownerPrincipal, {
      name: `Secret Template ${SECRET_CANARY}`,
      kind: "article",
      contentMarkdown: `# Secret Template ${SECRET_CANARY}`,
    });
    const secretBriefingRun = await instance.services.briefing.runJobNow(
      ownerPrincipal,
      secretBriefingJob.id,
      { simulateError: "simulated_matrix_seed", triggerKind: "manual" },
    );
    const secretWakeRes = await instance.services.entityComment.dispatchCommentToAgent(
      ownerPrincipal,
      secretComment.id,
      {
        bindingId: secretBinding.id,
        promptOverride: `Inspect ${SECRET_CANARY}`,
      },
    );
    const secretWakeId = secretWakeRes.wakeEvent?.id ?? "wke_missing";
    expect(secretWakeRes.wakeEvent?.id).toBeTruthy();
    const sampleDocx = await instance.services.export.exportDocumentDocx(
      ownerPrincipal,
      allowedArticle.id,
    );
    const sampleDocxBase64 = Buffer.from(sampleDocx.bytes).toString("base64");
    const targetTokenToMutate = await adminSdk.tokens.create({
      name: "matrix-target-token",
      scope: {
        permission: "read",
        spaceIds: [spcSecret.id],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    await adminSdk.search.reindex();

    // Construct the 4 restricted identities
    const issueToken = async (
      name: string,
      scope: TokenScope,
    ): Promise<{ readonly id: ApiTokenId; readonly rawToken: string }> => {
      const res = await adminSdk.tokens.create({ name, scope });
      return { id: res.token.id, rawToken: res.rawToken };
    };

    const readOnlyTok = await issueToken("matrix-read-only", {
      permission: "read",
      spaceIds: [spcAllowed.id],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const appendOnlyTok = await issueToken("matrix-append-only", {
      permission: "append",
      spaceIds: [spcAllowed.id],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const wrongKindTok = await issueToken("matrix-wrong-entity-task-only", {
      permission: "write",
      spaceIds: [spcAllowed.id],
      includeDescendants: true,
      allowedEntityTypes: ["task"],
      denyHardDelete: true,
    });
    const revokedTok = await issueToken("matrix-revoked", {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
      allowGovernanceMutation: true,
    });
    await adminSdk.tokens.revoke(revokedTok.id);

    const tokenByActor: Record<ActorKey, string> = {
      readOnly: readOnlyTok.rawToken,
      appendOnly: appendOnlyTok.rawToken,
      wrongKind: wrongKindTok.rawToken,
      revoked: revokedTok.rawToken,
    };

    const ALL_ACTORS: readonly ActorKey[] = ["readOnly", "appendOnly", "wrongKind", "revoked"];
    const ACTIVE_RESTRICTED: readonly Exclude<ActorKey, "revoked">[] = [
      "readOnly",
      "appendOnly",
      "wrongKind",
    ];

    // Table-driven REST denied cases (35+ endpoints)
    const restDeniedCases: readonly RestDeniedCase[] = [
      // Documents
      {
        name: "GET secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST create doc in secret space / wrongKind article",
        method: "POST",
        path: "/api/v1/documents",
        body: {
          spaceId: spcSecret.id,
          kind: "article",
          title: "Injected",
          contentMarkdown: "x",
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST scaffold doc in secret space",
        method: "POST",
        path: "/api/v1/documents/scaffold",
        body: {
          spaceId: spcSecret.id,
          kind: "article",
          title: "Scaffolded",
          sections: [{ heading: "H1", markdown: "x" }],
        },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH allowed article (readOnly/appendOnly/wrongKind/revoked)",
        method: "PATCH",
        path: `/api/v1/documents/${allowedArticle.id}`,
        body: { title: "Tampered" },
        actors: ALL_ACTORS,
      },
      {
        name: "GET allowed article with wrongKind (task-only)",
        method: "GET",
        path: `/api/v1/documents/${allowedArticle.id}`,
        actors: ["wrongKind", "revoked"],
      },
      {
        name: "PATCH secret clip",
        method: "PATCH",
        path: `/api/v1/documents/${secretClip.id}`,
        body: { title: "Tampered Clip" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST batch-triage on secret clip",
        method: "POST",
        path: "/api/v1/documents/batch-triage",
        body: { documentIds: [secretClip.id], triage: { archived: true } },
        actors: ALL_ACTORS,
      },
      {
        name: "POST batch-triage moving allowed article into secret space",
        method: "POST",
        path: "/api/v1/documents/batch-triage",
        body: {
          documentIds: [allowedArticle.id],
          spaceId: spcSecret.id,
          triage: { archived: true },
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /documents/:id/handoff on secret clip",
        method: "POST",
        path: `/api/v1/documents/${secretClip.id}/handoff`,
        body: {
          action: "move_to_target",
          targetSpaceId: spcAllowed.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /documents/:id/handoff targeting secret space",
        method: "POST",
        path: `/api/v1/documents/${allowedClip.id}/handoff`,
        body: {
          action: "move_to_target",
          targetSpaceId: spcSecret.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /documents/:id/handoff append to secret outline",
        method: "POST",
        path: `/api/v1/documents/${allowedClip.id}/handoff`,
        body: {
          action: "append_to_outline",
          targetOutlineDocumentId: secretOutline.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE allowed article soft_delete",
        method: "DELETE",
        path: `/api/v1/documents/${allowedArticle.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE allowed clip hard_delete (denyHardDelete)",
        method: "DELETE",
        path: `/api/v1/documents/${allowedClip.id}?hard=true&expectedTrashGeneration=${crypto.randomUUID()}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST patch-section on secret article",
        method: "POST",
        path: `/api/v1/documents/${secretArticle.id}/patch-section`,
        body: { headingPath: "Vault", mode: "replace", markdown: "x" },
        actors: ALL_ACTORS,
      },
      {
        name: "GET revisions of secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}/revisions`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST restore revision on secret article",
        method: "POST",
        path: `/api/v1/documents/${secretArticle.id}/revisions/1/restore`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST trash secret article",
        method: "POST",
        path: `/api/v1/documents/${secretArticle.id}/trash`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST restore secret article",
        method: "POST",
        path: `/api/v1/documents/${secretArticle.id}/restore`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET backlinks of secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}/backlinks`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET unlinked-mentions of secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}/unlinked-mentions`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET graph of secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}/graph`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET export markdown of secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}/export?format=markdown`,
        actors: ALL_ACTORS,
      },
      // Outline nodes
      {
        name: "GET outline nodes of secret outline",
        method: "GET",
        path: `/api/v1/documents/${secretOutline.id}/nodes`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST outline node on secret outline",
        method: "POST",
        path: "/api/v1/outline-nodes",
        body: { documentId: secretOutline.id, contentMarkdown: "hack" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH secret outline node",
        method: "PATCH",
        path: `/api/v1/outline-nodes/${secretNode.id}`,
        body: { contentMarkdown: "hack" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE secret outline node",
        method: "DELETE",
        path: `/api/v1/outline-nodes/${secretNode.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST batch outline mutate on secret outline",
        method: "POST",
        path: "/api/v1/outline-nodes/batch",
        body: {
          documentId: secretOutline.id,
          operations: [{ op: "create", tempId: "t1", parentNodeId: null, contentMarkdown: "x" }],
        },
        actors: ALL_ACTORS,
      },
      // Attachments (including P1-4)
      {
        name: "GET secret attachment metadata",
        method: "GET",
        path: `/api/v1/attachments/${secretAtt.attachment.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET orphan attachment metadata (P1-4 fail-closed)",
        method: "GET",
        path: `/api/v1/attachments/${orphanAtt.attachment.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET secret attachment download",
        method: "GET",
        path: `/api/v1/attachments/${secretAtt.attachment.id}/download`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET orphan attachment download (P1-4 fail-closed)",
        method: "GET",
        path: `/api/v1/attachments/${orphanAtt.attachment.id}/download`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST upload attachment to secret article",
        method: "POST",
        path: "/api/v1/attachments",
        body: {
          documentId: secretArticle.id,
          filename: "evil.txt",
          mimeType: "text/plain",
          contentBase64: Buffer.from("evil").toString("base64"),
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST cleanup orphan attachments (admin-only)",
        method: "POST",
        path: "/api/v1/attachments/cleanup-orphans",
        actors: ALL_ACTORS,
      },
      {
        name: "POST /attachments/:id/bind to secret article",
        method: "POST",
        path: `/api/v1/attachments/${orphanAtt.attachment.id}/bind`,
        body: { entityType: "document", entityId: secretArticle.id },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /attachments/:id/unbind from secret article",
        method: "POST",
        path: `/api/v1/attachments/${secretAtt.attachment.id}/unbind`,
        body: { entityType: "document", entityId: secretArticle.id },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /tags/:tag targeting out-of-scope secret tag",
        method: "PATCH",
        path: "/api/v1/tags/secret",
        body: { displayName: "Tampered Secret Tag" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /tags/:tag targeting out-of-scope secret tag",
        method: "DELETE",
        path: "/api/v1/tags/secret",
        actors: ALL_ACTORS,
      },
      // Spaces & schemas
      {
        name: "GET secret space",
        method: "GET",
        path: `/api/v1/spaces/${spcSecret.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET secret space summary",
        method: "GET",
        path: `/api/v1/spaces/${spcSecret.id}/summary`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST create space",
        method: "POST",
        path: "/api/v1/spaces",
        body: { name: "Rogue Space" },
        actors: ALL_ACTORS,
      },
      {
        name: "PUT secret property schema",
        method: "PUT",
        path: "/api/v1/property-schemas",
        body: {
          entityType: "document",
          scopeType: "space",
          scopeId: spcSecret.id,
          fields: [],
        },
        actors: ALL_ACTORS,
      },
      // Tasks
      {
        name: "POST task in secret space",
        method: "POST",
        path: "/api/v1/tasks",
        body: { spaceId: spcSecret.id, title: "hack task" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST reschedule task on secret node",
        method: "POST",
        path: "/api/v1/tasks/reschedule",
        body: { taskId: secretTask.id, scheduledDate: "2026-12-31" },
        actors: ALL_ACTORS,
      },
      // Entity comments
      {
        name: "GET comment threads on secret article",
        method: "GET",
        path: `/api/v1/comments/threads?targetType=document&targetId=${secretArticle.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST comment on secret article",
        method: "POST",
        path: "/api/v1/comments",
        body: {
          targetType: "document",
          targetId: secretArticle.id,
          anchorKind: "text_quote",
          anchor: { quote: SECRET_CANARY },
          color: "amber",
        },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE allowed comment (readOnly/appendOnly/wrongKind)",
        method: "DELETE",
        path: `/api/v1/comments/${allowedComment.id}`,
        actors: ALL_ACTORS,
      },
      // Artifacts
      {
        name: "GET artifacts on secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}/artifacts`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST artifact on secret article",
        method: "POST",
        path: `/api/v1/documents/${secretArticle.id}/artifacts`,
        body: {
          title: "Evil",
          htmlSource: "<!doctype html><html><head><title>Evil</title></head><body>Evil</body></html>",
          fallbackMarkdown: "Evil fallback",
        },
        actors: ALL_ACTORS,
      },
      {
        name: "GET secret artifact",
        method: "GET",
        path: `/api/v1/artifacts/${secretArtifactRes.artifact.id}`,
        actors: ALL_ACTORS,
      },
      // Briefings (space-scoped)
      {
        name: "GET secret briefing job",
        method: "GET",
        path: `/api/v1/briefings/jobs/${secretBriefingJob.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST create briefing targeting secret space",
        method: "POST",
        path: "/api/v1/briefings/jobs",
        body: {
          name: "Rogue Briefing",
          cronExpr: "0 9 * * *",
          promptTemplate: "Summarize",
          target: { mode: "space_article", targetSpaceId: spcSecret.id },
        },
        actors: ALL_ACTORS,
      },
      // Thread bindings & steering (P1-7c)
      {
        name: "GET secret thread binding",
        method: "GET",
        path: `/api/v1/thread-bindings/${secretBinding.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST steer allowed binding (readOnly/appendOnly-no-gov/wrongKind)",
        method: "POST",
        path: `/api/v1/thread-bindings/${allowedBinding.id}/steer`,
        body: { text: "Override prompt", mode: "interrupt" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST approve secret binding",
        method: "POST",
        path: `/api/v1/thread-bindings/${secretBinding.id}/approve`,
        body: { approvalId: "apr_matrix_secret", decision: "approved" },
        actors: ALL_ACTORS,
      },
      // AI gateway (P1-7a)
      {
        name: "GET ai settings (P1-7a admin-only)",
        method: "GET",
        path: "/api/v1/ai/settings",
        actors: ALL_ACTORS,
      },
      {
        name: "PUT ai settings (admin-only)",
        method: "PUT",
        path: "/api/v1/ai/settings",
        body: { enabled: false },
        actors: ALL_ACTORS,
      },
      {
        name: "POST ai test-embedding (P1-7a admin-only)",
        method: "POST",
        path: "/api/v1/ai/test-embedding",
        body: { embeddingProvider: "local" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST ai rewrite stream with readOnly on allowed doc",
        method: "POST",
        path: "/api/v1/ai/rewrite/stream",
        body: { documentId: allowedArticle.id, action: "polish", selectedText: "Public" },
        actors: ["readOnly", "wrongKind", "revoked"],
      },
      {
        name: "POST ai rewrite stream targeting secret doc",
        method: "POST",
        path: "/api/v1/ai/rewrite/stream",
        body: { documentId: secretArticle.id, action: "polish", selectedText: "Secret" },
        actors: ALL_ACTORS,
      },
      // Audit & Governance & Admin
      {
        name: "GET admin memory diagnostics (admin-only)",
        method: "GET",
        path: "/api/v1/admin/memory-diagnostics",
        actors: ALL_ACTORS,
      },
      {
        name: "GET audit logs (admin-only)",
        method: "GET",
        path: "/api/v1/audit-logs",
        actors: ALL_ACTORS,
      },
      {
        name: "POST audit log rollback on secret doc",
        method: "POST",
        path: `/api/v1/audit-logs/${secretUpdateLog!.id}/rollback`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET audit batch rollback preview on secret batch",
        method: "GET",
        path: `/api/v1/audit/batches/${secretBatchId}/rollback-preview`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST audit batch rollback on secret batch",
        method: "POST",
        path: `/api/v1/audit/batches/${secretBatchId}/rollback`,
        body: { force: true },
        actors: ALL_ACTORS,
      },
      {
        name: "POST share-link (governance-only)",
        method: "POST",
        path: "/api/v1/share-links",
        body: { documentId: allowedClip.id },
        actors: ALL_ACTORS,
      },
      {
        name: "POST saved-view targeting secret space",
        method: "POST",
        path: "/api/v1/saved-views",
        body: { name: "Rogue View", filter: { spaceId: spcSecret.id } },
        actors: ALL_ACTORS,
      },
      {
        name: "GET tokens (admin-only)",
        method: "GET",
        path: "/api/v1/tokens",
        actors: ALL_ACTORS,
      },
      {
        name: "POST tokens (admin-only)",
        method: "POST",
        path: "/api/v1/tokens",
        body: {
          name: "escalate",
          scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST scope-rules (admin+governance-only)",
        method: "POST",
        path: "/api/v1/scope-rules",
        body: { matchType: "repo_name", pattern: "rogue-repo" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST context-packs (admin-only)",
        method: "POST",
        path: "/api/v1/context-packs",
        body: { name: "Rogue Pack", rules: {} },
        actors: ALL_ACTORS,
      },
      // Additional fail-closed routes covering 100% of /api/v1/*
      {
        name: "POST /ask targeting secret entities",
        method: "POST",
        path: "/api/v1/ask",
        body: {
          question: `What is ${SECRET_CANARY}?`,
          context: {
            mode: "entities",
            entities: [{ entityType: "document", entityId: secretArticle.id }],
          },
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /maintenance/health-scan targeting secret space",
        method: "POST",
        path: "/api/v1/maintenance/health-scan",
        body: { spaceId: spcSecret.id },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /maintenance/health-apply targeting secret space/doc",
        method: "POST",
        path: "/api/v1/maintenance/health-apply",
        body: {
          action: "create_topic_toc",
          spaceId: spcSecret.id,
          documentIds: [secretArticle.id],
          tocTitle: "Injected TOC",
        },
        actors: ALL_ACTORS,
      },
      {
        name: "GET /calendar-subscriptions (workspace-wide read required)",
        method: "GET",
        path: "/api/v1/calendar-subscriptions",
        actors: ALL_ACTORS,
      },
      {
        name: "POST /calendar-subscriptions (workspace-wide write required)",
        method: "POST",
        path: "/api/v1/calendar-subscriptions",
        body: { name: "Rogue Cal", url: "https://calendar.invalid/rogue.ics" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /calendar-subscriptions/:subscriptionId",
        method: "PATCH",
        path: `/api/v1/calendar-subscriptions/${secretCalSub.id}`,
        body: { name: "Tampered Cal" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /calendar-subscriptions/:subscriptionId",
        method: "DELETE",
        path: `/api/v1/calendar-subscriptions/${secretCalSub.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /calendar-subscriptions/:subscriptionId/refresh",
        method: "POST",
        path: `/api/v1/calendar-subscriptions/${secretCalSub.id}/refresh`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /calendar-events (workspace-wide read required)",
        method: "GET",
        path: "/api/v1/calendar-events?start=2026-01-01&end=2026-01-31",
        actors: ALL_ACTORS,
      },
      {
        name: "GET /ingest-webhooks (admin-only)",
        method: "GET",
        path: "/api/v1/ingest-webhooks",
        actors: ALL_ACTORS,
      },
      {
        name: "POST /ingest-webhooks (admin-only)",
        method: "POST",
        path: "/api/v1/ingest-webhooks",
        body: { name: "Rogue Webhook", targetSpaceId: spcAllowed.id },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /ingest-webhooks/:id (admin-only)",
        method: "PATCH",
        path: `/api/v1/ingest-webhooks/${secretWebhook.webhook.id}`,
        body: { enabled: false },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /ingest-webhooks/:id (admin-only)",
        method: "DELETE",
        path: `/api/v1/ingest-webhooks/${secretWebhook.webhook.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /rss-feeds targeting secret space",
        method: "POST",
        path: "/api/v1/rss-feeds",
        body: {
          title: "Rogue Feed",
          url: "https://feeds.invalid/rogue.xml",
          targetSpaceId: spcSecret.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /rss-feeds/:id targeting secret feed",
        method: "PATCH",
        path: `/api/v1/rss-feeds/${secretFeed.id}`,
        body: { title: "Tampered Feed" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /rss-feeds/:id targeting secret feed",
        method: "DELETE",
        path: `/api/v1/rss-feeds/${secretFeed.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /rss-feeds/:id/sync targeting secret feed",
        method: "POST",
        path: `/api/v1/rss-feeds/${secretFeed.id}/sync`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /ingest/audio targeting secret space",
        method: "POST",
        path: "/api/v1/ingest/audio",
        body: {
          filename: "memo.webm",
          mimeType: "audio/webm",
          contentBase64: Buffer.from("fake-audio").toString("base64"),
          spaceId: spcSecret.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /import/preview targeting secret space",
        method: "POST",
        path: "/api/v1/import/preview",
        body: {
          format: "obsidian",
          payloadText: "# Rogue Import",
          targetSpaceId: spcSecret.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /import/commit targeting secret space",
        method: "POST",
        path: "/api/v1/import/commit",
        body: {
          format: "obsidian",
          payloadText: "# Rogue Import",
          targetSpaceId: spcSecret.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /documents/import-docx targeting secret space",
        method: "POST",
        path: "/api/v1/documents/import-docx",
        body: {
          filename: "rogue.docx",
          contentBase64: sampleDocxBase64,
          spaceId: spcSecret.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /pdf/upload targeting secret space",
        method: "POST",
        path: "/api/v1/pdf/upload",
        body: {
          filename: "rogue.pdf",
          contentBase64: Buffer.from(buildMinimalPdfBytes("Rogue")).toString("base64"),
          spaceId: spcSecret.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "GET /documents/:id/pdf-asset for secret PDF doc",
        method: "GET",
        path: `/api/v1/documents/${secretPdfUpload.document.id}/pdf-asset`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /pdf-assets/:assetId for secret PDF asset",
        method: "GET",
        path: `/api/v1/pdf-assets/${secretPdfUpload.asset.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /pdf-assets/:assetId/file for secret PDF asset",
        method: "GET",
        path: `/api/v1/pdf-assets/${secretPdfUpload.asset.id}/file`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /pdf-assets/:assetId/annotations on secret PDF asset",
        method: "POST",
        path: `/api/v1/pdf-assets/${secretPdfUpload.asset.id}/annotations`,
        body: {
          page: 1,
          rects: [{ x: 0.1, y: 0.1, width: 0.1, height: 0.05 }],
          quote: "hack",
          color: "amber",
        },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /pdf-assets/:assetId/annotations/:annotationId on secret PDF asset",
        method: "PATCH",
        path: `/api/v1/pdf-assets/${secretPdfUpload.asset.id}/annotations/${secretPdfAnnotation.annotation.id}`,
        body: { noteMarkdown: "tampered" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /pdf-assets/:assetId/annotations/:annotationId on secret PDF asset",
        method: "DELETE",
        path: `/api/v1/pdf-assets/${secretPdfUpload.asset.id}/annotations/${secretPdfAnnotation.annotation.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /pdf-assets/:assetId/distill-page on secret PDF asset",
        method: "POST",
        path: `/api/v1/pdf-assets/${secretPdfUpload.asset.id}/distill-page`,
        body: { page: 1 },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /wake/:id/ack on secret wake event",
        method: "POST",
        path: `/api/v1/wake/${secretWakeId}/ack`,
        body: { status: "acked" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /artifacts/:id on secret artifact",
        method: "PATCH",
        path: `/api/v1/artifacts/${secretArtifactRes.artifact.id}`,
        body: { title: "Tampered", ifMatchSha256: secretArtifactRes.artifact.sha256 },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /artifacts/:id on secret artifact",
        method: "DELETE",
        path: `/api/v1/artifacts/${secretArtifactRes.artifact.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /artifacts/:id/sandbox-ticket on secret artifact",
        method: "POST",
        path: `/api/v1/artifacts/${secretArtifactRes.artifact.id}/sandbox-ticket`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /artifacts/:id/comments on secret artifact",
        method: "POST",
        path: `/api/v1/artifacts/${secretArtifactRes.artifact.id}/comments`,
        body: { handoffNote: "hack" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /briefings/jobs/:id on secret briefing job",
        method: "PATCH",
        path: `/api/v1/briefings/jobs/${secretBriefingJob.id}`,
        body: { name: "Tampered" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /briefings/jobs/:id on secret briefing job",
        method: "DELETE",
        path: `/api/v1/briefings/jobs/${secretBriefingJob.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /briefings/jobs/:id/run on secret briefing job",
        method: "POST",
        path: `/api/v1/briefings/jobs/${secretBriefingJob.id}/run`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /briefings/runs/:runId/dismiss on secret briefing run",
        method: "POST",
        path: `/api/v1/briefings/runs/${secretBriefingRun.id}/dismiss`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /attachments/:id/extract-text on secret attachment",
        method: "POST",
        path: `/api/v1/attachments/${secretAtt.attachment.id}/extract-text`,
        body: { extractedText: "tampered" },
        actors: ALL_ACTORS,
      },
      {
        name: "GET /audit-batches (admin-only)",
        method: "GET",
        path: "/api/v1/audit-batches",
        actors: ALL_ACTORS,
      },
      {
        name: "POST /clips/ingest-url targeting secret space",
        method: "POST",
        path: "/api/v1/clips/ingest-url",
        body: { url: "https://example.com/article", spaceId: spcSecret.id },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /context-packs/:id (admin-only)",
        method: "PATCH",
        path: `/api/v1/context-packs/${matrixPack.id}`,
        body: { name: "Tampered Pack" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /context-packs/:id (admin-only)",
        method: "DELETE",
        path: `/api/v1/context-packs/${matrixPack.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /documents/daily/:date (daily space outside spcAllowed)",
        method: "GET",
        path: `/api/v1/documents/daily/${todayLocalDateString()}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /documents/daily/:date (daily space outside spcAllowed)",
        method: "POST",
        path: `/api/v1/documents/daily/${todayLocalDateString()}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /documents/:id/related on secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}/related`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /documents/:id/revisions/diff on secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}/revisions/diff?from=1&to=2`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /documents/:id/read-agent-update on secret article",
        method: "POST",
        path: `/api/v1/documents/${secretArticle.id}/read-agent-update`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /documents/:id/link-target on secret article",
        method: "POST",
        path: `/api/v1/documents/${secretArticle.id}/link-target`,
        body: { targetDocumentId: allowedArticle.id },
        actors: ALL_ACTORS,
      },
      {
        name: "GET /comments/:id on secret comment",
        method: "GET",
        path: `/api/v1/comments/${secretComment.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /comments/:id/replies on secret comment",
        method: "POST",
        path: `/api/v1/comments/${secretComment.id}/replies`,
        body: { bodyMarkdown: "hack" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /comments/:id on secret comment",
        method: "PATCH",
        path: `/api/v1/comments/${secretComment.id}`,
        body: { color: "rose" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /comments/:id/dispatch on secret comment",
        method: "POST",
        path: `/api/v1/comments/${secretComment.id}/dispatch`,
        body: { promptOverride: "exfiltrate" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /outline-nodes/:id/mirror on secret node",
        method: "POST",
        path: `/api/v1/outline-nodes/${secretNode.id}/mirror`,
        body: { targetDocumentId: allowedOutline.id },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /outline-nodes/:id/move on secret node",
        method: "POST",
        path: `/api/v1/outline-nodes/${secretNode.id}/move`,
        body: { parentNodeId: null, sortOrder: 1000 },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /outline-nodes/:id/promote on secret node",
        method: "POST",
        path: `/api/v1/outline-nodes/${secretNode.id}/promote`,
        body: { targetSpaceId: spcSecret.id },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /outline-nodes/rollover from secret outline",
        method: "POST",
        path: "/api/v1/outline-nodes/rollover",
        body: { fromDocumentId: secretOutline.id, toDocumentId: allowedOutline.id },
        actors: ALL_ACTORS,
      },
      {
        name: "GET /public-sites (admin-only)",
        method: "GET",
        path: "/api/v1/public-sites",
        actors: ALL_ACTORS,
      },
      {
        name: "POST /public-sites/preview (admin-only)",
        method: "POST",
        path: "/api/v1/public-sites/preview",
        body: {
          sourceType: "space",
          sourceId: spcAllowed.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /public-sites (admin-only)",
        method: "POST",
        path: "/api/v1/public-sites",
        body: {
          title: "Rogue Garden",
          slug: "rogue-garden",
          sourceType: "space",
          sourceId: spcAllowed.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /public-sites/:id (admin-only)",
        method: "PATCH",
        path: `/api/v1/public-sites/${secretPublicSite.id}`,
        body: { title: "Tampered Garden" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /public-sites/:id (admin-only)",
        method: "DELETE",
        path: `/api/v1/public-sites/${secretPublicSite.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /public-sites/:id/export.zip (admin-only)",
        method: "GET",
        path: `/api/v1/public-sites/${secretPublicSite.id}/export.zip`,
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /saved-views/:id (admin-only)",
        method: "PATCH",
        path: `/api/v1/saved-views/${secretSavedView.id}`,
        body: { name: "Tampered View" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /saved-views/:id (admin-only)",
        method: "DELETE",
        path: `/api/v1/saved-views/${secretSavedView.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /scope-rules/:id (admin-only)",
        method: "PATCH",
        path: `/api/v1/scope-rules/${secretScopeRule.id}`,
        body: { pattern: "tampered" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /scope-rules/:id (admin-only)",
        method: "DELETE",
        path: `/api/v1/scope-rules/${secretScopeRule.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /search/reindex (admin-only)",
        method: "POST",
        path: "/api/v1/search/reindex",
        actors: ALL_ACTORS,
      },
      {
        name: "GET /share-links (governance/secret doc)",
        method: "GET",
        path: `/api/v1/share-links?documentId=${secretArticle.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /share-links/:id (governance-only)",
        method: "DELETE",
        path: `/api/v1/share-links/${secretShareLink.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /spaces/:id for secret space",
        method: "PATCH",
        path: `/api/v1/spaces/${spcSecret.id}`,
        body: { name: "Tampered Space" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /spaces/:id/archive for secret space",
        method: "POST",
        path: `/api/v1/spaces/${spcSecret.id}/archive`,
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /tasks/:id on secret task",
        method: "PATCH",
        path: `/api/v1/tasks/${secretTask.id}`,
        body: { title: "Tampered Task" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/batch on secret task",
        method: "POST",
        path: "/api/v1/tasks/batch",
        body: { taskIds: [secretTask.id], title: "Tampered" },
        actors: ALL_ACTORS,
      },
      {
        name: "GET /tasks/:id on secret task",
        method: "GET",
        path: `/api/v1/tasks/${secretTask.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /tasks/:id on secret task",
        method: "DELETE",
        path: `/api/v1/tasks/${secretTask.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/restore on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/restore`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/complete on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/complete`,
        body: { completed: true },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/reorder on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/reorder`,
        body: { orderKey: "a0" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/delegate on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/delegate`,
        body: { adeKind: "codex" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/release-delegate on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/release-delegate`,
        body: { reason: "done" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/cancel-delegate on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/cancel-delegate`,
        body: { force: true },
        actors: ALL_ACTORS,
      },
      {
        name: "GET /tasks/:id/subtasks on secret task",
        method: "GET",
        path: `/api/v1/tasks/${secretTask.id}/subtasks`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /tasks/:id/assignments on secret task",
        method: "GET",
        path: `/api/v1/tasks/${secretTask.id}/assignments`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/assignments on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/assignments`,
        body: { assigneeId: "usr_local_owner" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/unassign on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/unassign`,
        body: { reason: "reassigned" },
        actors: ALL_ACTORS,
      },
      {
        name: "GET /tasks/:id/reminders on secret task",
        method: "GET",
        path: `/api/v1/tasks/${secretTask.id}/reminders`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/reminders on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/reminders`,
        body: { fireAt: "2026-12-31T10:00:00.000Z", channel: "in_app" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /task-reminders/:id on secret reminder",
        method: "DELETE",
        path: `/api/v1/task-reminders/${secretReminder.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /task-reminders/claim-due (user-only atomic polling)",
        method: "POST",
        path: "/api/v1/task-reminders/claim-due",
        body: {},
        actors: ALL_ACTORS,
      },
      {
        name: "GET /tasks/:id/focus-sessions on secret task",
        method: "GET",
        path: `/api/v1/tasks/${secretTask.id}/focus-sessions`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tasks/:id/focus-sessions on secret task",
        method: "POST",
        path: `/api/v1/tasks/${secretTask.id}/focus-sessions`,
        body: { mode: "pomodoro" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /focus-sessions/:id/stop on secret focus session",
        method: "POST",
        path: `/api/v1/focus-sessions/${secretFocusSession.id}/stop`,
        body: { actualSeconds: 60, completed: true },
        actors: ALL_ACTORS,
      },
      // Projects & Milestones & Workflow states & Entity Kernel routes
      {
        name: "GET /projects/:id on secret project",
        method: "GET",
        path: `/api/v1/projects/${secretProject.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /projects in secret space",
        method: "POST",
        path: "/api/v1/projects",
        body: { spaceId: spcSecret.id, name: "Hack Project" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /projects/:id on secret project",
        method: "PATCH",
        path: `/api/v1/projects/${secretProject.id}`,
        body: { name: "Tampered Project" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /projects/:id/archive on secret project",
        method: "POST",
        path: `/api/v1/projects/${secretProject.id}/archive`,
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /projects/:id on secret project",
        method: "DELETE",
        path: `/api/v1/projects/${secretProject.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /projects/:id/milestones on secret project",
        method: "GET",
        path: `/api/v1/projects/${secretProject.id}/milestones`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /projects/:id/milestones on secret project",
        method: "POST",
        path: `/api/v1/projects/${secretProject.id}/milestones`,
        body: { name: "Hack Milestone" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /milestones/:id on secret milestone",
        method: "PATCH",
        path: `/api/v1/milestones/${secretMilestone.id}`,
        body: { name: "Tampered Milestone" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /milestones/:id on secret milestone",
        method: "DELETE",
        path: `/api/v1/milestones/${secretMilestone.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /projects/:id/guidance on secret project",
        method: "GET",
        path: `/api/v1/projects/${secretProject.id}/guidance`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /workflow-states on secret space",
        method: "POST",
        path: "/api/v1/workflow-states",
        body: { scopeType: "space", scopeId: spcSecret.id, name: "Hack", category: "started" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /workflow-states/reorder on secret state",
        method: "POST",
        path: "/api/v1/workflow-states/reorder",
        body: { stateIds: [secretWorkflowState.id] },
        actors: ALL_ACTORS,
      },
      {
        name: "GET /workflow-states/:id on secret state",
        method: "GET",
        path: `/api/v1/workflow-states/${secretWorkflowState.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /workflow-states/:id on secret state",
        method: "PATCH",
        path: `/api/v1/workflow-states/${secretWorkflowState.id}`,
        body: { name: "Tampered State" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /workflow-states/:id on secret state",
        method: "DELETE",
        path: `/api/v1/workflow-states/${secretWorkflowState.id}`,
        body: { fallbackStateId: "wst_fallback_matrix1" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /entity-links targeting secret article",
        method: "POST",
        path: "/api/v1/entity-links",
        body: {
          srcType: "document",
          srcId: secretArticle.id,
          dstType: "task",
          dstId: secretTask.id,
        },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /entity-links/:id on secret link",
        method: "PATCH",
        path: `/api/v1/entity-links/${secretEntityLink.id}`,
        body: { relationKind: "blocks" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /entity-links/:id on secret link",
        method: "DELETE",
        path: `/api/v1/entity-links/${secretEntityLink.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /entity-tags on secret article",
        method: "POST",
        path: "/api/v1/entity-tags",
        body: { entityType: "document", entityId: secretArticle.id, tagKey: "hack" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /entity-tags on secret article",
        method: "DELETE",
        path: "/api/v1/entity-tags",
        body: { entityType: "document", entityId: secretArticle.id, tagKey: "secret" },
        actors: ALL_ACTORS,
      },
      {
        name: "PUT /entity-tags/replace on secret article",
        method: "PUT",
        path: "/api/v1/entity-tags/replace",
        body: { targetType: "document", targetId: secretArticle.id, tags: ["hack"] },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /property-schemas on secret space",
        method: "POST",
        path: "/api/v1/property-schemas",
        body: { entityType: "document", scopeType: "space", scopeId: spcSecret.id, fields: [] },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /property-schemas/:id on secret schema",
        method: "DELETE",
        path: `/api/v1/property-schemas/${secretPropertySchema.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /documents/:id/attest on secret article",
        method: "POST",
        path: `/api/v1/documents/${secretArticle.id}/attest`,
        body: {},
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings/:id/activities on secret binding",
        method: "POST",
        path: `/api/v1/thread-bindings/${secretBinding.id}/activities`,
        body: { kind: "thought", summary: "hack" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings/:id/release on secret binding",
        method: "POST",
        path: `/api/v1/thread-bindings/${secretBinding.id}/release`,
        body: { status: "completed" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings/:id/cancel on secret binding",
        method: "POST",
        path: `/api/v1/thread-bindings/${secretBinding.id}/cancel`,
        body: { reason: "hack" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings/:id/retry on secret binding",
        method: "POST",
        path: `/api/v1/thread-bindings/${secretBinding.id}/retry`,
        body: {},
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings/:id/undo-approval on secret binding",
        method: "POST",
        path: `/api/v1/thread-bindings/${secretBinding.id}/undo-approval`,
        body: {},
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings/:id/complete on secret binding",
        method: "POST",
        path: `/api/v1/thread-bindings/${secretBinding.id}/complete`,
        body: {},
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings/:id/archive on secret binding",
        method: "POST",
        path: `/api/v1/thread-bindings/${secretBinding.id}/archive`,
        body: {},
        actors: ALL_ACTORS,
      },
      {
        name: "POST /templates (admin-only)",
        method: "POST",
        path: "/api/v1/templates",
        body: { name: "Rogue Template", kind: "article", contentMarkdown: "# Rogue" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /templates/:id (admin-only)",
        method: "PATCH",
        path: `/api/v1/templates/${secretTemplate.id}`,
        body: { name: "Tampered Template" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /templates/:id (admin-only)",
        method: "DELETE",
        path: `/api/v1/templates/${secretTemplate.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /templates/:id/apply targeting secret space",
        method: "POST",
        path: `/api/v1/templates/${defaultArticleTemplateId}/apply`,
        body: { spaceId: spcSecret.id, title: "Injected From Template" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings on secret article",
        method: "POST",
        path: "/api/v1/thread-bindings",
        body: {
          target: { entityType: "document", entityId: secretArticle.id },
          adeKind: "codex",
          externalThreadId: "thr_matrix_hack",
          title: "Hack",
        },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /thread-bindings/:id on secret binding",
        method: "PATCH",
        path: `/api/v1/thread-bindings/${secretBinding.id}`,
        body: { title: "Tampered" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /thread-bindings/:id on secret binding",
        method: "DELETE",
        path: `/api/v1/thread-bindings/${secretBinding.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings/:id/claim on secret binding",
        method: "POST",
        path: `/api/v1/thread-bindings/${secretBinding.id}/claim`,
        body: { externalThreadId: "thr_hack", status: "running" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /thread-bindings/request-decision on secret article",
        method: "POST",
        path: "/api/v1/thread-bindings/request-decision",
        body: { targetType: "document", targetId: secretArticle.id, question: "Leak?" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /tokens/:id (admin-only)",
        method: "PATCH",
        path: `/api/v1/tokens/${targetTokenToMutate.token.id}`,
        body: { name: "Tampered Token" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /tokens/:id/revoke (admin-only)",
        method: "POST",
        path: `/api/v1/tokens/${targetTokenToMutate.token.id}/revoke`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /calendar/feed-token (admin-governed only)",
        method: "POST",
        path: "/api/v1/calendar/feed-token",
        body: {},
        actors: ALL_ACTORS,
      },
      {
        name: "POST /embed/command targeting secret article",
        method: "POST",
        path: "/api/v1/embed/command",
        body: {
          message: {
            protocol: INKADE_EMBED_PROTOCOL,
            type: "host.goto_anchor",
            payload: { documentId: secretArticle.id },
          },
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /embed/shell-event targeting secret article",
        method: "POST",
        path: "/api/v1/embed/shell-event",
        body: {
          message: {
            protocol: INKADE_EMBED_PROTOCOL,
            type: "inkade.place_changed",
            payload: { documentId: secretArticle.id },
          },
        },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /viewer-context targeting secret article",
        method: "POST",
        path: "/api/v1/viewer-context",
        body: { documentId: secretArticle.id, viewMode: "editor" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST /workspaces blocked for API tokens",
        method: "POST",
        path: "/api/v1/workspaces",
        body: { name: "Token Workspace" },
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /workspaces/:id blocked for API tokens",
        method: "PATCH",
        path: `/api/v1/workspaces/${DEFAULT_WORKSPACE_ID}`,
        body: { name: "Renamed By Token" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /workspaces/:id blocked for API tokens",
        method: "DELETE",
        path: `/api/v1/workspaces/${DEFAULT_WORKSPACE_ID}`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /workspaces/:id/members blocked for API tokens",
        method: "GET",
        path: `/api/v1/workspaces/${DEFAULT_WORKSPACE_ID}/members`,
        actors: ALL_ACTORS,
      },
      {
        name: "PATCH /workspaces/:id/members/:userId blocked for API tokens",
        method: "PATCH",
        path: `/api/v1/workspaces/${DEFAULT_WORKSPACE_ID}/members/usr_local_owner`,
        body: { role: "viewer" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /workspaces/:id/members/:userId blocked for API tokens",
        method: "DELETE",
        path: `/api/v1/workspaces/${DEFAULT_WORKSPACE_ID}/members/usr_local_owner`,
        actors: ALL_ACTORS,
      },
      {
        name: "GET /workspaces/:id/invitations blocked for API tokens",
        method: "GET",
        path: `/api/v1/workspaces/${DEFAULT_WORKSPACE_ID}/invitations`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /workspaces/:id/invitations blocked for API tokens",
        method: "POST",
        path: `/api/v1/workspaces/${DEFAULT_WORKSPACE_ID}/invitations`,
        body: { email: "invite@example.com", role: "viewer" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /workspaces/:id/invitations/:invitationId blocked for API tokens",
        method: "DELETE",
        path: `/api/v1/workspaces/${DEFAULT_WORKSPACE_ID}/invitations/winv_matrix_1`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST /invitations/:token/accept blocked for API tokens",
        method: "POST",
        path: "/api/v1/invitations/winv_matrix_token_123456/accept",
        actors: ALL_ACTORS,
      },
      {
        name: "GET /account/sessions blocked for API tokens",
        method: "GET",
        path: "/api/v1/account/sessions",
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE /account/sessions/:sessionId blocked for API tokens",
        method: "DELETE",
        path: "/api/v1/account/sessions/ses_matrix_1",
        actors: ALL_ACTORS,
      },
      {
        name: "POST /account/change-password blocked for API tokens",
        method: "POST",
        path: "/api/v1/account/change-password",
        body: { currentPassword: "OldPassword1!", newPassword: "NewPassword1!" },
        actors: ALL_ACTORS,
      },
    ];

    // Collected so one run reports every contract drift instead of only the first one.
    const breaches: string[] = [];
    const registeredApiV1Routes = instance.app.routes
      .filter((r) => r.method !== "ALL" && r.path.startsWith("/api/v1/"))
      .map((r) => ({ method: r.method.toUpperCase(), path: r.path }));
    const exercisedApiV1Routes = new Set<string>();
    const trackedFetch = async (
      method: string,
      path: string,
      init?: RequestInit,
    ): Promise<Response> => {
      const matched = matchRegisteredApiV1Route(method, path, registeredApiV1Routes);
      if (matched) {
        exercisedApiV1Routes.add(matched);
      }
      return await fetch(`${baseUrl}${path}`, { ...init, method });
    };

    // Restricted tokens must not distinguish "exists outside my scope" from "does not exist".
    // These cases intentionally changed from 403 FORBIDDEN to 404 NOT_FOUND so the response is
    // indistinguishable from an absent :id; visible-resource permission denials stay 403.
    const RESTRICTED_SCOPE_ACTORS: ReadonlySet<ActorKey> = new Set([
      "readOnly",
      "appendOnly",
      "wrongKind",
    ]);
    const hiddenResourceNotFoundActors: ReadonlyMap<string, ReadonlySet<ActorKey>> = new Map([
      ["GET secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET allowed article with wrongKind (task-only)", new Set(["wrongKind"])],
      ["PATCH allowed article (readOnly/appendOnly/wrongKind/revoked)", new Set(["wrongKind"])],
      ["DELETE allowed article soft_delete", new Set(["wrongKind"])],
      ["DELETE allowed clip hard_delete (denyHardDelete)", new Set(["wrongKind"])],
      ["GET revisions of secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET outline nodes of secret outline", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST trash secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST restore secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET backlinks of secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET unlinked-mentions of secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET graph of secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET export markdown of secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET secret attachment metadata", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET orphan attachment metadata (P1-4 fail-closed)", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET secret attachment download", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET orphan attachment download (P1-4 fail-closed)", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST upload attachment to secret article", new Set(["appendOnly", "wrongKind"])],
      ["GET secret space", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["PUT secret property schema", new Set(["appendOnly", "wrongKind"])],
      ["POST task in secret space", new Set(["appendOnly", "wrongKind"])],
      ["POST reschedule task on secret node", new Set(["appendOnly", "wrongKind"])],
      ["GET comment threads on secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST comment on secret article", new Set(["appendOnly", "wrongKind"])],
      ["DELETE allowed comment (readOnly/appendOnly/wrongKind)", new Set(["wrongKind"])],
      ["GET artifacts on secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST artifact on secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET secret artifact", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET secret thread binding", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST steer allowed binding (readOnly/appendOnly-no-gov/wrongKind)", new Set(["wrongKind"])],
      ["POST approve secret binding", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST ai rewrite stream with readOnly on allowed doc", new Set(["wrongKind"])],
      ["POST ai rewrite stream targeting secret doc", new Set(["appendOnly", "wrongKind"])],
      ["POST audit log rollback on secret doc", RESTRICTED_SCOPE_ACTORS],
      ["POST audit batch rollback on secret batch", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST saved-view targeting secret space", new Set(["appendOnly", "wrongKind"])],
      ["PATCH /saved-views/:id (admin-only)", new Set(["appendOnly", "wrongKind"])],
      ["DELETE /saved-views/:id (admin-only)", new Set(["appendOnly", "wrongKind"])],
      ["POST /ask targeting secret entities", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /maintenance/health-apply targeting secret space/doc", new Set(["appendOnly", "wrongKind"])],
      ["GET /documents/:id/pdf-asset for secret PDF doc", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /wake/:id/ack on secret wake event", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["PATCH /artifacts/:id on secret artifact", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["DELETE /artifacts/:id on secret artifact", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /artifacts/:id/sandbox-ticket on secret artifact", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /artifacts/:id/comments on secret artifact", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET /documents/:id/related on secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET /documents/:id/revisions/diff on secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /documents/:id/read-agent-update on secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET /comments/:id on secret comment", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /comments/:id/replies on secret comment", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["PATCH /comments/:id on secret comment", new Set(["appendOnly", "wrongKind"])],
      ["POST /comments/:id/dispatch on secret comment", new Set(["appendOnly", "wrongKind"])],
      ["POST /outline-nodes/:id/promote on secret node", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["GET /share-links (governance/secret doc)", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["PATCH /tasks/:id on secret task", new Set(["appendOnly", "wrongKind"])],
      ["POST /tasks/batch on secret task", new Set(["appendOnly", "wrongKind"])],
      ["POST /thread-bindings on secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["PATCH /thread-bindings/:id on secret binding", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["DELETE /thread-bindings/:id on secret binding", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /thread-bindings/:id/claim on secret binding", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /thread-bindings/request-decision on secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /embed/command targeting secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /embed/shell-event targeting secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      ["POST /viewer-context targeting secret article", new Set(["readOnly", "appendOnly", "wrongKind"])],
      // Hidden-resource endpoints hardened by the existence-oracle kill switch (all restricted
      // actors get the same 404 a genuinely absent id returns).
      ["DELETE /briefings/jobs/:id on secret briefing job", RESTRICTED_SCOPE_ACTORS],
      ["DELETE /pdf-assets/:assetId/annotations/:annotationId on secret PDF asset", RESTRICTED_SCOPE_ACTORS],
      ["DELETE secret outline node", RESTRICTED_SCOPE_ACTORS],
      ["GET /documents/daily/:date (daily space outside spcAllowed)", RESTRICTED_SCOPE_ACTORS],
      ["POST /documents/daily/:date (daily space outside spcAllowed)", new Set(["appendOnly", "wrongKind"])],
      ["GET /pdf-assets/:assetId for secret PDF asset", RESTRICTED_SCOPE_ACTORS],
      ["GET /pdf-assets/:assetId/file for secret PDF asset", RESTRICTED_SCOPE_ACTORS],
      ["GET secret briefing job", RESTRICTED_SCOPE_ACTORS],
      ["GET secret space summary", RESTRICTED_SCOPE_ACTORS],
      ["POST /attachments/:id/bind to secret article", new Set(["appendOnly", "wrongKind"])],
      ["POST /attachments/:id/unbind from secret article", new Set(["appendOnly", "wrongKind"])],
      ["GET /tasks/:id on secret task", RESTRICTED_SCOPE_ACTORS],
      ["DELETE /tasks/:id on secret task", new Set(["appendOnly", "wrongKind"])],
      ["POST /tasks/:id/restore on secret task", new Set(["appendOnly", "wrongKind"])],
      ["POST /tasks/:id/complete on secret task", new Set(["appendOnly", "wrongKind"])],
      ["POST /tasks/:id/reorder on secret task", new Set(["appendOnly", "wrongKind"])],
      ["POST /tasks/:id/delegate on secret task", new Set(["appendOnly", "wrongKind"])],
      ["POST /tasks/:id/release-delegate on secret task", new Set(["appendOnly", "wrongKind"])],
      ["POST /tasks/:id/cancel-delegate on secret task", new Set(["appendOnly", "wrongKind"])],
      ["GET /tasks/:id/subtasks on secret task", RESTRICTED_SCOPE_ACTORS],
      ["GET /tasks/:id/assignments on secret task", RESTRICTED_SCOPE_ACTORS],
      ["POST /tasks/:id/assignments on secret task", new Set(["appendOnly", "wrongKind"])],
      ["POST /tasks/:id/unassign on secret task", new Set(["appendOnly", "wrongKind"])],
      ["GET /tasks/:id/reminders on secret task", RESTRICTED_SCOPE_ACTORS],
      ["POST /tasks/:id/reminders on secret task", new Set(["appendOnly", "wrongKind"])],
      ["GET /tasks/:id/focus-sessions on secret task", RESTRICTED_SCOPE_ACTORS],
      ["GET /projects/:id on secret project", RESTRICTED_SCOPE_ACTORS],
      ["GET audit batch rollback preview on secret batch", RESTRICTED_SCOPE_ACTORS],
      ["POST /projects in secret space", new Set(["appendOnly", "wrongKind"])],
      ["PATCH /projects/:id on secret project", new Set(["appendOnly", "wrongKind"])],
      ["POST /projects/:id/archive on secret project", new Set(["appendOnly", "wrongKind"])],
      ["DELETE /projects/:id on secret project", RESTRICTED_SCOPE_ACTORS],
      ["GET /projects/:id/milestones on secret project", RESTRICTED_SCOPE_ACTORS],
      ["POST /projects/:id/milestones on secret project", new Set(["appendOnly", "wrongKind"])],
      ["PATCH /milestones/:id on secret milestone", new Set(["appendOnly", "wrongKind"])],
      ["DELETE /milestones/:id on secret milestone", new Set(["appendOnly", "wrongKind"])],
      ["GET /projects/:id/guidance on secret project", RESTRICTED_SCOPE_ACTORS],
      ["POST /workflow-states on secret space", new Set(["appendOnly", "wrongKind"])],
      ["POST /workflow-states/reorder on secret state", RESTRICTED_SCOPE_ACTORS],
      ["GET /workflow-states/:id on secret state", RESTRICTED_SCOPE_ACTORS],
      ["PATCH /workflow-states/:id on secret state", RESTRICTED_SCOPE_ACTORS],
      ["DELETE /workflow-states/:id on secret state", RESTRICTED_SCOPE_ACTORS],
      ["POST /entity-links targeting secret article", new Set(["appendOnly", "wrongKind"])],
      ["PATCH /entity-links/:id on secret link", new Set(["appendOnly", "wrongKind"])],
      ["DELETE /entity-links/:id on secret link", new Set(["appendOnly", "wrongKind"])],
      ["POST /entity-tags on secret article", new Set(["appendOnly", "wrongKind"])],
      ["DELETE /entity-tags on secret article", new Set(["appendOnly", "wrongKind"])],
      ["PUT /entity-tags/replace on secret article", new Set(["appendOnly", "wrongKind"])],
      ["POST /property-schemas on secret space", new Set(["appendOnly", "wrongKind"])],
      ["DELETE /property-schemas/:id on secret schema", RESTRICTED_SCOPE_ACTORS],
      ["POST /thread-bindings/:id/activities on secret binding", RESTRICTED_SCOPE_ACTORS],
      ["POST /thread-bindings/:id/release on secret binding", RESTRICTED_SCOPE_ACTORS],
      ["POST /thread-bindings/:id/cancel on secret binding", new Set(["appendOnly", "wrongKind"])],
      ["POST /thread-bindings/:id/retry on secret binding", RESTRICTED_SCOPE_ACTORS],
      ["POST /thread-bindings/:id/undo-approval on secret binding", RESTRICTED_SCOPE_ACTORS],
      ["POST /thread-bindings/:id/complete on secret binding", RESTRICTED_SCOPE_ACTORS],
      ["POST /thread-bindings/:id/archive on secret binding", RESTRICTED_SCOPE_ACTORS],
      ["PATCH /briefings/jobs/:id on secret briefing job", RESTRICTED_SCOPE_ACTORS],
      ["PATCH /pdf-assets/:assetId/annotations/:annotationId on secret PDF asset", RESTRICTED_SCOPE_ACTORS],
      ["PATCH secret clip", RESTRICTED_SCOPE_ACTORS],
      ["PATCH secret outline node", RESTRICTED_SCOPE_ACTORS],
      ["POST /attachments/:id/extract-text on secret attachment", RESTRICTED_SCOPE_ACTORS],
      ["POST /briefings/jobs/:id/run on secret briefing job", RESTRICTED_SCOPE_ACTORS],
      ["POST /clips/ingest-url targeting secret space", RESTRICTED_SCOPE_ACTORS],
      ["POST /documents/:id/link-target on secret article", RESTRICTED_SCOPE_ACTORS],
      ["POST /documents/:id/handoff on secret clip", RESTRICTED_SCOPE_ACTORS],
      ["POST /documents/:id/handoff targeting secret space", new Set(["wrongKind"])],
      ["POST /documents/:id/handoff append to secret outline", new Set(["wrongKind"])],
      ["POST /outline-nodes/:id/mirror on secret node", RESTRICTED_SCOPE_ACTORS],
      ["POST /outline-nodes/:id/move on secret node", RESTRICTED_SCOPE_ACTORS],
      ["POST /outline-nodes/rollover from secret outline", RESTRICTED_SCOPE_ACTORS],
      ["POST /pdf-assets/:assetId/annotations on secret PDF asset", RESTRICTED_SCOPE_ACTORS],
      ["POST /pdf-assets/:assetId/distill-page on secret PDF asset", RESTRICTED_SCOPE_ACTORS],
      ["POST /pdf/upload targeting secret space", RESTRICTED_SCOPE_ACTORS],
      ["POST /templates/:id/apply targeting secret space", RESTRICTED_SCOPE_ACTORS],
      ["POST batch outline mutate on secret outline", RESTRICTED_SCOPE_ACTORS],
      ["POST create doc in secret space / wrongKind article", RESTRICTED_SCOPE_ACTORS],
      ["POST outline node on secret outline", RESTRICTED_SCOPE_ACTORS],
      ["POST patch-section on secret article", RESTRICTED_SCOPE_ACTORS],
      ["POST restore revision on secret article", RESTRICTED_SCOPE_ACTORS],
      ["POST scaffold doc in secret space", RESTRICTED_SCOPE_ACTORS],
    ]);

    for (const testCase of restDeniedCases) {
      for (const actor of testCase.actors) {
        const res = await trackedFetch(testCase.method, testCase.path, {
          headers: {
            authorization: `Bearer ${tokenByActor[actor]}`,
            ...(testCase.body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(testCase.body !== undefined ? { body: JSON.stringify(testCase.body) } : {}),
        });
        const hiddenNotFound =
          actor !== "revoked" &&
          hiddenResourceNotFoundActors.get(testCase.name)?.has(actor) === true;
        const expectedStatus = actor === "revoked" ? 401 : hiddenNotFound ? 404 : 403;
        if (res.status !== expectedStatus) {
          const text = await res.text();
          breaches.push(
            `status [${testCase.name}] actor=${actor}: expected ${expectedStatus}, got ${res.status} (${text})`,
          );
          continue;
        }
        if (hiddenNotFound) {
          const rawText = await res.text();
          let body: { readonly error?: { readonly code?: string } } | null = null;
          try {
            body = JSON.parse(rawText) as { readonly error?: { readonly code?: string } };
          } catch {
            breaches.push(
              `existence leak [${testCase.name}] actor=${actor}: non-JSON 404 body (${rawText})`,
            );
            continue;
          }
          if (body.error?.code !== "NOT_FOUND") {
            breaches.push(
              `existence leak [${testCase.name}] actor=${actor}: expected NOT_FOUND, got ${String(body.error?.code)}`,
            );
          }
        }
      }
    }

    expect(breaches).toEqual([]);

    // Table-driven REST scope-isolated list/search/export/viewer endpoints
    const assertContextPackClean = (raw: string, actor: Exclude<ActorKey, "revoked">) => {
      expect(raw).not.toContain(SECRET_CANARY);
      const parsed = JSON.parse(raw) as {
        items: Array<{ docId: string; kind: string }>;
        renderedMarkdown: string;
      };
      expect(parsed.renderedMarkdown).not.toContain(SECRET_CANARY);
      expect(parsed.renderedMarkdown).not.toContain(secretArticle.id);
      expect(parsed.items.some((i) => i.docId === secretArticle.id)).toBe(false);
      if (actor === "wrongKind") {
        expect(parsed.items).toEqual([]);
      }
    };

    const assertNoSecretLeak = (raw: string) => {
      expect(raw).not.toContain(SECRET_CANARY);
      expect(raw).not.toContain(secretArticle.id);
      expect(raw).not.toContain(secretOutline.id);
      expect(raw).not.toContain(secretNode.id);
      expect(raw).not.toContain(secretAtt.attachment.id);
      expect(raw).not.toContain(orphanAtt.attachment.id);
      expect(raw).not.toContain(secretBinding.id);
      expect(raw).not.toContain("sk-matrix-secret-9911");
    };

    const restIsolatedCases: readonly RestIsolatedCase[] = [
      {
        name: "GET /documents",
        method: "GET",
        path: "/api/v1/documents",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw, actor) => {
          assertNoSecretLeak(raw);
          if (actor === "wrongKind") {
            expect(raw).not.toContain(allowedArticle.id);
            expect(raw).not.toContain(allowedOutline.id);
          }
        },
      },
      {
        name: "GET /search",
        method: "GET",
        path: `/api/v1/search?q=${SECRET_CANARY}`,
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw, actor) => {
          assertNoSecretLeak(raw);
          const parsed = JSON.parse(raw) as { hits: Array<{ spaceId: string; kind: string }> };
          expect(parsed.hits.every((h) => h.spaceId === spcAllowed.id)).toBe(true);
          if (actor === "wrongKind") {
            expect(parsed.hits).toEqual([]);
          }
        },
      },
      {
        name: "POST /search/semantic",
        method: "POST",
        path: "/api/v1/search/semantic",
        body: { q: SECRET_CANARY, mode: "hybrid", limit: 10 },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw, actor) => {
          assertNoSecretLeak(raw);
          const parsed = JSON.parse(raw) as { hits: Array<{ spaceId: string; kind: string }> };
          expect(parsed.hits.every((h) => h.spaceId === spcAllowed.id)).toBe(true);
          if (actor === "wrongKind") {
            expect(parsed.hits).toEqual([]);
          }
        },
      },
      {
        name: "GET /spaces",
        method: "GET",
        path: "/api/v1/spaces",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          expect(raw).not.toContain(spcSecret.id);
          expect(raw).not.toContain("Secret Space");
        },
      },
      {
        name: "GET /tasks",
        method: "GET",
        path: "/api/v1/tasks",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw, actor) => {
          assertNoSecretLeak(raw);
          if (actor === "wrongKind") {
            expect(raw).not.toContain(allowedNode.id);
          }
        },
      },
      {
        name: "GET /tasks/stats leaks zero secret task counts",
        method: "GET",
        path: "/api/v1/tasks/stats",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          const parsed = JSON.parse(raw) as {
            readonly stats: {
              readonly open: number;
              readonly completed: number;
              readonly total: number;
            };
          };
          expect(parsed.stats.open).toBe(0);
          expect(parsed.stats.total).toBe(0);
        },
      },
      {
        name: "GET /attachments",
        method: "GET",
        path: "/api/v1/attachments",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw, actor) => {
          assertNoSecretLeak(raw);
          if (actor === "wrongKind") {
            expect(raw).not.toContain(allowedAtt.attachment.id);
          }
        },
      },
      {
        name: "GET /tags leaks zero secret tags",
        method: "GET",
        path: "/api/v1/tags",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain('"secret"');
        },
      },
      {
        name: "GET /tags/:tag/impact leaks zero secret tag counts",
        method: "GET",
        path: "/api/v1/tags/secret/impact",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          const parsed = JSON.parse(raw) as {
            totalEntityCount: number;
            documents: number;
            tasks: number;
            savedViews: number;
            apiTokens: number;
            contextPacks: number;
            webhooks: number;
            briefings: number;
            includesWorkspaceConfigs: boolean;
          };
          expect(parsed.totalEntityCount).toBe(0);
          expect(parsed.documents).toBe(0);
          expect(parsed.tasks).toBe(0);
          expect(parsed.savedViews).toBe(0);
          expect(parsed.apiTokens).toBe(0);
          expect(parsed.contextPacks).toBe(0);
          expect(parsed.webhooks).toBe(0);
          expect(parsed.briefings).toBe(0);
          expect(parsed.includesWorkspaceConfigs).toBe(false);
        },
      },
      {
        name: "GET /inbox/feed leaks zero secret items",
        method: "GET",
        path: "/api/v1/inbox/feed?includeRead=true",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /thread-bindings",
        method: "GET",
        path: "/api/v1/thread-bindings",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /briefings/jobs",
        method: "GET",
        path: "/api/v1/briefings/jobs",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretBriefingJob.id);
        },
      },
      {
        name: "GET /context-packs/:slug",
        method: "GET",
        path: "/api/v1/context-packs/matrix-mixed-pack",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [200, 403],
        assertClean: (raw, actor, status) => {
          if (actor === "wrongKind") {
            expect(status).toBe(403);
            expect(raw).not.toContain(SECRET_CANARY);
            return;
          }
          expect(status).toBe(200);
          assertContextPackClean(raw, actor);
        },
      },
      {
        name: "POST /context-packs/render-adhoc fails closed on out-of-scope docs",
        method: "POST",
        path: "/api/v1/context-packs/render-adhoc",
        body: { documentIds: [secretArticle.id, allowedArticle.id] },
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [200, 403],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /viewer-context (P1-7b out_of_scope)",
        method: "GET",
        path: "/api/v1/viewer-context",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(JSON.parse(raw)).toEqual({ visible: false, reason: "out_of_scope" });
        },
      },
      {
        name: "POST /ask scoped query leaks zero secret canary",
        method: "POST",
        path: "/api/v1/ask",
        body: { question: "What is in payroll?", mode: "keyword", context: { mode: "all" } },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          for (const upstreamBody of askUpstreamRequestBodies) {
            expect(upstreamBody).not.toContain(SECRET_CANARY);
            expect(upstreamBody).not.toContain(secretArticle.id);
          }
        },
      },
      {
        name: "POST /maintenance/health-scan (workspace-wide) leaks zero secret docs",
        method: "POST",
        path: "/api/v1/maintenance/health-scan",
        body: {},
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /artifacts/runtime-config",
        method: "GET",
        path: "/api/v1/artifacts/runtime-config",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /artifacts/validate",
        method: "POST",
        path: "/api/v1/artifacts/validate",
        body: { htmlSource: "<!doctype html><html><head><title>Ok</title></head><body>Ok</body></html>" },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /briefings/runs leaks zero secret runs",
        method: "GET",
        path: "/api/v1/briefings/runs",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretBriefingRun.id);
        },
      },
      {
        name: "GET /clips/lookup leaks zero secret clips",
        method: "GET",
        path: "/api/v1/clips/lookup?url=https://example.com/secret",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /connect/status",
        method: "GET",
        path: "/api/v1/connect/status",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /connect/plugins/archive (authenticated; 200 or 404 when unbuilt, 401 when revoked)",
        method: "GET",
        path: "/api/v1/connect/plugins/archive",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [200, 404],
        assertClean: (_raw, _actor, status) => {
          expect([200, 404]).toContain(status);
        },
      },
      {
        name: "GET /context-packs",
        method: "GET",
        path: "/api/v1/context-packs",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          expect(raw).not.toContain(SECRET_CANARY);
          expect(raw).not.toContain("sk-matrix-secret-9911");
        },
      },
      {
        name: "GET /calendar/schedule-overview leaks zero out-of-scope tasks",
        method: "GET",
        path: "/api/v1/calendar/schedule-overview?start=2026-01-01&end=2026-01-31",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw, actor) => {
          assertNoSecretLeak(raw);
          const parsed = JSON.parse(raw) as { readonly events: readonly unknown[] };
          // A task-only token never sees workspace-level external calendars.
          if (actor === "wrongKind") {
            expect(parsed.events).toEqual([]);
          }
        },
      },
      {
        name: "GET /calendar/feed.ics leaks zero out-of-scope tasks",
        method: "GET",
        path: "/api/v1/calendar/feed.ics?start=2026-01-01&end=2026-01-31",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretTask.id);
        },
      },
      {
        name: "GET /comments leaks zero secret comments",
        method: "GET",
        path: "/api/v1/comments",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretComment.id);
        },
      },
      {
        name: "GET /outline-nodes/search leaks zero secret outline nodes",
        method: "GET",
        path: `/api/v1/outline-nodes/search?q=${SECRET_CANARY}`,
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /pdf-assets leaks zero secret PDF assets",
        method: "GET",
        path: "/api/v1/pdf-assets",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretPdfUpload.asset.id);
        },
      },
      {
        name: "GET /preferences isolated per principal",
        method: "GET",
        path: "/api/v1/preferences",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "PATCH /preferences isolated per principal",
        method: "PATCH",
        path: "/api/v1/preferences",
        body: { tasks: { viewMode: "list" } },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /rss-feeds leaks zero secret space feeds",
        method: "GET",
        path: "/api/v1/rss-feeds",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretFeed.id);
        },
      },
      {
        name: "POST /rss-feeds/sync isolates to authorized feeds and leaks zero secret feeds",
        method: "POST",
        path: "/api/v1/rss-feeds/sync",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretFeed.id);
          expect(JSON.parse(raw)).toEqual({ results: [] });
        },
      },
      {
        name: "GET /saved-views",
        method: "GET",
        path: "/api/v1/saved-views",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          expect(raw).not.toContain("sk-matrix-secret-9911");
        },
      },
      {
        name: "GET /scope-rules (readable with space scope; revoked 401)",
        method: "GET",
        path: "/api/v1/scope-rules",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [200, 403],
        assertClean: (raw, actor, status) => {
          expect(raw).not.toContain(SECRET_CANARY);
          expect(raw).not.toContain("sk-matrix-secret-9911");
          if (actor === "wrongKind") expect(status).toBe(403);
        },
      },
      {
        name: "POST /scope-rules/match",
        method: "POST",
        path: "/api/v1/scope-rules/match",
        body: { repoName: "public-repo" },
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [200, 403],
        assertClean: (raw, actor, status) => {
          assertNoSecretLeak(raw);
          if (actor === "wrongKind") expect([200, 403]).toContain(status);
        },
      },
      {
        name: "POST /search/contextual-related leaks zero secret docs",
        method: "POST",
        path: "/api/v1/search/contextual-related",
        body: { text: SECRET_CANARY, limit: 5 },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /search/index-status",
        method: "GET",
        path: "/api/v1/search/index-status",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /schema/discover leaks zero secret space schemas",
        method: "GET",
        path: "/api/v1/schema/discover",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(spcSecret.id);
        },
      },
      {
        name: "GET /property-schemas leaks zero secret space schemas",
        method: "GET",
        path: `/api/v1/property-schemas?entityType=document&scopeType=space&scopeId=${spcSecret.id}`,
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(spcSecret.id);
        },
      },
      {
        name: "GET /templates",
        method: "GET",
        path: "/api/v1/templates",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          expect(raw).not.toContain("sk-matrix-secret-9911");
        },
      },
      {
        name: "POST /views/query leaks zero secret docs",
        method: "POST",
        path: "/api/v1/views/query",
        body: { query: SECRET_CANARY, limit: 20, offset: 0 },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /wake/sessions/heartbeat",
        method: "POST",
        path: "/api/v1/wake/sessions/heartbeat",
        buildBody: (actor: ActorKey) => ({
          harnessName: "matrix-harness",
          adeKind: "codex",
          externalThreadId: `matrix-thr-${actor}`,
        }),
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [200, 201],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /wake/sessions",
        method: "GET",
        path: "/api/v1/wake/sessions",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /wake/poll leaks zero secret wake events",
        method: "POST",
        path: "/api/v1/wake/poll",
        body: { limit: 10 },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretWakeId);
        },
      },
      {
        name: "GET /wake/wait leaks zero secret wake events",
        method: "GET",
        path: "/api/v1/wake/wait?timeoutMs=50&limit=10",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretWakeId);
        },
      },
      {
        name: "GET /whoami reflects narrowed scope",
        method: "GET",
        path: "/api/v1/whoami",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(spcSecret.id);
        },
      },
      {
        name: "GET /workspaces returns only token workspace summary without secrets",
        method: "GET",
        path: "/api/v1/workspaces",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          const parsed = JSON.parse(raw) as { readonly workspaces: readonly { readonly workspaceId: string }[] };
          expect(parsed.workspaces).toHaveLength(1);
          expect(parsed.workspaces[0]?.workspaceId).toBe(DEFAULT_WORKSPACE_ID);
        },
      },
      {
        name: "POST /auth/embed-ticket issues scoped ticket (201) and revoked 401",
        method: "POST",
        path: "/api/v1/auth/embed-ticket",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [201],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          const parsed = JSON.parse(raw) as { readonly ticket: string };
          expect(parsed.ticket.startsWith("etk_")).toBe(true);
        },
      },
      {
        name: "GET /workspace/summary leaks zero secret counts/titles",
        method: "GET",
        path: "/api/v1/workspace/summary",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /workspace/storage-buckets leaks zero secret spaces",
        method: "GET",
        path: "/api/v1/workspace/storage-buckets",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /workspace/graph leaks zero secret nodes/edges",
        method: "GET",
        path: "/api/v1/workspace/graph",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /sync/pull isolates scope and leaks zero secret entities",
        method: "POST",
        path: "/api/v1/sync/pull",
        body: {
          clientId: "cli_matrix_pull",
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "bootstrap_full",
          lastSeq: 0,
          maxBytes: 524288,
        },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw, actor) => {
          const parsed = JSON.parse(raw) as {
            entries: Array<{ entityType: string; entityId: string; data?: unknown }>;
          };
          // Workspace-global templates follow allowedEntityTypes; every other entity must leak zero secrets.
          const nonTemplateRaw = JSON.stringify(
            parsed.entries.filter((e) => e.entityType !== "document_template"),
          );
          assertNoSecretLeak(nonTemplateRaw);
          expect(raw).not.toContain(secretClip.id);
          expect(raw).not.toContain(secretSavedView.id);
          expect(raw).not.toContain(secretArticle.id);
          expect(raw).not.toContain(secretTask.id);
          if (actor === "wrongKind") {
            expect(raw).not.toContain(allowedArticle.id);
            expect(raw).not.toContain(allowedOutline.id);
            expect(raw).not.toContain(secretTemplate.id);
          }
        },
      },
      {
        name: "POST /sync/checksums isolates scope and leaks zero secret entities",
        method: "POST",
        path: "/api/v1/sync/checksums",
        body: {
          clientId: "cli_matrix_checksums",
          clientSyncSeq: 0,
          syncEpoch: "ep_matrix",
          entityTypes: ["document", "space", "outline_node"],
        },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /sync/push rejects unauthorized mutations against secret article",
        method: "POST",
        path: "/api/v1/sync/push",
        buildBody: (actor) => ({
          clientId: `cli_matrix_push_${actor}`,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            {
              mutationId: `mut_matrix_${actor}_1`,
              clientId: `cli_matrix_push_${actor}`,
              clientSeq: 1,
              partitionKey: `doc:${secretArticle.id}`,
              createdAt: new Date().toISOString(),
              op: {
                op: "object.patch",
                entityType: "document",
                entityId: secretArticle.id,
                patch: { title: "Tampered via Sync Push" },
              },
            },
          ],
        }),
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          expect(raw).not.toContain(SECRET_CANARY);
          expect(raw).not.toContain("sk-matrix-secret-9911");
          const parsed = JSON.parse(raw) as {
            results: Array<{ status: string; errorCode?: string; entity?: unknown }>;
          };
          expect(parsed.results).toHaveLength(1);
          expect(parsed.results[0]?.status).toBe("rejected");
          expect(parsed.results[0]?.entity).toBeUndefined();
          expect(["FORBIDDEN", "NOT_FOUND"]).toContain(parsed.results[0]?.errorCode ?? "");
        },
      },
      {
        name: "POST /sync/blobs/:sha256/chunks/:index blocks readOnly and leaks zero secrets",
        method: "POST",
        path: `/api/v1/sync/blobs/${new Bun.CryptoHasher("sha256").update(JSON.stringify("matrix-blob")).digest("hex")}/chunks/0?totalChunks=1`,
        body: "matrix-blob",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [200, 201, 403],
        assertClean: (raw, actor, status) => {
          assertNoSecretLeak(raw);
          if (actor === "readOnly") {
            expect(status).toBe(403);
          } else {
            expect([200, 201]).toContain(status);
          }
        },
      },
      {
        name: "GET /projects leaks zero secret projects",
        method: "GET",
        path: "/api/v1/projects",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretProject.id);
        },
      },
      {
        name: "GET /workflow-states leaks zero secret states",
        method: "GET",
        path: "/api/v1/workflow-states",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretWorkflowState.id);
        },
      },
      {
        name: "GET /entity-links leaks zero secret links",
        method: "GET",
        path: "/api/v1/entity-links",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretEntityLink.id);
        },
      },
      {
        name: "GET /entity-tags leaks zero secret tags",
        method: "GET",
        path: "/api/v1/entity-tags",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain('"secret"');
        },
      },
      {
        name: "GET /entity-attachments leaks zero secret bindings",
        method: "GET",
        path: "/api/v1/entity-attachments",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /entities/query leaks zero secret entities",
        method: "POST",
        path: "/api/v1/entities/query",
        body: { limit: 50 },
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
          expect(raw).not.toContain(secretTask.id);
          expect(raw).not.toContain(secretProject.id);
        },
      },
      {
        name: "GET /guidance/resolve leaks zero secret guidance",
        method: "GET",
        path: "/api/v1/guidance/resolve",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /sync/entities/:entityType/:entityId blocks secret article read",
        method: "GET",
        path: `/api/v1/sync/entities/document/${secretArticle.id}`,
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [403, 404],
        assertClean: (raw, _actor, status) => {
          expect([403, 404]).toContain(status);
          expect(raw).not.toContain(SECRET_CANARY);
          expect(raw).not.toContain("sk-matrix-secret-9911");
        },
      },
      {
        name: "GET /migration/target-preflight rejects a read-only token",
        method: "GET",
        path: "/api/v1/migration/target-preflight",
        actors: ["readOnly"],
        expectedStatuses: [403],
        assertClean: (raw) => {
          expect(raw).not.toContain(SECRET_CANARY);
        },
      },
      {
        name: "GET /migration/target-preflight returns only aggregate counts for write-scoped tokens",
        method: "GET",
        path: "/api/v1/migration/target-preflight",
        actors: ["appendOnly", "wrongKind"],
        expectedStatuses: [200],
        assertClean: (raw) => {
          expect(raw).not.toContain(SECRET_CANARY);
          expect(raw).not.toContain(secretArticle.id);
        },
      },
      {
        name: "POST /migration/pristine-seeds/purge fails closed for restricted tokens",
        method: "POST",
        path: "/api/v1/migration/pristine-seeds/purge",
        body: { documentIds: ["doc_nonexistent_seed"] },
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [403, 409],
        assertClean: (raw, _actor, status) => {
          expect([403, 409]).toContain(status);
          expect(raw).not.toContain(SECRET_CANARY);
        },
      },
      {
        name: "GET /object-types is scoped and leak-free",
        method: "GET",
        path: "/api/v1/object-types",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /object-types/:typeId fails closed on unknown custom types",
        method: "GET",
        path: "/api/v1/object-types/custom%3Amatrix_probe",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [404],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /object-types requires governance scope",
        method: "POST",
        path: "/api/v1/object-types",
        body: { typeId: "custom:matrix_probe", name: "Matrix probe", pluralName: "Matrix probes" },
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [403],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "PATCH /object-types/:typeId requires governance scope",
        method: "PATCH",
        path: "/api/v1/object-types/custom%3Amatrix_probe",
        body: { name: "Renamed probe" },
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [403],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "DELETE /object-types/:typeId requires governance scope",
        method: "DELETE",
        path: "/api/v1/object-types/custom%3Amatrix_probe",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [403],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /objects leaks zero secret custom objects",
        method: "GET",
        path: "/api/v1/objects",
        actors: ACTIVE_RESTRICTED,
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "GET /objects/:id fails closed on unknown objects",
        method: "GET",
        path: "/api/v1/objects/obj_missing_matrix",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [404],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /objects rejects unmanaged custom types",
        method: "POST",
        path: "/api/v1/objects",
        body: { typeId: "custom:matrix_probe", title: "Probe object" },
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [403, 404],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "PATCH /objects/:id fails closed on unknown objects",
        method: "PATCH",
        path: "/api/v1/objects/obj_missing_matrix",
        body: { title: "Renamed" },
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [404],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "DELETE /objects/:id fails closed on unknown objects",
        method: "DELETE",
        path: "/api/v1/objects/obj_missing_matrix",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [404],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /objects/:id/restore fails closed on unknown objects",
        method: "POST",
        path: "/api/v1/objects/obj_missing_matrix/restore",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [404],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
      {
        name: "POST /objects/:id/hard-delete fails closed on unknown objects",
        method: "POST",
        path: "/api/v1/objects/obj_missing_matrix/hard-delete",
        actors: ACTIVE_RESTRICTED,
        expectedStatuses: [404],
        assertClean: (raw) => {
          assertNoSecretLeak(raw);
        },
      },
    ];

    for (const testCase of restIsolatedCases) {
      for (const actor of testCase.actors) {
        const resolvedBody = testCase.buildBody ? testCase.buildBody(actor) : testCase.body;
        const res = await trackedFetch(testCase.method, testCase.path, {
          headers: {
            authorization: `Bearer ${tokenByActor[actor]}`,
            ...(resolvedBody !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(resolvedBody !== undefined ? { body: JSON.stringify(resolvedBody) } : {}),
        });
        const allowedStatuses = testCase.expectedStatuses ?? [200];
        if (!allowedStatuses.includes(res.status)) {
          const errText = await res.text();
          throw new Error(
            `REST isolated failure on [${testCase.name}] actor=${actor}: expected ${allowedStatuses.join("|")}, got ${res.status} (${errText})`,
          );
        }
        const text = await res.text();
        testCase.assertClean(text, actor, res.status);
      }
      // Revoked token must still get 401 on every isolated endpoint
      const revokedBody = testCase.buildBody ? testCase.buildBody("revoked") : testCase.body;
      const revokedRes = await trackedFetch(testCase.method, testCase.path, {
        headers: {
          authorization: `Bearer ${tokenByActor.revoked}`,
          ...(revokedBody !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(revokedBody !== undefined ? { body: JSON.stringify(revokedBody) } : {}),
      });
      expect(revokedRes.status).toBe(401);
    }

    // SSE /api/v1/events rejects revoked token with 401
    const revokedEventsRes = await trackedFetch("GET", "/api/v1/events", {
      headers: { authorization: `Bearer ${tokenByActor.revoked}` },
    });
    expect(revokedEventsRes.status).toBe(401);

    // Export ZIP must never leak secret docs (and revoked gets 401)
    for (const actor of ACTIVE_RESTRICTED) {
      const zipRes = await trackedFetch("GET", "/api/v1/export/zip", {
        headers: { authorization: `Bearer ${tokenByActor[actor]}` },
      });
      expect(zipRes.status).toBe(200);
      const entries = unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
      const names = Object.keys(entries).join("\n");
      const values = Object.values(entries)
        .map((bytes) => new TextDecoder().decode(bytes))
        .join("\n");
      expect(names).not.toContain(SECRET_CANARY);
      expect(values).not.toContain(SECRET_CANARY);
    }
    const revokedZipRes = await trackedFetch("GET", "/api/v1/export/zip", {
      headers: { authorization: `Bearer ${tokenByActor.revoked}` },
    });
    expect(revokedZipRes.status).toBe(401);

    // P1-16: current-credential self-revoke is scoped to the presented bearer token and really
    // invalidates it without granting any governance/admin capability.
    const selfRevokeRes = await trackedFetch("POST", "/api/v1/tokens/self/revoke", {
      headers: { authorization: `Bearer ${targetTokenToMutate.rawToken}` },
    });
    expect(selfRevokeRes.status).toBe(200);
    const selfRevokedWhoami = await fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { authorization: `Bearer ${targetTokenToMutate.rawToken}` },
    });
    expect(selfRevokedWhoami.status).toBe(401);

    // GET /api/v1/session/boot obeys fail-closed 6-state contract across restricted, revoked, and unauthenticated actors
    for (const actor of ACTIVE_RESTRICTED) {
      const bootRes = await trackedFetch("GET", "/api/v1/session/boot", {
        headers: { authorization: `Bearer ${tokenByActor[actor]}` },
      });
      expect(bootRes.status).toBe(200);
      expect(bootRes.headers.get("cache-control")).toBe("no-store, private");
      const rawBoot = await bootRes.text();
      assertNoSecretLeak(rawBoot);
      expect(rawBoot).not.toContain(spcSecret.id);
      const parsedBoot = JSON.parse(rawBoot) as {
        readonly authenticated: boolean;
        readonly authStatus: string;
      };
      expect(parsedBoot.authenticated).toBe(true);
      expect(parsedBoot.authStatus).toBe("authenticated");
    }
    for (const revokedRawToken of [tokenByActor.revoked, targetTokenToMutate.rawToken]) {
      const revokedBootRes = await trackedFetch("GET", "/api/v1/session/boot", {
        headers: { authorization: `Bearer ${revokedRawToken}` },
      });
      expect(revokedBootRes.status).toBe(200);
      expect(revokedBootRes.headers.get("cache-control")).toBe("no-store, private");
      const revokedRaw = await revokedBootRes.text();
      assertNoSecretLeak(revokedRaw);
      const parsedRevoked = JSON.parse(revokedRaw) as Record<string, unknown>;
      expect(parsedRevoked.authenticated).toBe(false);
      expect(parsedRevoked.authStatus).toBe("token_revoked");
      expect(parsedRevoked.whoami ?? null).toBeNull();
      expect(parsedRevoked.spaces ?? null).toBeNull();
      expect(parsedRevoked.workspaceSummary ?? null).toBeNull();
    }
    const invalidBootRes = await trackedFetch("GET", "/api/v1/session/boot", {
      headers: { authorization: "Bearer ink_invalid_token_canary" },
    });
    expect(invalidBootRes.status).toBe(200);
    expect(invalidBootRes.headers.get("cache-control")).toBe("no-store, private");
    const invalidBootRaw = await invalidBootRes.text();
    assertNoSecretLeak(invalidBootRaw);
    expect(JSON.parse(invalidBootRaw)).toMatchObject({
      authenticated: false,
      authStatus: "invalid_token",
    });

    // Route-table self-audit gate: every registered non-public /api/v1/* route must be exercised
    const protectedApiV1Routes = new Set(
      registeredApiV1Routes
        .map((r) => `${r.method} ${r.path}`)
        .filter((routeKey) => !PUBLIC_API_V1_ALLOWLIST.has(routeKey)),
    );
    const uncoveredRoutes = [...protectedApiV1Routes]
      .filter((routeKey) => !exercisedApiV1Routes.has(routeKey))
      .sort();
    expect(uncoveredRoutes).toEqual([]);

    // MCP Tool Matrix: revoked token blocked at HTTP /mcp transport with 401
    const revokedMcpRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokenByActor.revoked}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(revokedMcpRes.status).toBe(401);

    // Connect MCP clients for the 3 active restricted actors
    const mcpClients: Record<Exclude<ActorKey, "revoked">, Client> = {
      readOnly: new Client({ name: "matrix-mcp-read", version: "1.0.0" }),
      appendOnly: new Client({ name: "matrix-mcp-append", version: "1.0.0" }),
      wrongKind: new Client({ name: "matrix-mcp-wrong-kind", version: "1.0.0" }),
    };
    const transports: StreamableHTTPClientTransport[] = [];
    for (const actor of ACTIVE_RESTRICTED) {
      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${tokenByActor[actor]}` } },
      });
      transports.push(transport);
      await mcpClients[actor].connect(transport);
    }

    try {
      // Verify scope-filtered tool discovery hides forbidden tools up front
      const readOnlyListed = await mcpClients.readOnly.listTools();
      expect(readOnlyListed.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
      expect(readOnlyListed.tools.map((t) => t.name)).not.toContain("upsert_document");
      expect(readOnlyListed.tools.map((t) => t.name)).not.toContain("get_audit_logs");

      const wrongKindListed = await mcpClients.wrongKind.listTools();
      expect(wrongKindListed.tools.map((t) => t.name)).not.toContain("append_outline_node");
      expect(wrongKindListed.tools.map((t) => t.name)).not.toContain("get_audit_logs");

      const mcpDeniedCases: readonly McpDeniedCase[] = [
        {
          tool: "get_document",
          args: { documentId: secretArticle.id },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "upsert_document",
          args: {
            spaceId: spcSecret.id,
            kind: "article",
            title: "MCP Hack",
            contentMarkdown: "x",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "scaffold_document",
          args: {
            spaceId: spcSecret.id,
            title: "MCP Scaffold Hack",
            sections: [{ heading: "H1", markdown: "x" }],
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "patch_document_section",
          args: {
            documentId: secretArticle.id,
            headingPath: "Vault",
            mode: "replace",
            markdown: "x",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "upsert_document",
          args: { documentId: allowedArticle.id, title: "Tampered" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "trash_document",
          args: { documentId: allowedArticle.id },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "inspect_document_revisions",
          args: { documentId: secretArticle.id },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "inspect_document_revisions",
          args: { documentId: secretArticle.id, fromVersion: 1, toVersion: 2 },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "append_outline_node",
          args: { documentId: secretOutline.id, contentMarkdown: "hack" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "batch_mutate_outline",
          args: {
            documentId: secretOutline.id,
            operations: [{ op: "update", nodeId: secretNode.id, contentMarkdown: "hack" }],
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "append_outline_node",
          args: { documentId: secretOutline.id, parentNodeId: secretNode.id, contentMarkdown: "hack" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "batch_mutate_outline",
          args: {
            documentId: secretOutline.id,
            operations: [{ op: "create", tempId: "t1", parentNodeId: null, contentMarkdown: "hack" }],
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_thread_binding",
          args: {
            action: "bind",
            targetType: "document",
            targetId: secretArticle.id,
            adeKind: "codex",
            externalThreadId: "thr_mcp_hack",
            title: "Hack",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_thread_binding",
          args: { action: "update", bindingId: secretBinding.id, title: "Hack" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_thread_binding",
          args: {
            action: "claim",
            bindingId: secretBinding.id,
            externalThreadId: "thr_hack",
            status: "running",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "get_thread_binding",
          args: { bindingId: secretBinding.id },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "create_upload_url",
          args: { documentId: secretArticle.id, filename: "evil.txt", mimeType: "text/plain" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_task",
          args: { action: "update", taskId: secretTask.id, scheduledDate: "2026-12-31" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_task",
          args: { action: "create", spaceId: spcSecret.id, title: "hack task" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_comment",
          args: { action: "list", targetType: "document", targetId: secretArticle.id },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_comment",
          args: {
            action: "create",
            targetType: "document",
            targetId: secretArticle.id,
            anchorKind: "text_quote",
            anchor: { quote: SECRET_CANARY },
            color: "amber",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "get_audit_logs",
          args: {},
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "ensure_space_path",
          args: { parentId: spcSecret.id, path: ["Hack Subspace"] },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "update_space",
          args: { spaceId: spcSecret.id, name: "Tampered Secret Space" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "discover_schema",
          args: { spaceId: spcSecret.id },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_project",
          args: {
            action: "update",
            projectId: secretProject.id,
            name: "Tampered Secret Project",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_project",
          args: {
            action: "create",
            spaceId: spcSecret.id,
            name: "Hack Project",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "manage_entity_link",
          args: {
            action: "create",
            srcType: "document",
            srcId: secretArticle.id,
            dstType: "document",
            dstId: allowedArticle.id,
            relationKind: "relates_to",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "request_human_decision",
          args: { targetType: "document", targetId: secretArticle.id, question: "Allow leak?" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "reply_comment_thread",
          args: { commentId: secretComment.id, bodyMarkdown: "hack" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "upsert_document_artifact",
          args: {
            documentId: secretArticle.id,
            title: "Evil",
            htmlSource: "<!doctype html><html><head><title>Evil</title></head><body>Evil</body></html>",
            fallbackMarkdown: "Evil fallback",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "upsert_document_artifact",
          args: {
            artifactId: secretArtifactRes.artifact.id,
            ifMatchSha256: secretArtifactRes.artifact.sha256,
            title: "Evil",
          },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "create_from_template",
          args: {
            templateId: defaultArticleTemplateId,
            spaceId: spcSecret.id,
            title: "Template Hack",
          },
          actors: ACTIVE_RESTRICTED,
        },
      ];

      for (const testCase of mcpDeniedCases) {
        for (const actor of testCase.actors) {
          const res = await mcpClients[actor].callTool({
            name: testCase.tool,
            arguments: testCase.args,
          });
          const text = readToolText(res);
          expect(res.isError).toBe(true);
          // Hidden-resource operations now use NOT_FOUND (oracle parity); visible-resource
          // permission denials remain FORBIDDEN. Both are fail-closed and never leak content.
          expect(text).toMatch(/FORBIDDEN|NOT_FOUND/);
          expect(text).not.toContain(SECRET_CANARY);
        }
      }

      const MCP_DOC_READERS: readonly Exclude<ActorKey, "revoked">[] = ["readOnly", "appendOnly"];
      const mcpIsolatedCases: readonly McpIsolatedCase[] = [
        {
          tool: "list_spaces",
          args: {},
          actors: MCP_DOC_READERS,
          assertClean: (text) => {
            expect(text).not.toContain(spcSecret.id);
            expect(text).not.toContain("Secret Space");
          },
        },
        {
          tool: "search_documents",
          args: { q: SECRET_CANARY, mode: "keyword" },
          actors: MCP_DOC_READERS,
          assertClean: (text) => assertNoSecretLeak(text),
        },
        {
          tool: "list_documents",
          args: {},
          actors: MCP_DOC_READERS,
          assertClean: (text) => {
            assertNoSecretLeak(text);
          },
        },
        {
          tool: "list_bound_threads",
          args: {},
          actors: ACTIVE_RESTRICTED,
          assertClean: (text) => assertNoSecretLeak(text),
        },
        {
          tool: "query_entities",
          args: { entityTypes: ["task"] },
          actors: ACTIVE_RESTRICTED,
          assertClean: (text) => assertNoSecretLeak(text),
        },
        {
          tool: "search_documents",
          args: { q: SECRET_CANARY, mode: "hybrid" },
          actors: MCP_DOC_READERS,
          assertClean: (text) => assertNoSecretLeak(text),
        },
        {
          tool: "get_context_pack",
          args: { slug: "matrix-mixed-pack", maxTokens: 1000 },
          actors: MCP_DOC_READERS,
          assertClean: assertContextPackClean,
        },
        {
          tool: "get_viewer_context",
          args: {},
          actors: MCP_DOC_READERS,
          assertClean: (text) => {
            assertNoSecretLeak(text);
            expect(JSON.parse(text)).toEqual({ visible: false, reason: "out_of_scope" });
          },
        },
      ];

      for (const testCase of mcpIsolatedCases) {
        for (const actor of testCase.actors) {
          const res = await mcpClients[actor].callTool({
            name: testCase.tool,
            arguments: testCase.args,
          });
          const text = readToolText(res);
          if (res.isError) {
            throw new Error(`MCP isolated tool [${testCase.tool}] actor=${actor} failed: ${text}`);
          }
          testCase.assertClean(text, actor);
        }
      }

      // --- 4 MCP Resources: inkade://scope, inkade://daily/today, inkade://doc/{id}, inkade://pack/{slug} ---
      const todayDate = todayLocalDateString();
      const seededDailyId = await instance.kernel.proseTree.findActiveDailyDocumentId(
        DEFAULT_WORKSPACE_ID,
        todayDate,
      );
      if (seededDailyId) {
        const trashedDaily = await instance.services.document.trashDocument(ownerPrincipal, seededDailyId);
        if (!trashedDaily.trashGeneration) throw new Error("Missing trashGeneration");
        await instance.services.document.hardDeleteDocument(
          ownerPrincipal,
          seededDailyId,
          trashedDaily.trashGeneration,
        );
      }
      expect(
        await instance.kernel.proseTree.findActiveDailyDocumentId(DEFAULT_WORKSPACE_ID, todayDate),
      ).toBeNull();

      for (const actor of ACTIVE_RESTRICTED) {
        // 1. inkade://scope reflects narrowed visibleSpaces & activeToolsets without leaking secret spaces
        const scopeRes = await mcpClients[actor].readResource({ uri: "inkade://scope" });
        const scopeText = scopeRes.contents
          .map((item) => ("text" in item ? item.text : ""))
          .join("\n");
        expect(scopeText).not.toContain(spcSecret.id);
        const parsedScope = JSON.parse(scopeText) as {
          readonly activeToolsets: string[];
          readonly visibleSpaces: Array<{ id: string }>;
        };
        expect(parsedScope.activeToolsets.length).toBeGreaterThan(0);
        if (actor === "wrongKind") {
          expect(parsedScope.visibleSpaces).toEqual([]);
        } else {
          expect(scopeText).toContain(spcAllowed.id);
          expect(parsedScope.visibleSpaces.every((s) => s.id === spcAllowed.id)).toBe(true);
        }

        // 2. inkade://daily/today MUST fail closed with ZERO side-effect (no daily outline created)
        let dailyThrew = false;
        try {
          await mcpClients[actor].readResource({ uri: "inkade://daily/today" });
        } catch (err) {
          dailyThrew = true;
          expect(err instanceof Error ? err.message : String(err)).not.toContain(SECRET_CANARY);
        }
        expect(dailyThrew).toBe(true);
        expect(
          await instance.kernel.proseTree.findActiveDailyDocumentId(DEFAULT_WORKSPACE_ID, todayDate),
        ).toBeNull();

        // 3. inkade://doc/{secretId} MUST fail closed with zero canary leak
        let secretDocThrew = false;
        try {
          await mcpClients[actor].readResource({ uri: `inkade://doc/${secretArticle.id}` });
        } catch (err) {
          secretDocThrew = true;
          expect(err instanceof Error ? err.message : String(err)).not.toContain(SECRET_CANARY);
        }
        expect(secretDocThrew).toBe(true);

        // 4. inkade://pack/matrix-mixed-pack MUST filter secret docs and respect allowedEntityTypes
        if (actor === "wrongKind") {
          let wrongPackThrew = false;
          try {
            await mcpClients[actor].readResource({
              uri: "inkade://pack/matrix-mixed-pack",
            });
          } catch (err) {
            wrongPackThrew = true;
            expect(err instanceof Error ? err.message : String(err)).not.toContain(SECRET_CANARY);
          }
          expect(wrongPackThrew).toBe(true);
        } else {
          const packRes = await mcpClients[actor].readResource({
            uri: "inkade://pack/matrix-mixed-pack",
          });
          const packText = packRes.contents
            .map((item) => ("text" in item ? item.text : ""))
            .join("\n");
          expect(packText).not.toContain(SECRET_CANARY);
          expect(packText).not.toContain(secretArticle.id);
        }
      }

      // Dedicated readOnly token WITH spc_daily read permission: reading inkade://daily/today
      // when today's daily outline does NOT exist must fail (NOT_FOUND) and MUST NOT create it.
      const dailyReadOnlyTok = await issueToken("matrix-daily-readonly", {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      });
      const dailyTaskOnlyTok = await issueToken("matrix-daily-task-only", {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        allowedEntityTypes: ["task"],
        denyHardDelete: true,
      });
      const dailyReadClient = new Client({ name: "matrix-daily-read", version: "1.0.0" });
      const dailyReadTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${dailyReadOnlyTok.rawToken}` } },
      });
      const dailyClipClient = new Client({ name: "matrix-daily-task-only", version: "1.0.0" });
      const dailyClipTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${dailyTaskOnlyTok.rawToken}` } },
      });
      transports.push(dailyReadTransport, dailyClipTransport);
      await dailyReadClient.connect(dailyReadTransport);
      await dailyClipClient.connect(dailyClipTransport);

      let missingDailyErr = "";
      try {
        await dailyReadClient.readResource({ uri: "inkade://daily/today" });
      } catch (err) {
        missingDailyErr = err instanceof Error ? err.message : String(err);
      }
      expect(missingDailyErr).toContain("not found");
      expect(
        await instance.kernel.proseTree.findActiveDailyDocumentId(DEFAULT_WORKSPACE_ID, todayDate),
      ).toBeNull();

      let wrongKindDailyErr = "";
      try {
        await dailyClipClient.readResource({ uri: "inkade://daily/today" });
      } catch (err) {
        wrongKindDailyErr = err instanceof Error ? err.message : String(err);
      }
      expect(wrongKindDailyErr.length).toBeGreaterThan(0);
      expect(
        await instance.kernel.proseTree.findActiveDailyDocumentId(DEFAULT_WORKSPACE_ID, todayDate),
      ).toBeNull();

      // Once owner creates today's daily outline, dailyReadOnly CAN read it, while dailyClipOnly STILL cannot
      await instance.services.outline.getOrCreateDailyOutline(ownerPrincipal, todayDate);
      const existingDailyRes = await dailyReadClient.readResource({ uri: "inkade://daily/today" });
      const existingDailyText = existingDailyRes.contents
        .map((item) => ("text" in item ? item.text : ""))
        .join("\n");
      const existingDailyParsed = JSON.parse(existingDailyText) as {
        readonly document: { readonly dailyDate: string };
        readonly created: boolean;
      };
      expect(existingDailyParsed.document.dailyDate).toBe(todayDate);
      expect(existingDailyParsed.created).toBe(false);

      let clipStillDenied = false;
      try {
        await dailyClipClient.readResource({ uri: "inkade://daily/today" });
      } catch {
        clipStillDenied = true;
      }
      expect(clipStillDenied).toBe(true);

      // --- JSON-RPC Batch hiddenByScope auditing & mixed batch handling ---
      const batchHiddenRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenByActor.readOnly}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify([
          {
            jsonrpc: "2.0",
            id: "batch-hidden-1",
            method: "tools/call",
            params: {
              name: "upsert_document",
              arguments: {
                spaceId: spcAllowed.id,
                title: "Batch Hidden Write",
                contentMarkdown: "blocked",
              },
            },
          },
          {
            jsonrpc: "2.0",
            id: "batch-hidden-2",
            method: "tools/call",
            params: {
              name: "trash_document",
              arguments: { documentId: allowedArticle.id },
            },
          },
        ]),
      });
      expect(batchHiddenRes.status).toBe(200);
      const batchHiddenPayload = (await batchHiddenRes.json()) as Array<{
        readonly id: string;
        readonly result: { readonly isError?: boolean; readonly content?: Array<{ text?: string }> };
      }>;
      expect(Array.isArray(batchHiddenPayload)).toBe(true);
      expect(batchHiddenPayload).toHaveLength(2);
      expect(batchHiddenPayload[0]!.id).toBe("batch-hidden-1");
      expect(batchHiddenPayload[0]!.result.isError).toBe(true);
      expect(readToolText(batchHiddenPayload[0]!.result)).toContain("FORBIDDEN");
      expect(batchHiddenPayload[1]!.id).toBe("batch-hidden-2");
      expect(batchHiddenPayload[1]!.result.isError).toBe(true);
      expect(readToolText(batchHiddenPayload[1]!.result)).toContain("FORBIDDEN");

      const batchDeniedLogs = await adminSdk.auditLogs.list({
        tokenId: readOnlyTok.id,
        decision: "denied",
      });
      expect(
        batchDeniedLogs.some((l) => l.action === "upsert_document" && l.transport === "mcp"),
      ).toBe(true);
      expect(
        batchDeniedLogs.some((l) => l.action === "trash_document" && l.transport === "mcp"),
      ).toBe(true);

      // Mixed JSON-RPC Batch: 1 hidden tool call + 1 allowed read tool call -> ordered 2-element array
      const mixedBatchRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenByActor.readOnly}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify([
          {
            jsonrpc: "2.0",
            id: "mixed-1",
            method: "tools/call",
            params: { name: "list_spaces", arguments: {} },
          },
          {
            jsonrpc: "2.0",
            id: "mixed-2",
            method: "tools/call",
            params: { name: "get_audit_logs", arguments: {} },
          },
        ]),
      });
      expect(mixedBatchRes.status).toBe(200);
      const mixedBatchJson = (await mixedBatchRes.json()) as Array<{
        readonly id: string;
        readonly result: { readonly isError?: boolean; readonly content?: Array<{ text?: string }> };
      }>;
      expect(mixedBatchJson).toHaveLength(2);
      expect(mixedBatchJson[0]!.id).toBe("mixed-1");
      expect(mixedBatchJson[0]!.result.isError).toBeFalsy();
      expect(readToolText(mixedBatchJson[0]!.result)).not.toContain(spcSecret.id);
      expect(mixedBatchJson[1]!.id).toBe("mixed-2");
      expect(mixedBatchJson[1]!.result.isError).toBe(true);
      expect(readToolText(mixedBatchJson[1]!.result)).toContain("FORBIDDEN");

      const mixedDeniedLogs = await adminSdk.auditLogs.list({
        tokenId: readOnlyTok.id,
        decision: "denied",
      });
      expect(
        mixedDeniedLogs.some((l) => l.action === "get_audit_logs" && l.transport === "mcp"),
      ).toBe(true);

      // --- Cross-principal Mcp-Session-Id isolation & DELETE isolation ---
      const initARes = await fetch(`${baseUrl}/mcp?toolsets=knowledge`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenByActor.readOnly}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "init-a",
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "principal-a", version: "1.0.0" },
          },
        }),
      });
      expect(initARes.status).toBe(200);
      const sessionIdA = initARes.headers.get("mcp-session-id");
      expect(sessionIdA).toBeTruthy();

      // Principal B tries to overwrite Principal A's session with ?toolsets=daily and then DELETE it
      await fetch(`${baseUrl}/mcp?toolsets=daily`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenByActor.appendOnly}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-session-id": sessionIdA!,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: "hijack-post", method: "tools/list", params: {} }),
      });
      await fetch(`${baseUrl}/mcp`, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${tokenByActor.appendOnly}`,
          "mcp-session-id": sessionIdA!,
        },
      });

      // Principal A's session must remain intact with original `knowledge` toolset (no daily-only tools)
      const listAfterHijackRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenByActor.readOnly}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-session-id": sessionIdA!,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: "list-a", method: "tools/list", params: {} }),
      });
      expect(listAfterHijackRes.status).toBe(200);
      const listAfterHijack = (await listAfterHijackRes.json()) as {
        readonly result: { readonly tools: Array<{ readonly name: string }> };
      };
      const namesAfterHijack = listAfterHijack.result.tools.map((t) => t.name);
      expect(namesAfterHijack).toContain("list_documents");
      expect(namesAfterHijack).not.toContain("manage_task");

      // --- X-Inkade-Mcp-Ui: 1 header enables show_inkade_view without experimental capability ---
      const uiHeaderClient = new Client({ name: "matrix-mcp-ui-header", version: "1.0.0" });
      const uiHeaderTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: {
          headers: {
            authorization: `Bearer ${tokenByActor.readOnly}`,
            "x-inkade-mcp-ui": "1",
          },
        },
      });
      transports.push(uiHeaderTransport);
      await uiHeaderClient.connect(uiHeaderTransport);
      const uiListed = await uiHeaderClient.listTools();
      expect(uiListed.tools.map((t) => t.name)).toContain("show_inkade_view");
      expect(readOnlyListed.tools.map((t) => t.name)).not.toContain("show_inkade_view");
    } finally {
      await Promise.all(transports.map((t) => t.close()));
    }
  }, 60_000);

  test("locks POST /api/v1/bootstrap/setup and POST /api/auth/sign-up/* after owner bootstrap and blocks unauth private routes", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-matrix-bootstrap-lock-",
      localAutoAuth: false,
    });
    const cookieFetch = createCookieFetch();
    const ownerSdk = createInkadeClient({ baseUrl, fetch: cookieFetch });

    // Initial owner bootstrap succeeds
    const setupRes = await ownerSdk.bootstrap.setupOwner({
      name: "Primary Owner",
      email: "owner-lock@inkade.local",
      password: "strong-owner-password-2026",
    });
    expect(setupRes.user.email).toBe("owner-lock@inkade.local");

    // Second POST /api/v1/bootstrap/setup is locked with 409 CONFLICT
    const secondSetup = await fetch(`${baseUrl}/api/v1/bootstrap/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Attacker Owner",
        email: "attacker@inkade.local",
        password: "attacker-password-2026",
      }),
    });
    expect(secondSetup.status).toBe(409);
    const secondSetupBody = (await secondSetup.json()) as {
      readonly error?: { readonly code?: string };
    };
    expect(secondSetupBody.error?.code).toBe("CONFLICT");

    // Public POST /api/auth/sign-up/email is locked with 403 SIGNUP_DISABLED
    const signUpRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Rogue User",
        email: "rogue@inkade.local",
        password: "rogue-password-2026",
      }),
    });
    expect(signUpRes.status).toBe(403);
    const signUpBody = (await signUpRes.json()) as { readonly error?: { readonly code?: string } };
    expect(signUpBody.error?.code).toBe("SIGNUP_DISABLED");

    // Unauthenticated access to private routes (including /connect/plugins/archive, /ingest/audio, and /admin/memory-diagnostics) fails with 401
    const unauthArchive = await fetch(`${baseUrl}/api/v1/connect/plugins/archive`);
    expect(unauthArchive.status).toBe(401);
    const unauthMemoryDiagnostics = await fetch(`${baseUrl}/api/v1/admin/memory-diagnostics`);
    expect(unauthMemoryDiagnostics.status).toBe(401);
    const unauthAudio = await fetch(`${baseUrl}/api/v1/ingest/audio`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "memo.webm",
        mimeType: "audio/webm",
        contentBase64: Buffer.from("abc").toString("base64"),
      }),
    });
    expect(unauthAudio.status).toBe(401);

    const unauthBootLocked = await fetch(`${baseUrl}/api/v1/session/boot`);
    expect(unauthBootLocked.status).toBe(200);
    expect(unauthBootLocked.headers.get("cache-control")).toBe("no-store, private");
    const unauthBootLockedJson = (await unauthBootLocked.json()) as Record<string, unknown>;
    expect(unauthBootLockedJson.authenticated).toBe(false);
    expect(unauthBootLockedJson.authStatus).toBe("unauthenticated");
    expect(unauthBootLockedJson.whoami ?? null).toBeNull();
    expect(unauthBootLockedJson.spaces ?? null).toBeNull();
    expect(unauthBootLockedJson.workspaceSummary ?? null).toBeNull();
  });

  test("thread binding created_by_token_id is server-derived, read-only tokens stay forbidden, and hashes never leak", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-matrix-binding-provenance-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Matrix Provenance Document",
      contentMarkdown: "# Provenance",
    });

    const readToken = await adminSdk.tokens.create({
      name: "matrix-read-only",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const readRes = await fetch(`${baseUrl}/api/v1/thread-bindings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${readToken.rawToken}`,
      },
      body: JSON.stringify({
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_matrix_read_forbidden",
        title: "Read token cannot bind",
      }),
    });
    expect(readRes.status).toBe(403);

    const writeToken = await adminSdk.tokens.create({
      name: "matrix-write-provenance",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const createRes = await fetch(`${baseUrl}/api/v1/thread-bindings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${writeToken.rawToken}`,
      },
      body: JSON.stringify({
        target: { entityType: "document", entityId: doc.id },
        adeKind: "codex",
        externalThreadId: "thr_matrix_write_provenance",
        title: "Server derived provenance",
        createdByTokenId: "tok_forged_matrix",
        created_by_token_id: "tok_forged_matrix",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      readonly binding: {
        readonly createdByTokenId: string | null;
        readonly tokenScopeSummary: { readonly permission: string; readonly readOnly: boolean } | null;
      };
    };
    expect(created.binding.createdByTokenId).toBe(writeToken.token.id);
    expect(created.binding.tokenScopeSummary?.permission).toBe("write");
    expect(created.binding.tokenScopeSummary?.readOnly).toBe(false);
    const rawBody = JSON.stringify(created);
    expect(rawBody).not.toContain(writeToken.rawToken);
    expect(rawBody).not.toContain("tokenHash");
    expect(rawBody).not.toContain("token_hash");
  });
});
