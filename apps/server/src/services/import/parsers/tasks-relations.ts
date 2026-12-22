import {
  dailyDateSchema,
  entityLinkAnchorSchema,
  entityLinkRelationKindSchema,
  isPlainRecord,
  isValidOrderKey,
  openEntityTypeSchema,
  PROJECT_STATUSES,
  projectKeyPrefixSchema,
  projectSlugSchema,
  TASK_PRIORITIES,
  TASK_RECURRENCE_MODES,
  TASK_SCHEDULE_SLOTS,
  taskRecurrenceRuleSchema,
  type ImportManifestDiagnostic,
  type ProjectStatus,
  type TaskPriority,
  type TaskRecurrenceMode,
  type TaskScheduleSlot,
} from "@inkade/core";
import { recordImportDiagnostic } from "../diagnostics.ts";
import type {
  ParsedImportProjectCandidate,
  ParsedImportRelationCandidate,
  ParsedImportTasksBundle,
  ZipEntryFile,
} from "../types.ts";

const INKADE_TASKS_MANIFEST_PATH = "_inkade/tasks.json";
const INKADE_RELATIONS_MANIFEST_PATH = "_inkade/relations.json";
const EXPECTED_MANIFEST_VERSION = 1;

const decoder = new TextDecoder();

function readNonEmptyString(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readStringOrEmpty(record: Record<string, unknown>, key: string): string {
  const val = record[key];
  return typeof val === "string" ? val : "";
}

function readOptionalDate(record: Record<string, unknown>, key: string): string | undefined {
  const raw = readNonEmptyString(record, key);
  if (!raw) return undefined;
  const parsed = dailyDateSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function readOptionalInt(
  record: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const val = record[key];
  if (typeof val !== "number" || !Number.isInteger(val) || val < min || val > max) return undefined;
  return val;
}

function readOptionalFiniteNumber(
  record: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const val = record[key];
  if (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max) return undefined;
  return val;
}

function readStringArray(record: Record<string, unknown>, key: string): string[] {
  const val = record[key];
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    if (typeof item === "string" && item.trim().length > 0) out.push(item.trim());
  }
  return [...new Set(out)];
}

function resolveProjectStatus(record: Record<string, unknown>): {
  readonly status: ProjectStatus;
  readonly archived: boolean;
} {
  const raw = readNonEmptyString(record, "status") ?? readNonEmptyString(record, "statusId");
  const archivedAt = readNonEmptyString(record, "archivedAt");
  if (!raw) return { status: "planned", archived: Boolean(archivedAt) };
  if (PROJECT_STATUSES.is(raw)) {
    return { status: raw, archived: Boolean(archivedAt) };
  }
  const lower = raw.toLowerCase();
  if (lower === "active" || lower === "doing" || lower === "started") {
    return { status: "in_progress", archived: Boolean(archivedAt) };
  }
  if (lower === "done" || lower === "complete") {
    return { status: "completed", archived: Boolean(archivedAt) };
  }
  if (lower === "archived") {
    return { status: "completed", archived: true };
  }
  if (lower === "cancelled") {
    return { status: "canceled", archived: Boolean(archivedAt) };
  }
  return { status: "planned", archived: Boolean(archivedAt) };
}

function parseProjectEntry(
  raw: unknown,
  index: number,
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedImportProjectCandidate | null {
  if (!isPlainRecord(raw)) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: "_inkade/warnings.json",
      severity: "warning",
      code: "export_warning",
      entryPath: `${INKADE_TASKS_MANIFEST_PATH}#projects[${index}]`,
      message: `Skipped invalid project entry at index ${index} in _inkade/tasks.json.`,
    });
    return null;
  }
  const sourceId = readNonEmptyString(raw, "id");
  const name = readNonEmptyString(raw, "name") ?? readNonEmptyString(raw, "title");
  if (!sourceId || !name) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: "_inkade/warnings.json",
      severity: "warning",
      code: "export_warning",
      entryPath: `${INKADE_TASKS_MANIFEST_PATH}#projects[${index}]`,
      message: `Skipped project entry at index ${index} missing id or name/title.`,
    });
    return null;
  }
  const { status, archived } = resolveProjectStatus(raw);
  const rawSlug = readNonEmptyString(raw, "slug");
  const slugParsed = rawSlug ? projectSlugSchema.safeParse(rawSlug) : null;
  const rawPrefix = readNonEmptyString(raw, "keyPrefix");
  const prefixParsed = rawPrefix ? projectKeyPrefixSchema.safeParse(rawPrefix) : null;
  const sortOrderRaw = raw["sortOrder"];
  const properties = isPlainRecord(raw["properties"]) ? raw["properties"] : undefined;
  const icon = readNonEmptyString(raw, "icon");
  const color = readNonEmptyString(raw, "color");
  const startDate = readOptionalDate(raw, "startDate");
  const targetDate = readOptionalDate(raw, "targetDate");

  return {
    sourceId,
    sourceSpaceId: readNonEmptyString(raw, "spaceId"),
    name: name.slice(0, 160),
    summary: readStringOrEmpty(raw, "summary").slice(0, 4000),
    status,
    archived,
    ...(slugParsed?.success ? { slug: slugParsed.data } : {}),
    ...(prefixParsed?.success ? { keyPrefix: prefixParsed.data } : {}),
    ...(icon ? { icon } : {}),
    ...(color ? { color: color.slice(0, 32) } : {}),
    ...(startDate ? { startDate } : {}),
    ...(targetDate ? { targetDate } : {}),
    ...(properties ? { properties } : {}),
    sortOrder: typeof sortOrderRaw === "number" && Number.isInteger(sortOrderRaw) ? sortOrderRaw : 0,
  };
}

function parseTaskScheduleFields(raw: Record<string, unknown>) {
  const scheduledDate = readOptionalDate(raw, "scheduledDate");
  const rawScheduledEnd = readOptionalDate(raw, "scheduledEndDate");
  const scheduledEndDate =
    scheduledDate && rawScheduledEnd && rawScheduledEnd >= scheduledDate
      ? rawScheduledEnd
      : undefined;
  const rawSlot = readNonEmptyString(raw, "scheduledSlot");
  const scheduledSlot: TaskScheduleSlot | undefined =
    rawSlot && TASK_SCHEDULE_SLOTS.is(rawSlot) ? rawSlot : undefined;
  const scheduledStartMin = readOptionalInt(raw, "scheduledStartMin", 0, 1439);
  const durationMin = readOptionalInt(raw, "durationMin", 1, 1440);
  const dueDate = readOptionalDate(raw, "dueDate");
  const dueTimeMin = readOptionalInt(raw, "dueTimeMin", 0, 1439);
  const rawRule = readNonEmptyString(raw, "recurrenceRule");
  const ruleParsed = rawRule ? taskRecurrenceRuleSchema.safeParse(rawRule) : null;
  const rawMode = readNonEmptyString(raw, "recurrenceMode");
  const recurrenceMode: TaskRecurrenceMode | undefined =
    rawMode && TASK_RECURRENCE_MODES.is(rawMode) ? rawMode : undefined;

  return {
    ...(scheduledDate ? { scheduledDate } : {}),
    ...(scheduledEndDate ? { scheduledEndDate } : {}),
    ...(scheduledSlot ? { scheduledSlot } : {}),
    ...(scheduledStartMin !== undefined ? { scheduledStartMin } : {}),
    ...(durationMin !== undefined ? { durationMin } : {}),
    ...(dueDate ? { dueDate } : {}),
    ...(dueTimeMin !== undefined ? { dueTimeMin } : {}),
    ...(ruleParsed?.success ? { recurrenceRule: ruleParsed.data } : {}),
    ...(recurrenceMode ? { recurrenceMode } : {}),
  };
}

function parseTaskEntry(
  raw: unknown,
  index: number,
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedImportTasksBundle["tasks"][number] | null {
  if (!isPlainRecord(raw)) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: "_inkade/warnings.json",
      severity: "warning",
      code: "export_warning",
      entryPath: `${INKADE_TASKS_MANIFEST_PATH}#tasks[${index}]`,
      message: `Skipped invalid task entry at index ${index} in _inkade/tasks.json.`,
    });
    return null;
  }
  const sourceId = readNonEmptyString(raw, "id");
  const title = readNonEmptyString(raw, "title");
  if (!sourceId || !title) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: "_inkade/warnings.json",
      severity: "warning",
      code: "export_warning",
      entryPath: `${INKADE_TASKS_MANIFEST_PATH}#tasks[${index}]`,
      message: `Skipped task entry at index ${index} missing id or title.`,
    });
    return null;
  }
  const rawPriority = readNonEmptyString(raw, "priority");
  const priority: TaskPriority | undefined =
    rawPriority && TASK_PRIORITIES.is(rawPriority) ? rawPriority : undefined;
  const rawOrderKey = readNonEmptyString(raw, "orderKey");
  const orderKey = rawOrderKey && isValidOrderKey(rawOrderKey) ? rawOrderKey : undefined;
  const descriptionMarkdown = readStringOrEmpty(raw, "descriptionMarkdown");
  const estimate = readOptionalFiniteNumber(raw, "estimate", 0, 10_000);
  const timezone = readNonEmptyString(raw, "timezone");
  const properties = isPlainRecord(raw["properties"]) ? raw["properties"] : undefined;

  return {
    sourceId,
    sourceSpaceId: readNonEmptyString(raw, "spaceId"),
    sourceProjectId: readNonEmptyString(raw, "projectId"),
    sourceParentTaskId: readNonEmptyString(raw, "parentTaskId"),
    title: title.slice(0, 1000),
    descriptionMarkdown: descriptionMarkdown.slice(0, 200_000),
    statusId: readNonEmptyString(raw, "statusId"),
    ...(priority ? { priority } : {}),
    ...(orderKey ? { orderKey } : {}),
    ...(estimate !== undefined ? { estimate } : {}),
    ...(timezone ? { timezone: timezone.slice(0, 80) } : {}),
    ...parseTaskScheduleFields(raw),
    ...(properties ? { properties } : {}),
    tags: readStringArray(raw, "tags").slice(0, 100),
    completedAt: readNonEmptyString(raw, "completedAt"),
    canceledAt: readNonEmptyString(raw, "canceledAt"),
    trashedAt: readNonEmptyString(raw, "trashedAt"),
  };
}

/** Parses optional `_inkade/tasks.json` emitted by Inkade local-vault backups. */
export function readInkadeTasksManifest(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedImportTasksBundle | null {
  const bytes = entries.find((entry) => entry.path === INKADE_TASKS_MANIFEST_PATH)?.bytes;
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(decoder.decode(bytes));
    if (!isPlainRecord(parsed)) throw new Error("expected an object");
    if (parsed["version"] !== undefined && parsed["version"] !== EXPECTED_MANIFEST_VERSION) {
      throw new Error(`unsupported tasks manifest version ${JSON.stringify(parsed["version"])}`);
    }
    const rawProjects = Array.isArray(parsed["projects"]) ? parsed["projects"] : [];
    const rawTasks = Array.isArray(parsed["tasks"]) ? parsed["tasks"] : [];
    const projects: ParsedImportProjectCandidate[] = [];
    const tasks: ParsedImportTasksBundle["tasks"][number][] = [];
    for (let i = 0; i < rawProjects.length; i += 1) {
      const candidate = parseProjectEntry(rawProjects[i], i, warnings, diagnostics);
      if (candidate) projects.push(candidate);
    }
    for (let i = 0; i < rawTasks.length; i += 1) {
      const candidate = parseTaskEntry(rawTasks[i], i, warnings, diagnostics);
      if (candidate) tasks.push(candidate);
    }
    return { projects, tasks };
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: "_inkade/warnings.json",
      severity: "warning",
      code: "export_warning",
      entryPath: INKADE_TASKS_MANIFEST_PATH,
      message: `Ignored malformed _inkade/tasks.json: ${err instanceof Error ? err.message : String(err)}`,
    });
    return null;
  }
}

function parseRelationEntry(
  raw: unknown,
  index: number,
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedImportRelationCandidate | null {
  if (!isPlainRecord(raw)) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: "_inkade/warnings.json",
      severity: "warning",
      code: "export_warning",
      entryPath: `${INKADE_RELATIONS_MANIFEST_PATH}#links[${index}]`,
      message: `Skipped invalid relation entry at index ${index} in _inkade/relations.json.`,
    });
    return null;
  }
  const srcTypeParsed = openEntityTypeSchema.safeParse(raw["srcType"]);
  const dstTypeParsed = openEntityTypeSchema.safeParse(raw["dstType"]);
  const srcId = readNonEmptyString(raw, "srcId");
  const dstId = readNonEmptyString(raw, "dstId");
  const dstUnresolvedKey = readNonEmptyString(raw, "dstUnresolvedKey");
  const relParsed = entityLinkRelationKindSchema.safeParse(raw["relationKind"] ?? "relates_to");
  if (!srcTypeParsed.success || !dstTypeParsed.success || !srcId || (!dstId && !dstUnresolvedKey) || !relParsed.success) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: "_inkade/warnings.json",
      severity: "warning",
      code: "export_warning",
      entryPath: `${INKADE_RELATIONS_MANIFEST_PATH}#links[${index}]`,
      message: `Skipped invalid relation entry at index ${index} in _inkade/relations.json.`,
    });
    return null;
  }
  const anchorRaw = raw["anchor"];
  const anchorParsed = anchorRaw ? entityLinkAnchorSchema.safeParse(anchorRaw) : null;
  const label = readNonEmptyString(raw, "label");
  const anchor = anchorParsed?.success
    ? anchorParsed.data
    : label
      ? { anchorText: label.slice(0, 400) }
      : undefined;

  return {
    sourceId: readNonEmptyString(raw, "id") ?? `link_${index}`,
    srcType: srcTypeParsed.data,
    srcId,
    srcSpaceId: readNonEmptyString(raw, "srcSpaceId"),
    dstType: dstTypeParsed.data,
    dstId,
    dstSpaceId: readNonEmptyString(raw, "dstSpaceId"),
    dstUnresolvedKey,
    relationKind: relParsed.data,
    ...(anchor ? { anchor } : {}),
  };
}

export interface ParsedInkadeRelationsManifest {
  readonly links: readonly ParsedImportRelationCandidate[];
  readonly documentPathBySourceId: Readonly<Record<string, string>>;
}

function parseDocumentPathBySourceId(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainRecord(raw)) return out;
  for (const [sourceId, archivePath] of Object.entries(raw)) {
    const cleanId = sourceId.trim();
    if (!cleanId || typeof archivePath !== "string") continue;
    const cleanPath = archivePath.trim();
    if (!cleanPath) continue;
    Object.defineProperty(out, cleanId, {
      value: cleanPath,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return out;
}

/** Parses optional `_inkade/relations.json` emitted by Inkade local-vault backups. */
export function readInkadeRelationsManifest(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedInkadeRelationsManifest | null {
  const bytes = entries.find((entry) => entry.path === INKADE_RELATIONS_MANIFEST_PATH)?.bytes;
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(decoder.decode(bytes));
    if (!isPlainRecord(parsed)) throw new Error("expected an object");
    if (parsed["version"] !== undefined && parsed["version"] !== EXPECTED_MANIFEST_VERSION) {
      throw new Error(`unsupported relations manifest version ${JSON.stringify(parsed["version"])}`);
    }
    const rawLinks = Array.isArray(parsed["links"]) ? parsed["links"] : [];
    const links: ParsedImportRelationCandidate[] = [];
    for (let i = 0; i < rawLinks.length; i += 1) {
      const candidate = parseRelationEntry(rawLinks[i], i, warnings, diagnostics);
      if (candidate) links.push(candidate);
    }
    const documentPathBySourceId = parseDocumentPathBySourceId(parsed["documentPathBySourceId"]);
    return { links, documentPathBySourceId };
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: "_inkade/warnings.json",
      severity: "warning",
      code: "export_warning",
      entryPath: INKADE_RELATIONS_MANIFEST_PATH,
      message: `Ignored malformed _inkade/relations.json: ${err instanceof Error ? err.message : String(err)}`,
    });
    return null;
  }
}
