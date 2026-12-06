#!/usr/bin/env bun
/**
 * Idempotent showcase workspace seeder for Inkade screenshots and local evaluations.
 *
 * Usage:
 *   bun run scripts/seed-showcase.ts --url http://localhost:3498
 *   INKADE_SHOWCASE_URL=http://localhost:3456 INKADE_TOKEN=ink_... bun run scripts/seed-showcase.ts
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  formatLocalIsoDate,
  shiftLocalCalendarDate,
  type CreateApiTokenInput,
  type CreateDocumentInput,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "../packages/core/src/index.ts";
import { createInkadeClient, type InkadeClient } from "../packages/sdk/src/index.ts";

interface ShowcaseManifest {
  readonly subSpaces: ReadonlyArray<{ readonly key: string; readonly parentKey: "research" | "projects"; readonly slug: string; readonly name: string; readonly icon: string; readonly color: string; readonly defaultKind: DocumentKind }>;
  readonly bridgeSessions: ReadonlyArray<{ readonly harnessName: "claude-code" | "codex"; readonly adeKind: "claude-code" | "codex"; readonly externalThreadId: string; readonly capabilities: { readonly wake: boolean; readonly nudge: boolean; readonly monitor: boolean } }>;
  readonly documents: ReadonlyArray<{ readonly key: string; readonly spaceKey: string; readonly kind: DocumentKind; readonly title: string; readonly tags: string[]; readonly pinned?: boolean; readonly sourceUrl?: string; readonly contentLines: readonly string[] }>;
  readonly heroHighlights: ReadonlyArray<{ readonly quote: string; readonly color: "amber" | "emerald"; readonly noteMarkdown: string; readonly commentMarkdown?: string }>;
  readonly heroBindings?: ReadonlyArray<{
    readonly adeKind: "claude-code" | "codex";
    readonly externalThreadId: string;
    readonly title: string;
    readonly status: "completed" | "running";
    readonly selectionAnchor?: { readonly quote: string };
    readonly lastSummary: string;
  }>;
  readonly dailySections: ReadonlyArray<{
    readonly heading: string;
    readonly items: ReadonlyArray<{
      readonly contentMarkdown: string;
      readonly checked?: boolean;
      readonly priority?: "p1" | "p2" | "p3";
      readonly scheduledForToday?: boolean;
      readonly scheduledSlot?: "morning" | "afternoon" | "evening";
      readonly durationMin?: number;
      readonly mirrorToRoadmap?: boolean;
      readonly agentFollowUpMarkdown?: string;
      readonly binding?: { readonly adeKind: "claude-code" | "codex"; readonly externalThreadId: string; readonly title: string; readonly status: "completed" | "running"; readonly lastSummary: string };
    }>;
  }>;
  readonly kanbanTasks: ReadonlyArray<{ readonly title: string; readonly spaceKey: string; readonly dayOffset: number | null; readonly priority: "p1" | "p2" | "p3"; readonly durationMin: number }>;
}

const FIXTURES_DIR = resolve(import.meta.dir, "fixtures", "showcase");

export async function ensureTokenByName(
  client: Pick<InkadeClient, "tokens">,
  input: CreateApiTokenInput,
): Promise<{ readonly id: string; readonly tokenPrefix: string }> {
  const existing = (await client.tokens.list()).find((t) => t.name === input.name);
  if (existing) return { id: existing.id, tokenPrefix: existing.tokenPrefix };
  const created = await client.tokens.create(input);
  return { id: created.token.id, tokenPrefix: created.token.tokenPrefix };
}

async function ensureDocument(
  client: InkadeClient,
  existingDocs: DocumentSummary[],
  input: CreateDocumentInput,
): Promise<DocumentSummary> {
  const titleLower = (input.title ?? "").toLowerCase();
  const match = existingDocs.find((d) => d.title.toLowerCase() === titleLower);
  if (match) return match;
  const created = await client.documents.create(input);
  existingDocs.push(created);
  return created;
}

async function ensureHeroBindings(
  client: InkadeClient,
  documentId: DocumentSummary["id"],
  bindings: ShowcaseManifest["heroBindings"],
): Promise<void> {
  if (!bindings || bindings.length === 0) return;
  const existing = await client.threadBindings.list({ documentId });
  const existingExternalIds = new Set(existing.map((b) => b.externalThreadId));
  for (const spec of bindings) {
    if (existingExternalIds.has(spec.externalThreadId)) continue;
    await client.threadBindings.upsert({
      documentId,
      adeKind: spec.adeKind,
      externalThreadId: spec.externalThreadId,
      title: spec.title,
      status: spec.status,
      ...(spec.selectionAnchor ? { selectionAnchor: spec.selectionAnchor } : {}),
      lastSummary: spec.lastSummary,
      unreadResult: false,
    });
  }
}

async function seedHeroDoc(
  client: InkadeClient,
  existingDocs: DocumentSummary[],
  spaceId: SpaceId,
  refs: Readonly<Record<string, DocumentSummary>>,
  manifest: ShowcaseManifest,
): Promise<DocumentSummary> {
  const title = "Dual-Origin Agent Workspace Architecture";
  let heroDoc = existingDocs.find((d) => d.title === title);
  if (heroDoc && (await client.artifacts.list(heroDoc.id)).length > 0) {
    await ensureHeroBindings(client, heroDoc.id, manifest.heroBindings);
    return heroDoc;
  }

  heroDoc = await ensureDocument(client, existingDocs, {
    spaceId,
    kind: "article",
    title,
    tags: ["architecture", "sandbox", "security"],
    pinned: true,
    contentMarkdown: "Initializing architecture showcase...",
  });
  const fullDoc = await client.documents.get(heroDoc.id);
  const artifactHtml = readFileSync(join(FIXTURES_DIR, "sandbox-simulator.html"), "utf8");
  const heroTemplate = readFileSync(join(FIXTURES_DIR, "hero-architecture.md"), "utf8");
  const artRes = await client.artifacts.create(fullDoc.id, {
    title: "Scope & Latency Sandbox Simulator",
    htmlSource: artifactHtml,
    heightPx: 212,
    capabilities: { theme: true, sources: true, comment: true, network: "none" },
    sources: [refs.rfcScope, refs.wakeSpec]
      .filter((doc): doc is DocumentSummary => Boolean(doc))
      .map((doc) => ({ kind: "document" as const, label: doc.title, documentId: doc.id, title: doc.title, refreshedAt: new Date().toISOString() })),
    fallbackMarkdown: "| Concurrent Agents | FTS5 P95 Latency | Coalesced Wake |\n| --- | --- | --- |\n| 6 Agents | 11 ms | 14 req/m |",
  });
  const updated = await client.documents.update(fullDoc.id, {
    contentMarkdown: heroTemplate.replaceAll("{{ARTIFACT_ID}}", artRes.artifact.id),
    expectedVersion: fullDoc.version,
    changeSummary: "Seed showcase architecture article and sandbox simulator",
  });
  for (const hlSpec of manifest.heroHighlights) {
    const hl = await client.highlights.create(updated.id, { quote: hlSpec.quote, color: hlSpec.color, noteMarkdown: hlSpec.noteMarkdown });
    if (hlSpec.commentMarkdown) await client.highlights.addComment(hl.id, { bodyMarkdown: hlSpec.commentMarkdown });
  }
  await ensureHeroBindings(client, updated.id, manifest.heroBindings);
  return updated;
}

async function seedDailyAndRoadmap(
  client: InkadeClient,
  existingDocs: DocumentSummary[],
  projectsSpaceId: SpaceId,
  todayIso: string,
  sections: ShowcaseManifest["dailySections"],
): Promise<DocumentSummary["id"]> {
  const roadmapDoc = await ensureDocument(client, existingDocs, { spaceId: projectsSpaceId, kind: "outline", title: "Engineering Roadmap & Triage", tags: ["roadmap", "infra"], contentMarkdown: "" });
  if ((await client.outlineNodes.list(roadmapDoc.id)).length === 0) {
    await client.outlineNodes.create({ documentId: roadmapDoc.id, contentMarkdown: "Milestone checklist synced from [[Release v1.0 Readiness]] & Daily Focus" });
  }
  const dailyDocId = (await client.documents.getDaily(todayIso)).document.id;
  if ((await client.outlineNodes.list(dailyDocId)).length > 1) return dailyDocId;

  for (const section of sections) {
    const headingNode = await client.outlineNodes.create({ documentId: dailyDocId, contentMarkdown: section.heading });
    for (const item of section.items) {
      const node = await client.outlineNodes.create({
        documentId: dailyDocId,
        parentNodeId: headingNode.id,
        contentMarkdown: item.contentMarkdown,
        ...(item.checked !== undefined ? { checked: item.checked } : {}),
        ...(item.priority !== undefined ? { priority: item.priority } : {}),
        ...(item.scheduledForToday ? { scheduledDate: todayIso } : {}),
        ...(item.scheduledSlot !== undefined ? { scheduledSlot: item.scheduledSlot } : {}),
        ...(item.durationMin !== undefined ? { durationMin: item.durationMin } : {}),
      });
      if (item.binding) {
        const binding = await client.threadBindings.upsert({ documentId: dailyDocId, nodeId: node.id, ...item.binding, unreadResult: false });
        if (item.agentFollowUpMarkdown) {
          await client.outlineNodes.create({ documentId: dailyDocId, parentNodeId: node.id, contentMarkdown: item.agentFollowUpMarkdown, authorType: "agent", authorId: item.binding.adeKind, sourceBindingId: binding.id });
        }
      }
      if (item.mirrorToRoadmap) await client.outlineNodes.mirror(node.id, { targetDocumentId: roadmapDoc.id, parentNodeId: null });
    }
  }
  return dailyDocId;
}

export async function seedShowcase(options: { readonly baseUrl: string; readonly token?: string | undefined; readonly workspacePath: string }): Promise<Record<string, unknown>> {
  const manifest = JSON.parse(readFileSync(join(FIXTURES_DIR, "showcase-manifest.json"), "utf8")) as ShowcaseManifest;
  const client = createInkadeClient({ baseUrl: options.baseUrl, token: options.token });
  if (!(await client.bootstrap.health()).ok) throw new Error(`Inkade health check failed on ${options.baseUrl}`);

  const allSpaces = [...(await client.spaces.list())];
  const findSpace = (slug: string, fallbackId: string): Space => {
    const found = allSpaces.find((s) => s.slug === slug) ?? allSpaces.find((s) => s.id === fallbackId);
    if (!found) throw new Error(`Missing required root space "${slug}"`);
    return found;
  };
  const spaces: Record<string, Space> = {
    research: findSpace("research", "spc_research"),
    projects: findSpace("projects", "spc_projects"),
    inbox: findSpace("inbox", "spc_inbox"),
  };
  for (const sub of manifest.subSpaces) {
    const parentId = spaces[sub.parentKey]!.id;
    const match = allSpaces.find((s) => s.slug === sub.slug || (s.parentId === parentId && s.name.trim().toLowerCase() === sub.name.toLowerCase()));
    if (match) { spaces[sub.key] = match; continue; }
    const created = await client.spaces.create({ parentId, name: sub.name, icon: sub.icon, color: sub.color, defaultKind: sub.defaultKind });
    allSpaces.push(created);
    spaces[sub.key] = created;
  }

  const sampleToken = await ensureTokenByName(client, {
    name: "Claude Code · Research Agent",
    scope: { permission: "write", spaceIds: [spaces.research!.id, spaces.rfcs!.id, spaces.projects!.id, spaces.release!.id], includeDescendants: true, denyHardDelete: true },
  });
  await ensureTokenByName(client, {
    name: "Codex · Nightly Digest Reader",
    scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
  });
  for (const session of manifest.bridgeSessions) {
    await client.threadBindings.heartbeatBridgeSession({ ...session, workspacePath: options.workspacePath });
  }

  const existingDocs = [...(await client.documents.list({ limit: 100 }))];
  const docsByKey: Record<string, DocumentSummary> = {};
  for (const docSpec of manifest.documents) {
    docsByKey[docSpec.key] = await ensureDocument(client, existingDocs, {
      spaceId: spaces[docSpec.spaceKey]!.id, kind: docSpec.kind, title: docSpec.title, tags: [...docSpec.tags], contentMarkdown: docSpec.contentLines.join("\n"),
      ...(docSpec.pinned !== undefined ? { pinned: docSpec.pinned } : {}), ...(docSpec.sourceUrl !== undefined ? { sourceUrl: docSpec.sourceUrl } : {}),
    });
  }

  const heroDoc = await seedHeroDoc(client, existingDocs, spaces.research!.id, docsByKey, manifest);
  const now = new Date();
  const todayIso = formatLocalIsoDate(now);
  const dailyDocId = await seedDailyAndRoadmap(client, existingDocs, spaces.projects!.id, todayIso, manifest.dailySections);

  const existingTaskTitles = new Set((await client.tasks.list()).map((t) => t.node.contentText));
  for (const item of manifest.kanbanTasks) {
    if (existingTaskTitles.has(item.title.replace(/\s+#\S+/g, "").trim()) || existingTaskTitles.has(item.title)) continue;
    await client.tasks.create({
      title: item.title, spaceId: spaces[item.spaceKey]!.id, scheduledDate: item.dayOffset === null ? null : formatLocalIsoDate(shiftLocalCalendarDate(now, item.dayOffset)),
      priority: item.priority, durationMin: item.durationMin, parseQuickSyntax: true, referenceDate: todayIso,
    });
  }
  return { baseUrl: options.baseUrl, heroDocId: heroDoc.id, dailyDocId, spaces: allSpaces.length, documents: existingDocs.length, sampleTokenPrefix: sampleToken.tokenPrefix };
}

if (import.meta.main) {
  const { values } = parseArgs({ args: Bun.argv.slice(2), options: { url: { type: "string" }, token: { type: "string" }, workspace: { type: "string" } }, strict: false });
  const baseUrl = ((typeof values.url === "string" ? values.url : undefined) ?? process.env.INKADE_SHOWCASE_URL ?? "http://localhost:3498").replace(/\/+$/, "");
  const token = (typeof values.token === "string" ? values.token : undefined) ?? process.env.INKADE_TOKEN;
  const workspacePath = (typeof values.workspace === "string" ? values.workspace : undefined) ?? process.cwd();
  console.log(JSON.stringify(await seedShowcase({ baseUrl, token, workspacePath }), null, 2));
}
