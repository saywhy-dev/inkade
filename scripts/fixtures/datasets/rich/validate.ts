import type { DatasetLocale, DatasetRef, RichDatasetSpec } from "../types.ts";
import { buildRichDatasetSpec } from "./spec.ts";

export interface DatasetParityReport {
  readonly ok: boolean;
  readonly issues: readonly string[];
  readonly counts: Readonly<Record<DatasetLocale, Readonly<Record<string, number>>>>;
}

type IssueSink = string[];

interface KeySets {
  readonly spaces: Set<string>;
  readonly docs: Set<string>;
  readonly projects: Set<string>;
  readonly tasks: Set<string>;
  readonly objects: Set<string>;
  readonly views: Set<string>;
}

function uniqueCheck(issues: IssueSink, label: string, keys: readonly string[]): void {
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) issues.push(`${label}: duplicate key "${key}"`);
    seen.add(key);
  }
}

function collectKeySets(spec: RichDatasetSpec): KeySets {
  return {
    spaces: new Set(spec.spaces.map((s) => s.key)),
    docs: new Set(spec.docs.map((d) => d.key)),
    projects: new Set(spec.projects.map((p) => p.key)),
    tasks: new Set(spec.tasks.map((t) => t.key)),
    objects: new Set(spec.objects.map((o) => o.key)),
    views: new Set(spec.savedViews.map((v) => v.key)),
  };
}

function validateDocumentRefs(locale: DatasetLocale, spec: RichDatasetSpec, keys: KeySets, issues: IssueSink): void {
  const titles = new Set(spec.docs.map((d) => d.title));
  if (titles.size !== spec.docs.length) issues.push(`${locale} docs: duplicate titles`);
  for (const doc of spec.docs) {
    if (!keys.spaces.has(doc.spaceKey)) issues.push(`${locale} doc "${doc.key}" references missing space "${doc.spaceKey}"`);
    for (const link of doc.contentMarkdown.matchAll(/\[\[([^\]]+)\]\]/g)) {
      const target = link[1]?.trim();
      if (!target || target.startsWith("RFC-017")) continue;
      if (!titles.has(target)) issues.push(`${locale} doc "${doc.key}" has unresolved wikilink "${target}"`);
    }
  }
  for (const space of spec.spaces) {
    if (space.parentKey && !keys.spaces.has(space.parentKey)) issues.push(`${locale} space "${space.key}" has missing parent "${space.parentKey}"`);
  }
}

function validateWorkRefs(locale: DatasetLocale, spec: RichDatasetSpec, keys: KeySets, issues: IssueSink): void {
  for (const project of spec.projects) {
    if (!keys.spaces.has(project.spaceKey)) issues.push(`${locale} project "${project.key}" references missing space "${project.spaceKey}"`);
    if (project.descriptionDocKey && !keys.docs.has(project.descriptionDocKey)) issues.push(`${locale} project "${project.key}" references missing doc "${project.descriptionDocKey}"`);
  }
  for (const task of spec.tasks) {
    if (!keys.spaces.has(task.spaceKey)) issues.push(`${locale} task "${task.key}" references missing space "${task.spaceKey}"`);
    if (task.projectKey && !keys.projects.has(task.projectKey)) issues.push(`${locale} task "${task.key}" references missing project "${task.projectKey}"`);
    if (task.parentKey && !keys.tasks.has(task.parentKey)) issues.push(`${locale} task "${task.key}" references missing parent "${task.parentKey}"`);
    if (task.scheduledDayOffset !== undefined && task.scheduledEndDayOffset !== undefined && task.scheduledEndDayOffset < task.scheduledDayOffset) {
      issues.push(`${locale} task "${task.key}" has inverted schedule span`);
    }
  }
  for (const outline of spec.outlines) {
    if (!keys.docs.has(outline.docKey)) issues.push(`${locale} outline references missing doc "${outline.docKey}"`);
    for (const node of outline.nodes) {
      if (node.parentKey && !outline.nodes.some((n) => n.key === node.parentKey)) issues.push(`${locale} outline "${outline.docKey}" node "${node.key}" missing parent "${node.parentKey}"`);
      if (node.embedTaskKey && !keys.tasks.has(node.embedTaskKey)) issues.push(`${locale} outline node "${node.key}" references missing task "${node.embedTaskKey}"`);
    }
  }
}

function validateCollabRefs(locale: DatasetLocale, spec: RichDatasetSpec, keys: KeySets, issues: IssueSink): void {
  for (const obj of spec.objects) {
    if (!keys.spaces.has(obj.spaceKey)) issues.push(`${locale} object "${obj.key}" references missing space "${obj.spaceKey}"`);
  }
  for (const site of spec.publicSites) {
    if (site.sourceType === "space" && !keys.spaces.has(site.sourceKey)) issues.push(`${locale} public site "${site.key}" references missing space "${site.sourceKey}"`);
    if (site.sourceType === "saved_view" && !keys.views.has(site.sourceKey)) issues.push(`${locale} public site "${site.key}" references missing view "${site.sourceKey}"`);
  }
  for (const pack of spec.contextPacks) {
    const rules = pack.rules;
    const spaceRefs = Array.isArray(rules.spaceKeys) ? rules.spaceKeys : [];
    const projectRefs = Array.isArray(rules.projectKeys) ? rules.projectKeys : [];
    const docRefs = Array.isArray(rules.pinnedDocKeys) ? rules.pinnedDocKeys : [];
    for (const key of spaceRefs) if (typeof key === "string" && !keys.spaces.has(key)) issues.push(`${locale} context pack "${pack.key}" missing space "${key}"`);
    for (const key of projectRefs) if (typeof key === "string" && !keys.projects.has(key)) issues.push(`${locale} context pack "${pack.key}" missing project "${key}"`);
    for (const key of docRefs) if (typeof key === "string" && !keys.docs.has(key)) issues.push(`${locale} context pack "${pack.key}" missing doc "${key}"`);
  }
  const targetSets: Record<DatasetRef["kind"], ReadonlySet<string>> = {
    doc: keys.docs, task: keys.tasks, project: keys.projects, object: keys.objects, node: new Set<string>(),
  };
  for (const comment of spec.comments) {
    if (!targetSets[comment.target.kind].has(comment.target.key)) {
      issues.push(`${locale} comment "${comment.key}" references missing ${comment.target.kind} "${comment.target.key}"`);
    }
  }
}

function validateLocaleSpec(locale: DatasetLocale, spec: RichDatasetSpec): string[] {
  const issues: string[] = [];
  uniqueCheck(issues, `${locale} spaces`, spec.spaces.map((s) => s.key));
  uniqueCheck(issues, `${locale} docs`, spec.docs.map((d) => d.key));
  uniqueCheck(issues, `${locale} projects`, spec.projects.map((p) => p.key));
  uniqueCheck(issues, `${locale} tasks`, spec.tasks.map((t) => t.key));
  uniqueCheck(issues, `${locale} objects`, spec.objects.map((o) => o.key));
  uniqueCheck(issues, `${locale} threads`, spec.threads.map((t) => t.key));
  uniqueCheck(issues, `${locale} savedViews`, spec.savedViews.map((v) => v.key));
  uniqueCheck(issues, `${locale} contextPacks`, spec.contextPacks.map((p) => p.key));
  uniqueCheck(issues, `${locale} publicSites`, spec.publicSites.map((s) => s.key));
  const keys = collectKeySets(spec);
  validateDocumentRefs(locale, spec, keys, issues);
  validateWorkRefs(locale, spec, keys, issues);
  validateCollabRefs(locale, spec, keys, issues);
  return issues;
}

function structuralSummary(spec: RichDatasetSpec): Record<string, number> {
  return {
    spaces: spec.spaces.length,
    docs: spec.docs.length,
    projects: spec.projects.length,
    milestones: spec.projects.reduce((n, p) => n + p.milestones.length, 0),
    tasks: spec.tasks.length,
    outlines: spec.outlines.length,
    outlineNodes: spec.outlines.reduce((n, o) => n + o.nodes.length, 0),
    dailyEntries: spec.dailyEntries.length,
    artifacts: spec.artifacts.length,
    attachments: spec.attachments.length,
    objectTypes: spec.objectTypes.length,
    objects: spec.objects.length,
    links: spec.links.length,
    comments: spec.comments.length,
    threads: spec.threads.length,
    templates: spec.templates.length,
    savedViews: spec.savedViews.length,
    contextPacks: spec.contextPacks.length,
    publicSites: spec.publicSites.length,
    tokens: spec.tokens.length,
    scopeRules: spec.scopeRules.length,
    webhooks: spec.webhooks.length,
    importNotes: spec.importNotes.length,
  };
}

export function validateRichDatasetParity(): DatasetParityReport {
  const en = buildRichDatasetSpec("en-US");
  const zh = buildRichDatasetSpec("zh-CN");
  const issues = [...validateLocaleSpec("en-US", en), ...validateLocaleSpec("zh-CN", zh)];
  const enCounts = structuralSummary(en);
  const zhCounts = structuralSummary(zh);
  for (const key of Object.keys(enCounts)) {
    if (enCounts[key] !== zhCounts[key]) issues.push(`locale parity mismatch for ${key}: en=${enCounts[key]} zh=${zhCounts[key]}`);
  }
  const keySets: Array<[keyof RichDatasetSpec, string]> = [
    ["spaces", "key"], ["docs", "key"], ["projects", "key"], ["tasks", "key"], ["objects", "key"],
    ["threads", "key"], ["savedViews", "key"], ["contextPacks", "key"], ["publicSites", "key"], ["tokens", "key"],
  ];
  for (const [field, keyField] of keySets) {
    const enKeys = (en[field] as unknown as readonly Record<string, string>[]).map((item) => item[keyField]);
    const zhKeys = (zh[field] as unknown as readonly Record<string, string>[]).map((item) => item[keyField]);
    if (enKeys.join("|") !== zhKeys.join("|")) issues.push(`locale key order mismatch for ${String(field)}`);
  }
  return { ok: issues.length === 0, issues, counts: { "en-US": enCounts, "zh-CN": zhCounts } };
}
