import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { zipSync } from "fflate";
import type { ApiTokenId, AttachmentId, ContextPackId, CreateSpaceInput, DocumentId, IngestWebhookId, ObjectId, OpenEntityType, OutlineNodeId, ProjectId, ProjectMilestoneId, PublicSiteId, SavedViewId, SpaceId, TaskId, TemplateId, ThreadBindingId, WorkflowStateId } from "../../../../packages/core/src/index.ts";
import { asUserId, formatLocalIsoDate, shiftLocalCalendarDate } from "../../../../packages/core/src/index.ts";
import { createInkadeClient, type InkadeClient } from "../../../../packages/sdk/src/index.ts";
import type { DatasetLocale, DatasetRef, DatasetSeedManifest, RichDatasetSpec } from "../types.ts";
import { buildRichDatasetSpec } from "./spec.ts";

export interface SeedRichDatasetOptions {
  readonly baseUrl: string;
  readonly locale?: DatasetLocale;
  readonly referenceDate?: Date;
  readonly repoRoot?: string;
}

export interface SeedRichDatasetResult {
  readonly spec: RichDatasetSpec;
  readonly manifest: DatasetSeedManifest;
  readonly warnings: readonly string[];
}

const REPO_ROOT_DEFAULT = resolve(import.meta.dir, "../../../..");
const ICON_PNG_PATH = "apps/mobile/assets/icon.png";

interface IdMaps {
  spaces: Record<string, SpaceId>;
  docs: Record<string, DocumentId>;
  projects: Record<string, ProjectId>;
  milestones: Record<string, ProjectMilestoneId>;
  tasks: Record<string, TaskId>;
  objects: Record<string, ObjectId>;
  threads: Record<string, ThreadBindingId>;
  templates: Record<string, TemplateId>;
  savedViews: Record<string, SavedViewId>;
  contextPacks: Record<string, ContextPackId>;
  publicSites: Record<string, PublicSiteId>;
  tokens: Record<string, ApiTokenId>;
  webhooks: Record<string, IngestWebhookId>;
  attachments: Record<string, AttachmentId>;
}

function createMaps(): IdMaps {
  return {
    spaces: {}, docs: {}, projects: {}, milestones: {}, tasks: {}, objects: {}, threads: {},
    templates: {}, savedViews: {}, contextPacks: {}, publicSites: {}, tokens: {}, webhooks: {}, attachments: {},
  };
}

function hydrateProperties(value: Record<string, unknown>, day: (offset: number) => string, docIds: Readonly<Record<string, DocumentId>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const dateTargets: Record<string, string> = {
    reviewDayOffset: "reviewDate",
    launchedDayOffset: "launchedAt",
    finishedDayOffset: "finishedAt",
  };
  for (const [key, raw] of Object.entries(value)) {
    if (key.endsWith("DayOffset") && typeof raw === "number") {
      const mapped = dateTargets[key];
      if (mapped) out[mapped] = day(raw);
      continue;
    }
    if (key === "relatedDocKey") {
      if (typeof raw === "string" && docIds[raw]) out.relatedDoc = docIds[raw];
      continue;
    }
    out[key] = raw;
  }
  return out;
}

function mapSpaceScope(scope: Record<string, unknown>, spaceIds: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...scope };
  if (Array.isArray(scope.spaceKeys)) {
    out.spaceIds = scope.spaceKeys
      .filter((k): k is string => typeof k === "string")
      .map((k) => spaceIds[k])
      .filter((id): id is string => Boolean(id));
    delete out.spaceKeys;
  }
  return out;
}

function resolveFilterMarkers(value: unknown, maps: { spaceIds: Record<string, string>; projectIds: Record<string, string> }): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveFilterMarkers(item, maps));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (key === "spaceKey" && typeof raw === "string") {
      out.spaceId = maps.spaceIds[raw] ?? "";
      continue;
    }
    if (key === "projectKey" && typeof raw === "string") {
      out.projectId = maps.projectIds[raw] ?? "";
      continue;
    }
    out[key] = resolveFilterMarkers(raw, maps);
  }
  return out;
}

function buildPdf(lines: readonly string[]): Uint8Array {
  const esc = (s: string): string => s.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
  const stream = `${lines.map((line, idx) => `BT /F1 16 Tf 72 ${720 - idx * 28} Td (${esc(line)}) Tj ET`).join("\n")}\n`;
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

interface SeedCtx {
  readonly client: InkadeClient;
  readonly spec: RichDatasetSpec;
  readonly maps: IdMaps;
  readonly warnings: string[];
  readonly baseUrl: string;
  readonly repoRoot: string;
  readonly now: Date;
  readonly today: string;
  readonly day: (offset: number) => string;
  readonly isoIn: (minutes: number) => string;
  readonly isoAgo: (minutes: number) => string;
  readonly spaceId: (key: string) => SpaceId;
  readonly docId: (key: string) => DocumentId;
  readonly projectId: (key: string) => ProjectId;
  readonly taskId: (key: string) => TaskId;
  readonly objectTypeOf: (key: string) => OpenEntityType;
  readonly resolveTarget: (ref: DatasetRef) => { readonly targetType: OpenEntityType; readonly targetId: string } | null;
}

function createSeedCtx(client: InkadeClient, spec: RichDatasetSpec, options: SeedRichDatasetOptions): SeedCtx {
  const now = options.referenceDate ?? new Date();
  const today = formatLocalIsoDate(now);
  const maps = createMaps();
  const warnings: string[] = [];
  const spaceId = (key: string): SpaceId => { const id = maps.spaces[key]; if (!id) throw new Error(`Missing space id for ${key}`); return id; };
  const docId = (key: string): DocumentId => { const id = maps.docs[key]; if (!id) throw new Error(`Missing doc id for ${key}`); return id; };
  const projectId = (key: string): ProjectId => { const id = maps.projects[key]; if (!id) throw new Error(`Missing project id for ${key}`); return id; };
  const taskId = (key: string): TaskId => { const id = maps.tasks[key]; if (!id) throw new Error(`Missing task id for ${key}`); return id; };
  const objectTypeOf = (key: string): OpenEntityType => spec.objects.find((o) => o.key === key)?.typeId ?? "custom:experiment";
  const resolveTarget = (ref: DatasetRef): { readonly targetType: OpenEntityType; readonly targetId: string } | null => {
    if (ref.kind === "doc") { const id = maps.docs[ref.key]; return id ? { targetType: "document", targetId: id } : null; }
    if (ref.kind === "task") { const id = maps.tasks[ref.key]; return id ? { targetType: "task", targetId: id } : null; }
    if (ref.kind === "project") { const id = maps.projects[ref.key]; return id ? { targetType: "project", targetId: id } : null; }
    if (ref.kind === "object") { const id = maps.objects[ref.key]; return id ? { targetType: objectTypeOf(ref.key), targetId: id } : null; }
    return null;
  };
  return {
    client, spec, maps, warnings,
    baseUrl: options.baseUrl,
    repoRoot: options.repoRoot ?? REPO_ROOT_DEFAULT,
    now, today,
    day: (offset) => formatLocalIsoDate(shiftLocalCalendarDate(now, offset)),
    isoIn: (minutes) => new Date(now.getTime() + minutes * 60_000).toISOString(),
    isoAgo: (minutes) => new Date(now.getTime() - minutes * 60_000).toISOString(),
    spaceId, docId, projectId, taskId, objectTypeOf, resolveTarget,
  };
}

function buildManifest(ctx: SeedCtx): DatasetSeedManifest {
  const { spec, maps } = ctx;
  return {
    locale: spec.locale,
    profile: "rich",
    spaces: maps.spaces,
    docs: maps.docs,
    projects: maps.projects,
    tasks: maps.tasks,
    objects: maps.objects,
    threads: maps.threads,
    templates: maps.templates,
    savedViews: maps.savedViews,
    contextPacks: maps.contextPacks,
    publicSites: maps.publicSites,
    tokens: maps.tokens,
    webhooks: maps.webhooks,
    attachments: maps.attachments,
    counts: {
      spaces: spec.spaces.length,
      docs: spec.docs.length,
      projects: spec.projects.length,
      tasks: spec.tasks.length,
      objects: spec.objects.length,
      links: spec.links.length,
      comments: spec.comments.length,
      threads: spec.threads.length,
      templates: spec.templates.length,
      views: spec.savedViews.length,
      contextPacks: spec.contextPacks.length,
      publicSites: spec.publicSites.length,
      tokens: spec.tokens.length,
      scopeRules: spec.scopeRules.length,
      webhooks: spec.webhooks.length,
      attachments: spec.attachments.length,
    },
  };
}

export async function seedRichDataset(options: SeedRichDatasetOptions): Promise<SeedRichDatasetResult> {
  const locale = options.locale ?? "en-US";
  const client = createInkadeClient({ baseUrl: options.baseUrl });
  return seedWithSpec(client, buildRichDatasetSpec(locale), options);
}

async function seedWithSpec(client: InkadeClient, spec: RichDatasetSpec, options: SeedRichDatasetOptions): Promise<SeedRichDatasetResult> {
  const ctx = createSeedCtx(client, spec, options);
  await seedSpacesAndSchemas(ctx);
  await seedDocsAndGuidance(ctx);
  await seedProjects(ctx);
  await seedTasks(ctx);
  await seedOutlines(ctx);
  await seedDaily(ctx);
  await seedArtifacts(ctx);
  await seedAttachments(ctx);
  await seedObjectsAndTags(ctx);
  await seedLinks(ctx);
  await seedComments(ctx);
  await seedThreads(ctx);
  await seedTemplates(ctx);
  await seedViews(ctx);
  await seedContextPacks(ctx);
  await seedSharesSitesTokensRules(ctx);
  await seedWebhooksImportPdf(ctx);
  await seedReindex(ctx);
  return { spec, manifest: buildManifest(ctx), warnings: ctx.warnings };
}

async function seedSpacesAndSchemas(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps } = ctx;
  const objectTypes = await client.objectTypes.list();
  for (const typeSpec of spec.objectTypes) {
    if (objectTypes.some((t) => t.typeId === typeSpec.typeId)) continue;
    await client.objectTypes.create({
      typeId: typeSpec.typeId,
      name: typeSpec.name,
      pluralName: typeSpec.pluralName,
      icon: typeSpec.icon as unknown as Parameters<InkadeClient["objectTypes"]["create"]>[0]["icon"],
      description: typeSpec.description,
      capabilities: ["spaceScoped", "scope", "tags", "tagScope", "links", "attachments", "comments", "customProperties", "threads", "search", "trustTier", "reversibleUndo"],
      defaultLayout: typeSpec.defaultLayout,
      allowAgentWrite: typeSpec.allowAgentWrite,
    });
  }

  const existingSpaces = await client.spaces.list({ includeArchived: true });
  const spaceBySlug = new Map(existingSpaces.map((s) => [s.slug, s]));
  for (const spaceSpec of spec.spaces) {
    let space = spaceBySlug.get(spaceSpec.slug);
    if (!space) {
      const parentId = spaceSpec.parentKey ? maps.spaces[spaceSpec.parentKey] ?? null : null;
      const input: CreateSpaceInput = {
        parentId, name: spaceSpec.name, slug: spaceSpec.slug, icon: spaceSpec.icon,
        color: spaceSpec.color, defaultKind: spaceSpec.defaultKind,
        ...(spaceSpec.sortOrder !== undefined ? { sortOrder: spaceSpec.sortOrder } : {}),
      };
      space = await client.spaces.create(input);
      spaceBySlug.set(space.slug, space);
    }
    maps.spaces[spaceSpec.key] = space.id;
  }

  for (const schema of spec.propertySchemas) {
    await client.propertySchemas.upsert({ entityType: schema.entityType, scopeType: "workspace", fields: [...schema.fields] });
  }
}

async function seedDocsAndGuidance(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps, day, warnings, spaceId } = ctx;
  const guidanceSpaces = await client.spaces.list({ includeArchived: true });
  const guidanceUpdates: Array<{ readonly slug: string; readonly docId: DocumentId }> = [];
  for (const docSpec of spec.docs) {
    let doc = await client.documents.create({
      spaceId: spaceId(docSpec.spaceKey),
      kind: docSpec.kind,
      title: docSpec.title,
      contentMarkdown: docSpec.contentMarkdown,
      tags: [...docSpec.tags],
      ...(docSpec.icon ? { icon: docSpec.icon } : {}),
      ...(docSpec.docStatus ? { docStatus: docSpec.docStatus } : {}),
      ...(docSpec.pinned !== undefined ? { pinned: docSpec.pinned } : {}),
      ...(docSpec.sourceUrl ? { sourceUrl: docSpec.sourceUrl } : {}),
      ...(docSpec.sourceMeta ? { sourceMeta: docSpec.sourceMeta } : {}),
      ...(docSpec.properties ? { properties: hydrateProperties(docSpec.properties, day, maps.docs) } : {}),
    });
    maps.docs[docSpec.key] = doc.id;
    for (const revision of docSpec.revisionAppends ?? []) {
      const current = await client.documents.get(doc.id);
      doc = await client.documents.update(doc.id, {
        contentMarkdown: current.contentMarkdown + revision.appendMarkdown,
        changeSummary: revision.changeSummary,
        expectedVersion: current.version,
        syncBacklinks: true,
      });
    }
    if (docSpec.trashed) await client.documents.trash(doc.id);
    for (const slug of docSpec.guidanceForSpaceSlugs ?? []) guidanceUpdates.push({ slug, docId: doc.id });
  }

  for (const update of guidanceUpdates) {
    try {
      await client.documents.attestOwner(update.docId);
      const guidanceSpace = guidanceSpaces.find((space) => space.slug === update.slug);
      if (!guidanceSpace) throw new Error(`Missing space slug "${update.slug}"`);
      await client.spaces.update(guidanceSpace.id, { guidanceDocId: update.docId });
    } catch (error) {
      warnings.push(`guidance ${update.slug}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function seedProjects(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps, day, spaceId, docId } = ctx;
  for (const projectSpec of spec.projects) {
    const project = await client.projects.create({
      spaceId: spaceId(projectSpec.spaceKey),
      slug: projectSpec.slug,
      keyPrefix: projectSpec.keyPrefix,
      name: projectSpec.name,
      summary: projectSpec.summary,
      icon: projectSpec.icon,
      color: projectSpec.color,
      status: projectSpec.status,
      startDate: day(projectSpec.startDayOffset),
      targetDate: day(projectSpec.targetDayOffset),
      ...(projectSpec.descriptionDocKey ? { descriptionDocId: docId(projectSpec.descriptionDocKey) } : {}),
      properties: projectSpec.properties,
      sortOrder: projectSpec.sortOrder,
    });
    maps.projects[projectSpec.key] = project.id;
    for (const milestone of projectSpec.milestones) {
      const created = await client.projects.createMilestone(project.id, {
        name: milestone.name, description: milestone.description,
        targetDate: day(milestone.targetDayOffset), sortOrder: milestone.sortOrder,
      });
      maps.milestones[milestone.key] = created.id;
      if (milestone.completed) await client.projects.updateMilestone(created.id, { completed: true });
    }
    if (projectSpec.archived) await client.projects.archive(project.id);
  }
}

async function seedTasks(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps, warnings, day, isoIn, isoAgo, today, spaceId, projectId } = ctx;
  const states = await client.workflows.listStates();
  const stateByCategory: Record<string, WorkflowStateId> = {};
  for (const category of ["triage", "backlog", "unstarted", "started", "completed", "canceled"]) {
    const state = states.find((s) => s.scopeType === "workspace" && s.category === category);
    if (state) stateByCategory[category] = state.id;
  }
  const defaultState = states.find((s) => s.isDefault) ?? states.find((s) => s.scopeType === "workspace" && s.category === "unstarted");
  if (!defaultState) throw new Error("No default workflow state available");
  const todoStateId = defaultState.id;
  const stateId = (category: string): WorkflowStateId => stateByCategory[category] ?? todoStateId;
  const inReviewStates = new Map<string, WorkflowStateId>();
  for (const projectSpec of spec.projects) {
    if (projectSpec.archived) continue;
    const currentProjectId = projectId(projectSpec.key);
    const existing = states.find((s) => s.scopeType === "project" && s.scopeId === currentProjectId && s.name === "In Review");
    const created = existing ?? await client.workflows.createState({
      scopeType: "project",
      scopeId: currentProjectId,
      name: "In Review", category: "started", color: "amber", position: 30,
    });
    inReviewStates.set(projectSpec.key, created.id);
  }

  const resolvingTasks = new Set<string>();
  const ensureTask = async (taskKey: string): Promise<TaskId> => {
    if (maps.tasks[taskKey]) return maps.tasks[taskKey];
    const taskSpec = spec.tasks.find((t) => t.key === taskKey);
    if (!taskSpec) throw new Error(`Missing task spec "${taskKey}"`);
    if (resolvingTasks.has(taskKey)) throw new Error(`Task parent cycle at "${taskKey}"`);
    resolvingTasks.add(taskKey);
    const parentTaskId = taskSpec.parentKey ? await ensureTask(taskSpec.parentKey) : undefined;
    const statusToCategory: Partial<Record<typeof taskSpec.status, string>> = {
      in_progress: "started", done: "completed", canceled: "canceled", backlog: "backlog", triage: "triage",
    };
    let statusId: WorkflowStateId;
    if (taskSpec.status === "todo") statusId = todoStateId;
    else if (taskSpec.status === "in_review") statusId = (taskSpec.projectKey ? inReviewStates.get(taskSpec.projectKey) : undefined) ?? stateId("started");
    else statusId = stateId(statusToCategory[taskSpec.status] ?? "started");
    const created = await client.tasks.create({
      spaceId: spaceId(taskSpec.spaceKey),
      title: taskSpec.title,
      ...(taskSpec.projectKey ? { projectId: projectId(taskSpec.projectKey) } : {}),
      ...(taskSpec.milestoneKey && maps.milestones[taskSpec.milestoneKey] ? { milestoneId: maps.milestones[taskSpec.milestoneKey] } : {}),
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(taskSpec.descriptionMarkdown ? { descriptionMarkdown: taskSpec.descriptionMarkdown } : {}),
      statusId,
      priority: taskSpec.priority,
      ...(taskSpec.scheduledDayOffset !== undefined ? { scheduledDate: day(taskSpec.scheduledDayOffset) } : {}),
      ...(taskSpec.scheduledEndDayOffset !== undefined ? { scheduledEndDate: day(taskSpec.scheduledEndDayOffset) } : {}),
      ...(taskSpec.scheduledSlot ? { scheduledSlot: taskSpec.scheduledSlot } : {}),
      ...(taskSpec.scheduledStartMin !== undefined ? { scheduledStartMin: taskSpec.scheduledStartMin } : {}),
      ...(taskSpec.durationMin !== undefined ? { durationMin: taskSpec.durationMin } : {}),
      ...(taskSpec.dueDayOffset !== undefined ? { dueDate: day(taskSpec.dueDayOffset) } : {}),
      ...(taskSpec.recurrenceRule ? { recurrenceRule: taskSpec.recurrenceRule } : {}),
      ...(taskSpec.recurrenceMode ? { recurrenceMode: taskSpec.recurrenceMode } : {}),
      ...(taskSpec.estimate !== undefined ? { estimate: taskSpec.estimate } : {}),
      ...(taskSpec.properties ? { properties: taskSpec.properties } : {}),
      tags: [...taskSpec.tags],
      parseQuickSyntax: false,
      referenceDate: today,
    });
    maps.tasks[taskKey] = created.id;
    resolvingTasks.delete(taskKey);
    if (taskSpec.status === "done") await client.tasks.complete(created.id, true);
    if (taskSpec.status === "canceled") await client.tasks.update(created.id, { canceled: true });
    if (taskSpec.trashed) await client.tasks.delete(created.id);
    return created.id;
  };
  for (const taskSpec of spec.tasks) {
    const currentTaskId = await ensureTask(taskSpec.key);
    if (taskSpec.assignSelf && !taskSpec.trashed) {
      const current = await client.tasks.get(currentTaskId);
      if (!current.assigneeId) await client.tasks.assign(currentTaskId, { assigneeId: asUserId("usr_local_owner") });
    }
    for (const reminder of taskSpec.reminders ?? []) {
      try {
        await client.tasks.createReminder(currentTaskId, { fireAt: isoIn(reminder.minutesFromNow), channel: reminder.channel });
      } catch (error) {
        warnings.push(`reminder ${taskSpec.key}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const session of taskSpec.focusSessions ?? []) {
      try {
        const started = await client.tasks.startFocusSession({
          taskId: currentTaskId, mode: session.mode,
          ...(session.plannedMinutes !== undefined ? { plannedMinutes: session.plannedMinutes } : {}),
        });
        await client.tasks.stopFocusSession(started.id, { actualSeconds: session.actualSeconds, completed: session.completed, note: session.note });
      } catch (error) {
        warnings.push(`focus ${taskSpec.key}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  try {
    await client.tasks.claimDueReminders({ asOfIso: isoIn(1), catchupSinceIso: isoAgo(24 * 60) });
  } catch (error) {
    warnings.push(`reminders claim: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function seedOutlines(ctx: SeedCtx): Promise<void> {
  const { client, spec, docId, taskId } = ctx;
  for (const outlineSpec of spec.outlines) {
    const documentId = docId(outlineSpec.docKey);
    const existing = await client.outlineNodes.list(documentId);
    const byKey: Record<string, OutlineNodeId> = {};
    for (const nodeSpec of outlineSpec.nodes) {
      const parentNodeId = nodeSpec.parentKey ? byKey[nodeSpec.parentKey] ?? null : null;
      let embeddedEntity: { readonly entityType: "task" | "document"; readonly entityId: string } | undefined;
      if (nodeSpec.embedTaskKey) embeddedEntity = { entityType: "task", entityId: taskId(nodeSpec.embedTaskKey) };
      else if (nodeSpec.embedDocKey) embeddedEntity = { entityType: "document", entityId: docId(nodeSpec.embedDocKey) };
      const created = await client.outlineNodes.create({
        documentId,
        parentNodeId,
        contentMarkdown: nodeSpec.contentMarkdown,
        ...(nodeSpec.noteMarkdown ? { noteMarkdown: nodeSpec.noteMarkdown } : {}),
        ...(nodeSpec.checked !== undefined ? { checked: nodeSpec.checked } : {}),
        ...(nodeSpec.collapsed !== undefined ? { collapsed: nodeSpec.collapsed } : {}),
        ...(embeddedEntity ? { embeddedEntity } : {}),
      });
      byKey[nodeSpec.key] = created.id;
      void existing;
    }
  }
}

async function seedDaily(ctx: SeedCtx): Promise<void> {
  const { client, spec, day, taskId } = ctx;
  for (const dailySpec of spec.dailyEntries) {
    const date = day(dailySpec.dayOffset);
    const daily = await client.documents.getDaily(date);
    const existing = await client.outlineNodes.list(daily.document.id);
    const heading = dailySpec.heading.replaceAll("{date}", date);
    const headingNode = existing.find((n) => !n.deletedAt && n.contentMarkdown === heading)
      ?? await client.outlineNodes.create({ documentId: daily.document.id, contentMarkdown: heading });
    for (const item of dailySpec.items) {
      const content = item.contentMarkdown.replaceAll("{date}", date);
      if (existing.some((n) => n.parentNodeId === headingNode.id && n.contentMarkdown === content)) continue;
      await client.outlineNodes.create({
        documentId: daily.document.id,
        parentNodeId: headingNode.id,
        contentMarkdown: content,
        ...(item.noteMarkdown ? { noteMarkdown: item.noteMarkdown.replaceAll("{date}", date) } : {}),
        ...(item.checked !== undefined ? { checked: item.checked } : {}),
        ...(item.embedTaskKey ? { embeddedEntity: { entityType: "task" as const, entityId: taskId(item.embedTaskKey) } } : {}),
      });
    }
    for (const extra of dailySpec.extraNodes) {
      const content = extra.replaceAll("{date}", date);
      if (existing.some((n) => n.contentMarkdown === content)) continue;
      await client.outlineNodes.create({ documentId: daily.document.id, contentMarkdown: content });
    }
  }
}

async function seedArtifacts(ctx: SeedCtx): Promise<void> {
  const { client, spec, now, docId } = ctx;
  for (const artifactSpec of spec.artifacts) {
    const artifactDocId = docId(artifactSpec.docKey);
    const created = await client.artifacts.create(artifactDocId, {
      title: artifactSpec.title,
      htmlSource: artifactSpec.htmlSource,
      capabilities: artifactSpec.capabilities,
      sources: [{
        kind: "document",
        label: artifactSpec.title,
        documentId: artifactDocId,
        title: artifactSpec.title,
        refreshedAt: now.toISOString(),
      }],
      fallbackMarkdown: artifactSpec.fallbackMarkdown,
      heightPx: artifactSpec.heightPx,
      appendFenceToDocument: true,
    });
    if (artifactSpec.handoffNote) {
      await client.artifacts.submitComment(created.artifact.id, { handoffNote: artifactSpec.handoffNote });
    }
  }
}

async function seedAttachments(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps, warnings, repoRoot, objectTypeOf } = ctx;
  for (const attachment of spec.attachments) {
    const bytes = attachment.content === "__REPO_ICON_PNG__"
      ? new Uint8Array(readFileSync(resolve(repoRoot, ICON_PNG_PATH)))
      : new TextEncoder().encode(attachment.content);
    const uploaded = await client.attachments.upload({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      data: bytes,
      ...(attachment.extractedText ? { extractedText: attachment.extractedText } : {}),
    });
    maps.attachments[attachment.key] = uploaded.attachment.id;
    if (!attachment.bind) continue;
    let targetId: string | undefined;
    let entityType: OpenEntityType = "document";
    if (attachment.bind.targetKind === "doc") { targetId = maps.docs[attachment.bind.targetKey]; entityType = "document"; }
    else if (attachment.bind.targetKind === "project") { targetId = maps.projects[attachment.bind.targetKey]; entityType = "project"; }
    else { targetId = maps.objects[attachment.bind.targetKey]; entityType = objectTypeOf(attachment.bind.targetKey); }
    if (!targetId) continue;
    try {
      await client.attachments.bindEntity(uploaded.attachment.id, {
        entityType,
        entityId: targetId,
        role: attachment.bind.role,
      });
    } catch (error) {
      warnings.push(`bind ${attachment.key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function seedObjectsAndTags(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps, day, warnings, spaceId } = ctx;
  for (const objectSpec of spec.objects) {
    const object = await client.objects.create({
      typeId: objectSpec.typeId,
      spaceId: spaceId(objectSpec.spaceKey),
      title: objectSpec.title,
      summary: objectSpec.summary,
      icon: objectSpec.icon,
      data: hydrateProperties(objectSpec.data, day, maps.docs),
    });
    maps.objects[objectSpec.key] = object.id;
  }

  const tags = await client.tags.list();
  for (const [tagKey, meta] of Object.entries(spec.tagMeta)) {
    if (!tags.some((tag) => tag.tagKey === tagKey)) continue;
    try {
      await client.tags.update(tagKey, meta);
    } catch (error) {
      warnings.push(`tag ${tagKey}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const objectSpec of spec.objects) {
    const objectId = maps.objects[objectSpec.key];
    if (!objectId) continue;
    for (const tagKey of objectSpec.tags) {
      try {
        await client.entityTags.attach({ entityType: objectSpec.typeId, entityId: objectId, tagKey });
      } catch (error) {
        warnings.push(`object tag ${objectSpec.key}/${tagKey}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

async function seedLinks(ctx: SeedCtx): Promise<void> {
  const { client, spec, resolveTarget } = ctx;
  const resolveLinkTarget = (ref: DatasetRef | undefined): { readonly entityType: OpenEntityType; readonly entityId: string } | null => {
    if (!ref) return null;
    const target = resolveTarget(ref);
    return target ? { entityType: target.targetType, entityId: target.targetId } : null;
  };
  for (const linkSpec of spec.links) {
    const src = resolveLinkTarget(linkSpec.src);
    if (!src) continue;
    const dst = resolveLinkTarget(linkSpec.dst);
    await client.links.create({
      srcType: src.entityType,
      srcId: src.entityId,
      dstType: dst?.entityType ?? "document",
      ...(dst ? { dstId: dst.entityId } : { dstUnresolvedKey: linkSpec.unresolvedKey }),
      relationKind: linkSpec.relationKind,
    });
  }
}

async function seedComments(ctx: SeedCtx): Promise<void> {
  const { client, spec, resolveTarget } = ctx;
  for (const commentSpec of spec.comments) {
    const target = resolveTarget(commentSpec.target);
    if (!target) continue;
    const root = await client.comments.create({
      targetType: target.targetType,
      targetId: target.targetId,
      anchorKind: commentSpec.anchorKind,
      color: commentSpec.color,
      ...(commentSpec.quote ? { anchor: { quote: commentSpec.quote } } : {}),
      bodyMarkdown: commentSpec.bodyMarkdown,
    });
    for (const reply of commentSpec.replies ?? []) {
      await client.comments.reply(root.id, {
        bodyMarkdown: reply.bodyMarkdown,
        ...(reply.authorType ? { authorType: reply.authorType } : {}),
        ...(reply.authorName ? { authorName: reply.authorName } : {}),
      });
    }
    if (commentSpec.resolve) await client.comments.resolve(root.id);
    if (commentSpec.reopen) await client.comments.reopen(root.id);
  }
}

async function seedThreads(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps, warnings, isoAgo, isoIn, resolveTarget } = ctx;
  for (const threadSpec of spec.threads) {
    const target = resolveTarget(threadSpec.target);
    if (!target) continue;
    const parentBindingId = threadSpec.parentKey ? maps.threads[threadSpec.parentKey] : undefined;
    const bindingInput = {
      target: { entityType: target.targetType, entityId: target.targetId },
      ...(parentBindingId ? { parentBindingId } : {}),
      adeKind: threadSpec.adeKind,
      externalThreadId: threadSpec.externalThreadId,
      title: threadSpec.title,
      status: threadSpec.status,
      lastSummary: threadSpec.lastSummary,
      ...(threadSpec.runningMinutesAgo !== undefined ? { runningSince: isoAgo(threadSpec.runningMinutesAgo) } : {}),
      ...(threadSpec.leaseMinutesFromNow !== undefined ? { leaseExpiresAt: isoIn(threadSpec.leaseMinutesFromNow) } : {}),
      ...(threadSpec.status === "waiting_input" ? { unreadResult: true } : {}),
      ...(threadSpec.steps ? { progressSteps: threadSpec.steps.map((step) => ({ ...step })) } : {}),
      ...(threadSpec.activities
        ? {
            activities: threadSpec.activities.map((activity) => ({
              id: activity.id,
              kind: activity.kind,
              summary: activity.summary,
              ...(activity.detail ? { detail: activity.detail } : {}),
              createdAt: isoAgo(activity.minutesAgo),
            })),
          }
        : {}),
      ...(threadSpec.approval
        ? {
            pendingApproval: {
              id: threadSpec.approval.id,
              action: threadSpec.approval.action,
              risk: threadSpec.approval.risk,
              requestKind: "approval" as const,
              context: threadSpec.approval.context,
              options: [...threadSpec.approval.options],
              urgency: threadSpec.approval.urgency,
              diffPreview: { oldSnippet: threadSpec.approval.oldSnippet, newSnippet: threadSpec.approval.newSnippet },
              expiresAt: isoIn(threadSpec.approval.expiresMinutesFromNow),
              decision: null,
              decisionNote: null,
              decidedAt: null,
            },
          }
        : {}),
      ...(threadSpec.steering
        ? {
            steeringQueue: threadSpec.steering.map((note) => ({
              id: note.id,
              text: note.text,
              mode: note.mode,
              createdAt: isoAgo(note.minutesAgo),
              deliveredAt: null,
            })),
          }
        : {}),
    };
    const binding = await client.threadBindings.upsert(bindingInput as unknown as Parameters<InkadeClient["threadBindings"]["upsert"]>[0]);
    maps.threads[threadSpec.key] = binding.id;
  }
  for (const session of spec.bridgeSessions) {
    try {
      await client.threadBindings.heartbeatBridgeSession({
        harnessName: session.harnessName,
        adeKind: session.adeKind,
        externalThreadId: session.externalThreadId,
        workspacePath: session.workspacePath ?? null,
        pid: session.pid ?? null,
        capabilities: session.capabilities,
      });
    } catch (error) {
      warnings.push(`bridge ${session.externalThreadId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function seedTemplates(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps, today, now, spaceId } = ctx;
  for (const templateSpec of spec.templates) {
    const created = await client.templates.create({
      name: templateSpec.name,
      kind: templateSpec.kind,
      description: templateSpec.description,
      contentMarkdown: templateSpec.contentMarkdown,
    });
    maps.templates[templateSpec.key] = created.id;
  }
  const appliedTemplate = spec.templates.find((tpl) => tpl.applySpaceKey && tpl.applyTitle);
  if (appliedTemplate) {
    await client.templates.apply(maps.templates[appliedTemplate.key] ?? ("" as unknown as TemplateId), {
      spaceId: spaceId(appliedTemplate.applySpaceKey ?? ""),
      title: appliedTemplate.applyTitle ?? "",
      ...(appliedTemplate.applyTags ? { tags: [...appliedTemplate.applyTags] } : {}),
      variables: {
        date: today,
        weekday: new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(now),
        title: appliedTemplate.applyTitle ?? "",
      },
    });
  }
}

async function seedViews(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps } = ctx;
  const filterMaps = { spaceIds: maps.spaces, projectIds: maps.projects };
  for (const viewSpec of spec.savedViews) {
    const filter = resolveFilterMarkers(viewSpec.filter, filterMaps) as Parameters<InkadeClient["savedViews"]["create"]>[0]["filter"];
    const input: Parameters<InkadeClient["savedViews"]["create"]>[0] = {
      name: viewSpec.name,
      targetEntityType: viewSpec.targetEntityType as Parameters<InkadeClient["savedViews"]["create"]>[0]["targetEntityType"],
      icon: viewSpec.icon,
      color: viewSpec.color,
      filter,
      displayMode: viewSpec.displayMode,
      ...(viewSpec.groupByField ? { groupByField: viewSpec.groupByField } : {}),
      ...(viewSpec.visibleColumns ? { visibleColumns: [...viewSpec.visibleColumns] } : {}),
      ...(viewSpec.sortRules ? { sortRules: viewSpec.sortRules.map((rule) => ({ field: rule.field, dir: rule.dir })) } : {}),
      sortOrder: viewSpec.sortOrder,
    };
    const created = await client.savedViews.create(input);
    maps.savedViews[viewSpec.key] = created.id;
  }
}

async function seedContextPacks(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps } = ctx;
  for (const packSpec of spec.contextPacks) {
    const rawRules = packSpec.rules;
    const keyList = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    const rules: Record<string, unknown> = { ...rawRules };
    delete rules.spaceKeys;
    delete rules.projectKeys;
    delete rules.pinnedDocKeys;
    delete rules.summaryObjectKeys;
    delete rules.excludedDocKeys;
    rules.spaceIds = keyList(rawRules.spaceKeys).map((key) => maps.spaces[key]).filter((id): id is SpaceId => Boolean(id));
    rules.projectIds = keyList(rawRules.projectKeys).map((key) => maps.projects[key]).filter((id): id is ProjectId => Boolean(id));
    rules.pinnedEntities = keyList(rawRules.pinnedDocKeys).map((key) => ({ entityType: "document", entityId: maps.docs[key] ?? "" })).filter((ref) => Boolean(ref.entityId));
    rules.summaryOnlyEntities = keyList(rawRules.summaryObjectKeys).map((key) => ({ entityType: "custom:experiment", entityId: maps.objects[key] ?? "" })).filter((ref) => Boolean(ref.entityId));
    rules.excludedEntities = keyList(rawRules.excludedDocKeys).map((key) => ({ entityType: "document", entityId: maps.docs[key] ?? "" })).filter((ref) => Boolean(ref.entityId));
    const created = await client.contextPacks.create({
      slug: packSpec.slug,
      name: packSpec.name,
      description: packSpec.description,
      rules,
      maxTokens: packSpec.maxTokens,
    });
    maps.contextPacks[packSpec.key] = created.id;
  }
}

async function seedSharesSitesTokensRules(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps, isoIn, isoAgo } = ctx;
  for (const shareDocKey of ["hero", "releaseNotes", "contextGuide"] as const) {
    const documentId = maps.docs[shareDocKey];
    if (!documentId) continue;
    const share = await client.shareLinks.create({
      documentId,
      expiresAt: shareDocKey === "hero" ? isoIn(60 * 24 * 30) : null,
    });
    if (shareDocKey === "contextGuide") await client.shareLinks.revoke(share.id);
  }

  for (const siteSpec of spec.publicSites) {
    const sourceId = siteSpec.sourceType === "space" ? maps.spaces[siteSpec.sourceKey] : maps.savedViews[siteSpec.sourceKey];
    if (!sourceId) continue;
    const site = await client.publicSites.create({
      slug: siteSpec.slug,
      title: siteSpec.title,
      subtitle: siteSpec.subtitle,
      sourceType: siteSpec.sourceType,
      sourceId,
      exposedFields: [...siteSpec.exposedFields],
      enableRss: siteSpec.enableRss,
      enabled: true,
    });
    maps.publicSites[siteSpec.key] = site.id;
  }

  for (const tokenSpec of spec.tokens) {
    const scope = mapSpaceScope(tokenSpec.scope, maps.spaces);
    const created = await client.tokens.create({
      name: tokenSpec.name,
      scope: scope as unknown as Parameters<InkadeClient["tokens"]["create"]>[0]["scope"],
      ...(tokenSpec.expired ? { expiresAt: isoAgo(24 * 60) } : {}),
    });
    maps.tokens[tokenSpec.key] = created.token.id;
  }

  for (const ruleSpec of spec.scopeRules) {
    await client.scopeRules.create({
      matchType: ruleSpec.matchType,
      pattern: ruleSpec.pattern,
      writableSpaceIds: ruleSpec.writableSpaceKeys.map((key) => maps.spaces[key]).filter((id): id is SpaceId => Boolean(id)),
      readonlySpaceIds: ruleSpec.readonlySpaceKeys.map((key) => maps.spaces[key]).filter((id): id is SpaceId => Boolean(id)),
      ...(ruleSpec.defaultInboxSpaceKey && maps.spaces[ruleSpec.defaultInboxSpaceKey] ? { defaultInboxSpaceId: maps.spaces[ruleSpec.defaultInboxSpaceKey] } : {}),
      ...(ruleSpec.defaultResearchSpaceKey && maps.spaces[ruleSpec.defaultResearchSpaceKey] ? { defaultResearchSpaceId: maps.spaces[ruleSpec.defaultResearchSpaceKey] } : {}),
      ...(ruleSpec.extraInstructions ? { extraInstructions: ruleSpec.extraInstructions } : {}),
      priority: ruleSpec.priority,
    });
  }
}

async function seedWebhooksImportPdf(ctx: SeedCtx): Promise<void> {
  const { client, spec, maps, baseUrl, spaceId } = ctx;
  for (const webhookSpec of spec.webhooks) {
    const created = await client.webhooks.create({
      name: webhookSpec.name,
      targetSpaceId: spaceId(webhookSpec.targetSpaceKey),
      defaultKind: webhookSpec.defaultKind,
      tags: [...webhookSpec.tags],
      enabled: true,
    });
    maps.webhooks[webhookSpec.key] = created.webhook.id;
    if (!webhookSpec.ingest) continue;
    await fetch(`${baseUrl.replace(/\/+$/u, "")}${created.ingestPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: webhookSpec.ingest.title,
        contentMarkdown: webhookSpec.ingest.contentMarkdown,
        tags: [...webhookSpec.ingest.tags],
        ...(webhookSpec.ingest.sourceMeta ? { sourceMeta: webhookSpec.ingest.sourceMeta } : {}),
      }),
    });
  }

  const vaultFiles: Record<string, Uint8Array> = {};
  for (const note of spec.importNotes) {
    vaultFiles[note.path] = new TextEncoder().encode(note.contentMarkdown);
  }
  const vaultZip = zipSync(vaultFiles);
  await client.importHub.commit({
    format: "obsidian",
    filename: "inkade-fixture-vault.zip",
    payloadBase64: Buffer.from(vaultZip).toString("base64"),
    targetSpaceId: spaceId("research"),
    conflictPolicy: "rename",
    defaultTags: ["imported", "vault"],
  });

  const pdfFile = new File([buildPdf(spec.pdf.lines) as unknown as BlobPart], "inkade-threat-model.pdf", { type: "application/pdf" });
  await client.pdf.upload({
    file: pdfFile,
    filename: "inkade-threat-model.pdf",
    spaceId: spaceId(spec.pdf.spaceKey),
    title: spec.pdf.title,
    tags: [...spec.pdf.tags],
  });
}

async function seedReindex(ctx: SeedCtx): Promise<void> {
  const { client, warnings } = ctx;
  try {
    await client.search.reindex();
  } catch (error) {
    warnings.push(`reindex: ${error instanceof Error ? error.message : String(error)}`);
  }
}

