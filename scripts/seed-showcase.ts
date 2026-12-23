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
import { z } from "zod";
import {
  documentKindSchema,
  formatLocalIsoDate,
  projectKeyPrefixSchema,
  projectStatusSchema,
  shiftLocalCalendarDate,
  type CreateApiTokenInput,
  type CreateDocumentInput,
  type DocumentSummary,
  type ProjectMilestoneId,
  type ProjectWithTaskStats,
  type Space,
  type SpaceId,
} from "../packages/core/src/index.ts";
import { createInkadeClient, type InkadeClient } from "../packages/sdk/src/index.ts";

const ADE_KIND_SCHEMA = z.enum(["claude-code", "codex"]);
const PRIORITY_SCHEMA = z.enum(["p1", "p2", "p3"]);
const BINDING_STATUS_SCHEMA = z.enum(["completed", "running"]);
const SHOWCASE_MANIFEST_SCHEMA = z.object({
  heroTitle: z.string().optional(),
  heroArtifactTitle: z.string().optional(),
  roadmapTitle: z.string().optional(),
  tokenNames: z.tuple([z.string(), z.string()]).optional(),
  rootSpaceNames: z.record(z.string(), z.string()).optional(),
  subSpaces: z.array(z.object({ key: z.string(), parentKey: z.enum(["research", "projects"]), slug: z.string(), name: z.string(), icon: z.string(), color: z.string(), defaultKind: documentKindSchema })),
  projects: z.array(z.object({
    key: z.string(),
    spaceKey: z.string(),
    keyPrefix: projectKeyPrefixSchema,
    name: z.string(),
    summary: z.string(),
    color: z.string(),
    status: projectStatusSchema,
    targetDateOffset: z.number().nullable().optional(),
    milestones: z.array(z.object({
      name: z.string(),
      description: z.string(),
      targetDateOffset: z.number().nullable().optional(),
      completed: z.boolean().optional(),
    })).default([]),
  })).optional(),
  bridgeSessions: z.array(z.object({ harnessName: ADE_KIND_SCHEMA, adeKind: ADE_KIND_SCHEMA, externalThreadId: z.string(), capabilities: z.object({ wake: z.boolean(), nudge: z.boolean(), monitor: z.boolean() }) })),
  documents: z.array(z.object({ key: z.string(), spaceKey: z.string(), kind: documentKindSchema, title: z.string(), tags: z.array(z.string()), pinned: z.boolean().optional(), sourceUrl: z.string().optional(), contentLines: z.array(z.string()) })),
  heroHighlights: z.array(z.object({ quote: z.string(), color: z.enum(["amber", "emerald"]), noteMarkdown: z.string(), commentMarkdown: z.string().optional() })),
  heroBindings: z.array(z.object({ adeKind: ADE_KIND_SCHEMA, externalThreadId: z.string(), title: z.string(), status: BINDING_STATUS_SCHEMA, selectionAnchor: z.object({ quote: z.string() }).optional(), lastSummary: z.string() })).optional(),
  dailySections: z.array(z.object({
    heading: z.string(),
    items: z.array(z.object({
      contentMarkdown: z.string(),
      checked: z.boolean().optional(),
      priority: PRIORITY_SCHEMA.optional(),
      scheduledForToday: z.boolean().optional(),
      scheduledSlot: z.enum(["morning", "afternoon", "evening"]).optional(),
      durationMin: z.number().optional(),
      mirrorToRoadmap: z.boolean().optional(),
      agentFollowUpMarkdown: z.string().optional(),
      binding: z.object({ adeKind: ADE_KIND_SCHEMA, externalThreadId: z.string(), title: z.string(), status: BINDING_STATUS_SCHEMA, lastSummary: z.string() }).optional(),
    })),
  })),
  kanbanTasks: z.array(z.object({
    title: z.string(),
    spaceKey: z.string(),
    projectKey: z.string().optional(),
    milestoneIndex: z.number().int().nonnegative().optional(),
    dayOffset: z.number().nullable(),
    priority: PRIORITY_SCHEMA,
    durationMin: z.number(),
    completed: z.boolean().optional(),
    delegate: z.object({ adeKind: ADE_KIND_SCHEMA, externalThreadId: z.string(), title: z.string() }).optional(),
  })),
});

type ShowcaseManifest = z.infer<typeof SHOWCASE_MANIFEST_SCHEMA>;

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
  const titleLower = typeof input.title === "string" ? input.title.toLowerCase() : "";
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
  const existing = await client.threadBindings.list({
    targetType: "document",
    targetId: documentId,
  });
  const existingExternalIds = new Set(existing.map((b) => b.externalThreadId));
  for (const spec of bindings) {
    if (existingExternalIds.has(spec.externalThreadId)) continue;
    await client.threadBindings.upsert({
      target: { entityType: "document", entityId: documentId },
      adeKind: spec.adeKind,
      externalThreadId: spec.externalThreadId,
      title: spec.title,
      // Seed historical records only; never fabricate live `running` sessions without a real process.
      status: "completed",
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
  fixturesDir: string,
): Promise<DocumentSummary> {
  const title = manifest.heroTitle ?? "Dual-Origin Agent Workspace Architecture";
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
  const artifactHtml = readFileSync(join(fixturesDir, "sandbox-simulator.html"), "utf8");
  const heroTemplate = readFileSync(join(fixturesDir, "hero-architecture.md"), "utf8");
  const artRes = await client.artifacts.create(fullDoc.id, {
    title: manifest.heroArtifactTitle ?? "Scope & Latency Sandbox Simulator",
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
    const comment = await client.comments.create({
      targetType: "document",
      targetId: updated.id,
      anchorKind: "text_quote",
      anchor: { quote: hlSpec.quote },
      color: hlSpec.color,
      bodyMarkdown: hlSpec.noteMarkdown || hlSpec.quote,
    });
    if (hlSpec.commentMarkdown) {
      await client.comments.reply(comment.id, { bodyMarkdown: hlSpec.commentMarkdown });
    }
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
  manifest: ShowcaseManifest,
): Promise<DocumentSummary["id"]> {
  const releaseTitle = manifest.documents.find((d) => d.key === "releaseDoc")?.title ?? "Release v1.0 Readiness";
  const roadmapDoc = await ensureDocument(client, existingDocs, { spaceId: projectsSpaceId, kind: "outline", title: manifest.roadmapTitle ?? "Engineering Roadmap & Triage", tags: ["roadmap", "infra"], contentMarkdown: "" });
  if ((await client.outlineNodes.list(roadmapDoc.id)).length === 0) {
    await client.outlineNodes.create({ documentId: roadmapDoc.id, contentMarkdown: `Milestone checklist synced from [[${releaseTitle}]] & Daily Focus` });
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
      });
      if (item.binding) {
        const binding = await client.threadBindings.upsert({
          target: { entityType: "outline_node", entityId: node.id },
          ...item.binding,
          status: "completed",
          unreadResult: false,
        });
        if (item.agentFollowUpMarkdown) {
          await client.outlineNodes.create({ documentId: dailyDocId, parentNodeId: node.id, contentMarkdown: item.agentFollowUpMarkdown, authorType: "agent", authorId: item.binding.adeKind, sourceBindingId: binding.id });
        }
      }
      if (item.mirrorToRoadmap) await client.outlineNodes.mirror(node.id, { targetDocumentId: roadmapDoc.id, parentNodeId: null });
    }
  }
  return dailyDocId;
}

async function seedShowcaseProjectsAndMilestones(
  client: InkadeClient,
  projects: ShowcaseManifest["projects"],
  docsByKey: Readonly<Record<string, DocumentSummary>>,
  requireSpace: (key: string) => Space,
  now: Date,
): Promise<{
  readonly projectByKey: Readonly<Record<string, ProjectWithTaskStats>>;
  readonly milestonesByProjectKey: Readonly<Record<string, readonly ProjectMilestoneId[]>>;
}> {
  const existingProjects = [...(await client.projects.list({ includeArchived: true }))];
  const projectByKey: Record<string, ProjectWithTaskStats> = {};
  const milestonesByProjectKey: Record<string, ProjectMilestoneId[]> = {};
  if (!projects) {
    return { projectByKey, milestonesByProjectKey };
  }
  for (const projSpec of projects) {
    let proj = existingProjects.find((p) => p.keyPrefix === projSpec.keyPrefix || p.name === projSpec.name);
    if (!proj) {
      const created = await client.projects.create({
        spaceId: requireSpace(projSpec.spaceKey).id,
        keyPrefix: projSpec.keyPrefix,
        name: projSpec.name,
        summary: projSpec.summary,
        color: projSpec.color,
        status: projSpec.status,
        descriptionDocId: projSpec.key === "kernelGa" ? docsByKey.releaseDoc?.id : docsByKey.mcpModel?.id,
        targetDate: typeof projSpec.targetDateOffset === "number" ? formatLocalIsoDate(shiftLocalCalendarDate(now, projSpec.targetDateOffset)) : null,
      });
      proj = await client.projects.get(created.id);
      existingProjects.push(proj);
    }
    projectByKey[projSpec.key] = proj;
    const existingMilestones = [...(await client.projects.listMilestones(proj.id))];
    const milestoneIds: ProjectMilestoneId[] = [];
    for (const [idx, mSpec] of projSpec.milestones.entries()) {
      let milestone = existingMilestones.find((m) => m.name === mSpec.name);
      if (!milestone) {
        milestone = await client.projects.createMilestone(proj.id, {
          name: mSpec.name,
          description: mSpec.description,
          targetDate: typeof mSpec.targetDateOffset === "number" ? formatLocalIsoDate(shiftLocalCalendarDate(now, mSpec.targetDateOffset)) : null,
          sortOrder: idx,
        });
        if (mSpec.completed) {
          milestone = await client.projects.updateMilestone(milestone.id, { completed: true });
        }
        existingMilestones.push(milestone);
      }
      milestoneIds.push(milestone.id);
    }
    milestonesByProjectKey[projSpec.key] = milestoneIds;
  }
  return { projectByKey, milestonesByProjectKey };
}

async function seedShowcaseTasks(
  client: InkadeClient,
  kanbanTasks: ShowcaseManifest["kanbanTasks"],
  projectByKey: Readonly<Record<string, ProjectWithTaskStats>>,
  milestonesByProjectKey: Readonly<Record<string, readonly ProjectMilestoneId[]>>,
  requireSpace: (key: string) => Space,
  now: Date,
  todayIso: string,
): Promise<void> {
  const existingTasks = await client.tasks.list();
  const existingTaskTitles = new Set(existingTasks.map((t) => t.title));
  for (const item of kanbanTasks) {
    const cleanTitle = item.title.replace(/\s+#\S+/g, "").trim();
    if (existingTaskTitles.has(cleanTitle) || existingTaskTitles.has(item.title)) continue;
    const project = item.projectKey ? projectByKey[item.projectKey] : undefined;
    const milestoneId =
      item.projectKey && item.milestoneIndex !== undefined
        ? milestonesByProjectKey[item.projectKey]?.[item.milestoneIndex]
        : undefined;
    const createdTask = await client.tasks.create({
      title: item.title,
      spaceId: requireSpace(item.spaceKey).id,
      ...(project ? { projectId: project.id } : {}),
      ...(milestoneId ? { milestoneId } : {}),
      scheduledDate: item.dayOffset === null ? null : formatLocalIsoDate(shiftLocalCalendarDate(now, item.dayOffset)),
      priority: item.priority,
      durationMin: item.durationMin,
      parseQuickSyntax: true,
      referenceDate: todayIso,
    });
    if (item.delegate) {
      await client.tasks.delegate(createdTask.id, {
        adeKind: item.delegate.adeKind,
        externalThreadId: item.delegate.externalThreadId,
        title: item.delegate.title,
      });
    }
    if (item.completed) {
      await client.tasks.complete(createdTask.id, true);
    }
  }
}

export async function seedShowcase(options: { readonly baseUrl: string; readonly token?: string | undefined; readonly workspacePath: string; readonly locale?: "en-US" | "zh-CN" | undefined }): Promise<Record<string, unknown>> {
  const fixturesDir = options.locale === "zh-CN" ? join(FIXTURES_DIR, "zh-CN") : FIXTURES_DIR;
  const manifest = SHOWCASE_MANIFEST_SCHEMA.parse(JSON.parse(readFileSync(join(fixturesDir, "showcase-manifest.json"), "utf8")));
  const client = createInkadeClient({ baseUrl: options.baseUrl, token: options.token });
  if (!(await client.bootstrap.health()).ok) throw new Error(`Inkade health check failed on ${options.baseUrl}`);

  const allSpaces = [...(await client.spaces.list())];
  const findSpace = (slug: string, fallbackId: string): Space => {
    const found = allSpaces.find((s) => s.slug === slug) ?? allSpaces.find((s) => s.id === fallbackId);
    if (!found) throw new Error(`Missing required root space "${slug}"`);
    return found;
  };
  if (manifest.rootSpaceNames) {
    for (const [slug, name] of Object.entries(manifest.rootSpaceNames)) {
      const space = allSpaces.find((s) => s.slug === slug);
      if (space && space.name !== name) {
        const updated = await client.spaces.update(space.id, { name });
        const index = allSpaces.findIndex((s) => s.id === updated.id);
        if (index >= 0) allSpaces[index] = updated;
      }
    }
  }
  const researchSpace = findSpace("research", "spc_research");
  const projectsSpace = findSpace("projects", "spc_projects");
  const inboxSpace = findSpace("inbox", "spc_inbox");
  const spaces: Record<string, Space> = {
    research: researchSpace,
    projects: projectsSpace,
    inbox: inboxSpace,
  };
  const requireSpace = (key: string): Space => {
    const space = spaces[key];
    if (!space) throw new Error(`Missing showcase space "${key}"`);
    return space;
  };
  for (const sub of manifest.subSpaces) {
    const parentId = (sub.parentKey === "research" ? researchSpace : projectsSpace).id;
    const match = allSpaces.find((s) => s.slug === sub.slug || (s.parentId === parentId && s.name.trim().toLowerCase() === sub.name.toLowerCase()));
    if (match) { spaces[sub.key] = match; continue; }
    const created = await client.spaces.create({ parentId, name: sub.name, icon: sub.icon, color: sub.color, defaultKind: sub.defaultKind });
    allSpaces.push(created);
    spaces[sub.key] = created;
  }

  const firstTokenName = manifest.tokenNames?.[0] ?? "Claude Code · Research Agent";
  const secondTokenName = manifest.tokenNames?.[1] ?? "Codex · Nightly Digest Reader";
  const sampleToken = await ensureTokenByName(client, {
    name: firstTokenName,
    scope: {
      permission: "write",
      spaceIds: [researchSpace.id, requireSpace("rfcs").id, projectsSpace.id, requireSpace("release").id],
      includeDescendants: true,
      allowedEntityTypes: ["document", "outline_node", "task", "project", "project_milestone", "entity_comment", "entity_link", "custom:*"],
      allowedTrustTiers: ["owner_authored", "agent_authored"],
      denyHardDelete: true,
    },
  });
  await ensureTokenByName(client, {
    name: secondTokenName,
    scope: {
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      allowedTrustTiers: ["owner_authored", "agent_authored"],
      denyHardDelete: true,
    },
  });
  // Showcase seeding never heartbeats fake online BridgeSession rows; live presence requires a real process.
  void options.workspacePath;

  const existingDocs = [...(await client.documents.list({ limit: 100 }))];
  const docsByKey: Record<string, DocumentSummary> = {};
  for (const docSpec of manifest.documents) {
    docsByKey[docSpec.key] = await ensureDocument(client, existingDocs, {
      spaceId: requireSpace(docSpec.spaceKey).id, kind: docSpec.kind, title: docSpec.title, tags: [...docSpec.tags], contentMarkdown: docSpec.contentLines.join("\n"),
      ...(docSpec.pinned !== undefined ? { pinned: docSpec.pinned } : {}), ...(docSpec.sourceUrl !== undefined ? { sourceUrl: docSpec.sourceUrl } : {}),
    });
  }

  const heroDoc = await seedHeroDoc(client, existingDocs, researchSpace.id, docsByKey, manifest, fixturesDir);
  const now = new Date();
  const todayIso = formatLocalIsoDate(now);
  const dailyDocId = await seedDailyAndRoadmap(client, existingDocs, projectsSpace.id, todayIso, manifest.dailySections, manifest);

  const { projectByKey, milestonesByProjectKey } = await seedShowcaseProjectsAndMilestones(
    client,
    manifest.projects,
    docsByKey,
    requireSpace,
    now,
  );
  await seedShowcaseTasks(
    client,
    manifest.kanbanTasks,
    projectByKey,
    milestonesByProjectKey,
    requireSpace,
    now,
    todayIso,
  );
  const docIds: Record<string, string> = { hero: heroDoc.id };
  for (const [key, doc] of Object.entries(docsByKey)) docIds[key] = doc.id;
  const projectIds: Record<string, string> = {};
  for (const [key, proj] of Object.entries(projectByKey)) projectIds[key] = proj.id;
  return { baseUrl: options.baseUrl, locale: options.locale ?? "en-US", heroDocId: heroDoc.id, dailyDocId, docIds, projectIds, spaces: allSpaces.length, documents: existingDocs.length, sampleTokenPrefix: sampleToken.tokenPrefix };
}

if (import.meta.main) {
  const { values } = parseArgs({ args: Bun.argv.slice(2), options: { url: { type: "string" }, token: { type: "string" }, workspace: { type: "string" }, locale: { type: "string" } }, strict: false });
  const baseUrl = ((typeof values.url === "string" ? values.url : undefined) ?? process.env.INKADE_SHOWCASE_URL ?? "http://localhost:3498").replace(/\/+$/, "");
  const token = (typeof values.token === "string" ? values.token : undefined) ?? process.env.INKADE_TOKEN;
  const workspacePath = (typeof values.workspace === "string" ? values.workspace : undefined) ?? process.cwd();
  const locale = values.locale === "zh-CN" ? "zh-CN" : "en-US";
  console.log(JSON.stringify(await seedShowcase({ baseUrl, token, workspacePath, locale }), null, 2));
}
