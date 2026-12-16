import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInkadeApp } from "../../apps/server/src/app.ts";

export interface SeededMobileSmokeFixtures {
  readonly todayDate: string;
  readonly customSpaceId: string;
  readonly articleId: string;
  readonly articleTitle: string;
  readonly outlineId: string;
  readonly inboxDocId: string;
  readonly dailyDocId: string;
  readonly commentId: string;
  readonly threadBindingId: string;
  readonly secondWorkspaceId: string;
  readonly secondWorkspaceName: string;
  readonly scopedToken: string;
  readonly scopedTokenId: string;
}

export interface RunningMobileSmokeServer {
  readonly port: number;
  readonly baseUrl: string;
  readonly tempDir: string;
  readonly seeded: SeededMobileSmokeFixtures;
  readonly stop: () => Promise<void>;
}

function getTodayIsoDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function apiJson<T>(
  baseUrl: string,
  method: "GET" | "POST" | "PATCH",
  path: string,
  payload?: unknown,
): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    ...(payload !== undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }
      : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Seed ${method} ${path} failed (${res.status}): ${text}`);
  return JSON.parse(text) as T;
}

function buildSeededArticleMarkdown(versionTag: string): string {
  return [
    "# Mobile Editor Bridge Architecture",
    "",
    "## Executive Summary",
    "",
    `Revision ${versionTag}: The **Mobile Editor Bridge** synchronizes React Native chrome with the offline TipTap & ProseMirror canvas.`,
    "",
    "### Formulas & Diagrams",
    "",
    "Inline math: $E = mc^2$, block sum:",
    "",
    "$$",
    "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
    "$$",
    "",
    "```ts",
    'export const verifyBridge = (ready: boolean): string => (ready ? "ok" : "pending");',
    "```",
    "",
    "```mermaid",
    "flowchart LR",
    "  Native[RN Shell] --> Bridge[Bridge v2] --> Canvas[Mobile Canvas]",
    "```",
    "",
    "- [x] Verify standalone mobile-editor bundle",
    "- [ ] Inspect revision history diff sheet",
    "",
    "#mobile-e2e #architecture",
  ].join("\n");
}

async function seedDocumentsAndHighlights(baseUrl: string, spaceId: string) {
  const articleTitle = "Mobile Editor Bridge Architecture";
  const article = (
    await apiJson<{ readonly document: { readonly id: string } }>(baseUrl, "POST", "/api/v1/documents", {
      spaceId,
      kind: "article",
      title: articleTitle,
      contentMarkdown: buildSeededArticleMarkdown("v1"),
      tags: ["mobile-e2e", "architecture"],
      pinned: true,
    })
  ).document;

  await apiJson(baseUrl, "PATCH", `/api/v1/documents/${encodeURIComponent(article.id)}`, {
    contentMarkdown: buildSeededArticleMarkdown("v2"),
    changeSummary: "Record v2 revision for mobile E2E inspection",
  });

  const comment = (
    await apiJson<{ readonly comment: { readonly id: string } }>(
      baseUrl,
      "POST",
      "/api/v1/comments",
      {
        targetType: "document",
        targetId: article.id,
        anchorKind: "text_quote",
        anchor: {
          quote: "Mobile Editor Bridge",
          prefixContext: "Revision v2: The **",
          suffixContext: "** synchronizes React Native",
        },
        color: "amber",
        bodyMarkdown: "Anchored highlight verified during Android smoke pass.",
      },
    )
  ).comment;

  const outline = (
    await apiJson<{ readonly document: { readonly id: string } }>(baseUrl, "POST", "/api/v1/documents", {
      spaceId,
      kind: "outline",
      title: "Mobile Release Roadmap",
      tags: ["mobile-e2e", "roadmap"],
    })
  ).document;
  const rootNode = (
    await apiJson<{ readonly node: { readonly id: string } }>(baseUrl, "POST", "/api/v1/outline-nodes", {
      documentId: outline.id,
      contentMarkdown: "Verify offline-first mobile surfaces",
    })
  ).node;
  await apiJson(baseUrl, "POST", "/api/v1/outline-nodes", {
    documentId: outline.id,
    parentNodeId: rootNode.id,
    contentMarkdown: "Confirm Mermaid and KaTeX render offline",
    checked: true,
  });

  const inboxDoc = (
    await apiJson<{ readonly document: { readonly id: string } }>(baseUrl, "POST", "/api/v1/documents", {
      spaceId: "spc_inbox",
      kind: "article",
      title: "Inbox Triage Fixture",
      contentMarkdown: "Queued reading note for mobile Inbox triage.",
      tags: ["triage", "mobile-e2e"],
    })
  ).document;

  return { articleId: article.id, articleTitle, commentId: comment.id, outlineId: outline.id, inboxDocId: inboxDoc.id };
}

async function seedWorkspaceFixtures(baseUrl: string): Promise<SeededMobileSmokeFixtures> {
  const todayDate = getTodayIsoDate();
  const customSpaceId = (
    await apiJson<{ readonly space: { readonly id: string } }>(baseUrl, "POST", "/api/v1/spaces", {
      name: "Architecture Lab",
      slug: "architecture-lab",
      icon: "flask",
      color: "#6366f1",
    })
  ).space.id;

  const docs = await seedDocumentsAndHighlights(baseUrl, customSpaceId);

  await apiJson(baseUrl, "POST", "/api/v1/tasks", {
    spaceId: customSpaceId,
    title: "Review Android E2E smoke report",
    scheduledDate: todayDate,
    priority: "p1",
  });
  await apiJson(baseUrl, "POST", "/api/v1/tasks", {
    spaceId: customSpaceId,
    title: "Audit iOS Simulator release bundle",
    priority: "p2",
  });

  const dailyDocId = (
    await apiJson<{ readonly document: { readonly id: string } }>(
      baseUrl,
      "POST",
      `/api/v1/documents/daily/${encodeURIComponent(todayDate)}`,
    )
  ).document.id;
  await apiJson(baseUrl, "POST", "/api/v1/outline-nodes", {
    documentId: dailyDocId,
    contentMarkdown: "Daily standup: verify [[Mobile Editor Bridge Architecture]] on Android",
  });

  const threadBindingId = (
    await apiJson<{ readonly binding: { readonly id: string } }>(baseUrl, "POST", "/api/v1/thread-bindings", {
      target: { entityType: "document", entityId: docs.articleId },
      adeKind: "codex",
      externalThreadId: "thr_android_smoke_01",
      title: "Mobile E2E Architecture Review",
      status: "waiting_input",
      lastSummary: "Ready for human review on mobile Threads tab.",
      unreadResult: true,
      progressSteps: [
        { id: "step_1", label: "Verify mobile-editor bundle", status: "completed" },
        { id: "step_2", label: "Await mobile E2E sign-off", status: "running" },
      ],
    })
  ).binding.id;

  const secondWorkspaceName = "Enterprise Mobile Team";
  const secondWorkspaceId = (
    await apiJson<{ readonly workspace: { readonly workspaceId: string } }>(
      baseUrl,
      "POST",
      "/api/v1/workspaces",
      { name: secondWorkspaceName, slug: "enterprise-mobile-team" },
    )
  ).workspace.workspaceId;

  const tokenRes = await apiJson<{
    readonly token: { readonly id: string };
    readonly rawToken: string;
  }>(baseUrl, "POST", "/api/v1/tokens", {
    name: "Android Smoke Scoped Token",
    scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
  });

  return {
    todayDate,
    customSpaceId,
    ...docs,
    dailyDocId,
    threadBindingId,
    secondWorkspaceId,
    secondWorkspaceName,
    scopedToken: tokenRes.rawToken,
    scopedTokenId: tokenRes.token.id,
  };
}

export async function startAndSeedMobileSmokeServer(): Promise<RunningMobileSmokeServer> {
  const repoRoot = resolve(import.meta.dir, "../..");
  const candidateWebDist = resolve(repoRoot, "apps/web/dist");
  const webDistDir = existsSync(join(candidateWebDist, "index.html")) ? candidateWebDist : undefined;
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-android-e2e-"));

  const instance = createInkadeApp({
    dbPath: join(tempDir, "inkade-mobile-e2e.db"),
    dataDir: tempDir,
    localAutoAuth: true,
    allowSignup: false,
    authSecret: "inkade-android-e2e-smoke-secret-min-32-characters",
    ...(webDistDir ? { webDistDir } : {}),
  });
  await instance.ready;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => instance.fetch(req),
    idleTimeout: 120,
  });
  const port = server.port;
  if (typeof port !== "number" || port <= 0) {
    await server.stop(true);
    instance.close();
    rmSync(tempDir, { recursive: true, force: true });
    throw new Error("Failed to bind ephemeral port for mobile E2E server.");
  }

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    try { await server.stop(true); } catch { /* ignore */ }
    try { instance.close(); } catch { /* ignore */ }
    try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const health = await apiJson<{ readonly ok: boolean }>(baseUrl, "GET", "/api/v1/health");
    if (!health.ok) throw new Error("Ephemeral Inkade server failed /api/v1/health check.");
    const seeded = await seedWorkspaceFixtures(baseUrl);
    return { port, baseUrl, tempDir, seeded, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
