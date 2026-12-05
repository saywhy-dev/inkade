import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { unzipSync } from "fflate";
import {
  asApprovalId,
  asAuditBatchId,
  asUserId,
  type ApiTokenId,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { Principal } from "./types.ts";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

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
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body?: unknown;
  readonly actors: readonly Exclude<ActorKey, "revoked">[];
  readonly assertClean: (rawBody: string, actor: Exclude<ActorKey, "revoked">) => void;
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
    await adminSdk.ai.updateSettings({
      enabled: true,
      provider: "openai",
      baseUrl: "https://api.openai.example/v1",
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

    const allowedAtt = await adminSdk.attachments.upload({
      documentId: allowedArticle.id,
      filename: "allowed.txt",
      mimeType: "text/plain",
      data: new TextEncoder().encode("allowed bytes"),
    });
    const secretAtt = await adminSdk.attachments.upload({
      documentId: secretArticle.id,
      filename: "secret.txt",
      mimeType: "text/plain",
      data: new TextEncoder().encode(`secret bytes ${SECRET_CANARY}`),
    });
    const orphanAtt = await adminSdk.attachments.upload({
      filename: "orphan-matrix.txt",
      mimeType: "text/plain",
      data: new TextEncoder().encode(`orphan bytes ${SECRET_CANARY}`),
    });

    const allowedBinding = await adminSdk.threadBindings.upsert({
      documentId: allowedArticle.id,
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
      documentId: secretArticle.id,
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

    const allowedHighlight = await adminSdk.highlights.create(allowedArticle.id, {
      quote: "Public workspace notes.",
      color: "amber",
    });
    const secretHighlight = await adminSdk.highlights.create(secretArticle.id, {
      quote: `Confidential payroll ${SECRET_CANARY}.`,
      color: "rose",
    });

    const ownerPrincipal: Principal = {
      kind: "user",
      userId: asUserId("usr_local_owner"),
      workspaceId: DEFAULT_WORKSPACE_ID,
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

    const secretCommentRes = await instance.services.highlight.addComment(
      ownerPrincipal,
      secretHighlight.id,
      { bodyMarkdown: `Secret review comment ${SECRET_CANARY}` },
    );
    expect(secretCommentRes.comment.id).toBeTruthy();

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

    // Create a Context Pack pinning BOTH allowed and secret docs
    const matrixPack = await adminSdk.contextPacks.create({
      name: "Matrix Mixed Pack",
      slug: "matrix-mixed-pack",
      maxTokens: 1000,
      rules: {
        pinnedDocIds: [secretArticle.id, allowedArticle.id],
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
    const wrongKindTok = await issueToken("matrix-wrong-kind-clip-only", {
      permission: "write",
      spaceIds: [spcAllowed.id],
      includeDescendants: true,
      allowedKinds: ["clip"],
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
        name: "GET allowed article with wrongKind (clip-only)",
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
        name: "DELETE allowed article soft_delete",
        method: "DELETE",
        path: `/api/v1/documents/${allowedArticle.id}`,
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE allowed clip hard_delete (denyHardDelete)",
        method: "DELETE",
        path: `/api/v1/documents/${allowedClip.id}?hard=true`,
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
      // Spaces & schemas
      {
        name: "GET secret space",
        method: "GET",
        path: `/api/v1/spaces/${spcSecret.id}`,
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
        name: "PUT secret space schema",
        method: "PUT",
        path: `/api/v1/spaces/${spcSecret.id}/schema`,
        body: { fields: [] },
        actors: ALL_ACTORS,
      },
      // Tasks
      {
        name: "POST task on secret outline",
        method: "POST",
        path: "/api/v1/tasks",
        body: { documentId: secretOutline.id, contentMarkdown: "hack task" },
        actors: ALL_ACTORS,
      },
      {
        name: "POST reschedule task on secret node",
        method: "POST",
        path: "/api/v1/tasks/reschedule",
        body: { nodeId: secretNode.id, scheduledDate: "2026-12-31" },
        actors: ALL_ACTORS,
      },
      // Highlights & comments
      {
        name: "GET highlights on secret article",
        method: "GET",
        path: `/api/v1/documents/${secretArticle.id}/highlights`,
        actors: ALL_ACTORS,
      },
      {
        name: "POST highlight on secret article",
        method: "POST",
        path: `/api/v1/documents/${secretArticle.id}/highlights`,
        body: { quote: SECRET_CANARY, color: "amber" },
        actors: ALL_ACTORS,
      },
      {
        name: "DELETE allowed highlight (readOnly/appendOnly/wrongKind)",
        method: "DELETE",
        path: `/api/v1/highlights/${allowedHighlight.id}`,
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
        name: "POST saved-view (admin-only)",
        method: "POST",
        path: "/api/v1/saved-views",
        body: { name: "Rogue View" },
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
    ];

    let totalRestDeniedAssertions = 0;
    for (const testCase of restDeniedCases) {
      for (const actor of testCase.actors) {
        const res = await fetch(`${baseUrl}${testCase.path}`, {
          method: testCase.method,
          headers: {
            authorization: `Bearer ${tokenByActor[actor]}`,
            ...(testCase.body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(testCase.body !== undefined ? { body: JSON.stringify(testCase.body) } : {}),
        });
        const expectedStatus = actor === "revoked" ? 401 : 403;
        if (res.status !== expectedStatus) {
          const text = await res.text();
          throw new Error(
            `REST breach on [${testCase.name}] actor=${actor}: expected ${expectedStatus}, got ${res.status} (${text})`,
          );
        }
        totalRestDeniedAssertions += 1;
      }
    }
    expect(restDeniedCases.length).toBeGreaterThanOrEqual(30);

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
        expect(parsed.items.every((i) => i.kind === "clip")).toBe(true);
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
            expect(parsed.hits.every((h) => h.kind === "clip")).toBe(true);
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
            expect(parsed.hits.every((h) => h.kind === "clip")).toBe(true);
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
        assertClean: assertContextPackClean,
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
    ];

    for (const testCase of restIsolatedCases) {
      for (const actor of testCase.actors) {
        const res = await fetch(`${baseUrl}${testCase.path}`, {
          method: testCase.method,
          headers: {
            authorization: `Bearer ${tokenByActor[actor]}`,
            ...(testCase.body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(testCase.body !== undefined ? { body: JSON.stringify(testCase.body) } : {}),
        });
        expect(res.status).toBe(200);
        const text = await res.text();
        testCase.assertClean(text, actor);
      }
      // Revoked token must still get 401 on every isolated endpoint
      const revokedRes = await fetch(`${baseUrl}${testCase.path}`, {
        method: testCase.method,
        headers: {
          authorization: `Bearer ${tokenByActor.revoked}`,
          ...(testCase.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(testCase.body !== undefined ? { body: JSON.stringify(testCase.body) } : {}),
      });
      expect(revokedRes.status).toBe(401);
    }

    // Export ZIP must never leak secret docs (and revoked gets 401)
    for (const actor of ACTIVE_RESTRICTED) {
      const zipRes = await fetch(`${baseUrl}/api/v1/export/zip`, {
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
    const revokedZipRes = await fetch(`${baseUrl}/api/v1/export/zip`, {
      headers: { authorization: `Bearer ${tokenByActor.revoked}` },
    });
    expect(revokedZipRes.status).toBe(401);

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
            documentId: secretArticle.id,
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
          tool: "upsert_task",
          args: { taskId: secretNode.id, scheduledDate: "2026-12-31" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "upsert_task",
          args: { documentId: secretOutline.id, title: "hack task" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "list_highlights",
          args: { documentId: secretArticle.id },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "create_highlight",
          args: { documentId: secretArticle.id, quote: SECRET_CANARY, color: "amber" },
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
          tool: "get_space_schema",
          args: { spaceId: spcSecret.id },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "upsert_space_schema",
          args: { spaceId: spcSecret.id, fields: [] },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "request_human_decision",
          args: { documentId: secretArticle.id, question: "Allow leak?" },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "list_highlights",
          args: { documentId: secretArticle.id, includeComments: true },
          actors: ACTIVE_RESTRICTED,
        },
        {
          tool: "reply_comment_thread",
          args: { highlightId: secretHighlight.id, bodyMarkdown: "hack" },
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

      let totalMcpDeniedAssertions = 0;
      for (const testCase of mcpDeniedCases) {
        for (const actor of testCase.actors) {
          const res = await mcpClients[actor].callTool({
            name: testCase.tool,
            arguments: testCase.args,
          });
          const text = readToolText(res);
          expect(res.isError).toBe(true);
          expect(text).toContain("FORBIDDEN");
          expect(text).not.toContain(SECRET_CANARY);
          totalMcpDeniedAssertions += 1;
        }
      }

      const mcpIsolatedCases: readonly McpIsolatedCase[] = [
        {
          tool: "list_spaces",
          args: {},
          actors: ACTIVE_RESTRICTED,
          assertClean: (text) => {
            expect(text).not.toContain(spcSecret.id);
            expect(text).not.toContain("Secret Space");
          },
        },
        {
          tool: "search_documents",
          args: { q: SECRET_CANARY, mode: "keyword" },
          actors: ACTIVE_RESTRICTED,
          assertClean: (text) => assertNoSecretLeak(text),
        },
        {
          tool: "list_documents",
          args: {},
          actors: ACTIVE_RESTRICTED,
          assertClean: (text, actor) => {
            assertNoSecretLeak(text);
            if (actor === "wrongKind") {
              expect(text).not.toContain(allowedArticle.id);
              expect(text).not.toContain(allowedOutline.id);
            }
          },
        },
        {
          tool: "list_bound_threads",
          args: {},
          actors: ACTIVE_RESTRICTED,
          assertClean: (text) => assertNoSecretLeak(text),
        },
        {
          tool: "list_tasks",
          args: {},
          actors: ACTIVE_RESTRICTED,
          assertClean: (text) => assertNoSecretLeak(text),
        },
        {
          tool: "search_documents",
          args: { q: SECRET_CANARY, mode: "hybrid" },
          actors: ACTIVE_RESTRICTED,
          assertClean: (text) => assertNoSecretLeak(text),
        },
        {
          tool: "get_context_pack",
          args: { slug: "matrix-mixed-pack", maxTokens: 1000 },
          actors: ACTIVE_RESTRICTED,
          assertClean: assertContextPackClean,
        },
        {
          tool: "get_viewer_context",
          args: {},
          actors: ACTIVE_RESTRICTED,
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

      expect(restDeniedCases.length + restIsolatedCases.length + 1).toBeGreaterThanOrEqual(65);
      expect(mcpDeniedCases.length + mcpIsolatedCases.length).toBeGreaterThanOrEqual(38);
      expect(totalRestDeniedAssertions).toBeGreaterThanOrEqual(200);
      expect(totalMcpDeniedAssertions).toBeGreaterThanOrEqual(80);
    } finally {
      await Promise.all(transports.map((t) => t.close()));
    }
  });
});
