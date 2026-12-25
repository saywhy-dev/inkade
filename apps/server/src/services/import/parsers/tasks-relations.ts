import {
  CONTENT_TRUST_TIERS,
  contentTrustTierSchema,
  dailyDateSchema,
  entityLinkAnchorSchema,
  entityLinkReanchorStatusSchema,
  entityLinkRelationKindSchema,
  InkadeError,
  isPlainRecord,
  isoTimestampSchema,
  isValidOrderKey,
  openEntityTypeSchema,
  PROJECT_STATUSES,
  projectKeyPrefixSchema,
  projectSlugSchema,
  TASK_PRIORITIES,
  TASK_RECURRENCE_MODES,
  TASK_SCHEDULE_SLOTS,
  TASK_SOURCE_KINDS,
  taskRecurrenceRuleSchema,
  taskSourceKindSchema,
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

const INKADE_TASKS_MANIFEST_PATH = "_inkade/tasks.json" as const;
const INKADE_RELATIONS_MANIFEST_PATH = "_inkade/relations.json" as const;
const EXPECTED_MANIFEST_VERSION = 1;

const decoder = new TextDecoder();

type InvalidEntryReporter = (message: string) => void;

function readNonEmptyString(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readStringOrEmpty(record: Record<string, unknown>, key: string): string {
  const val = record[key];
  if (typeof val === "string") return val;
  return "";
}

function readPresentTrimmedString(
  record: Record<string, unknown>,
  key: string,
): { readonly present: boolean; readonly value: string } {
  const val = record[key];
  if (val === undefined || val === null) return { present: false, value: "" };
  let value = "";
  if (typeof val === "string") value = val.trim();
  return { present: true, value };
}

function readOptionalDate(
  record: Record<string, unknown>,
  key: string,
  reportInvalid: InvalidEntryReporter,
  label: string,
): string | undefined {
  const raw = readPresentTrimmedString(record, key);
  if (!raw.present) return undefined;
  if (!raw.value) {
    reportInvalid(`Ignored invalid ${label} date field "${key}" in manifest entry.`);
    return undefined;
  }
  const parsed = dailyDateSchema.safeParse(raw.value);
  if (parsed.success) return parsed.data;
  reportInvalid(`Ignored invalid ${label} date field "${key}" in manifest entry.`);
  return undefined;
}

function readOptionalTimestamp(
  record: Record<string, unknown>,
  key: string,
  reportInvalid: InvalidEntryReporter,
  label: string,
): string | undefined {
  const raw = readPresentTrimmedString(record, key);
  if (!raw.present) return undefined;
  if (!raw.value) {
    reportInvalid(`Ignored invalid ${label} timestamp field "${key}" in manifest entry.`);
    return undefined;
  }
  if (isoTimestampSchema.safeParse(raw.value).success) return raw.value;
  reportInvalid(`Ignored invalid ${label} timestamp field "${key}" in manifest entry.`);
  return undefined;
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

function readTaskTags(record: Record<string, unknown>): string[] {
  return readStringArray(record, "tags");
}

const PROJECT_STATUS_SYNONYMS: Readonly<Record<string, ProjectStatus>> = {
  active: PROJECT_STATUSES.byKey.InProgress,
  doing: PROJECT_STATUSES.byKey.InProgress,
  started: PROJECT_STATUSES.byKey.InProgress,
  done: PROJECT_STATUSES.byKey.Completed,
  complete: PROJECT_STATUSES.byKey.Completed,
  archived: PROJECT_STATUSES.byKey.Completed,
  cancelled: PROJECT_STATUSES.byKey.Canceled,
};

function resolveProjectStatus(
  record: Record<string, unknown>,
  reportInvalid: InvalidEntryReporter,
): {
  readonly status: ProjectStatus;
  readonly archived: boolean;
  readonly archivedAt: string | undefined;
} {
  const statusField = readPresentTrimmedString(record, "status");
  const statusIdField = readPresentTrimmedString(record, "statusId");
  const raw = statusField.present ? statusField.value : statusIdField.value;
  const archivedAt = readOptionalTimestamp(record, "archivedAt", reportInvalid, "project archivedAt");
  const archived = archivedAt !== undefined;
  if (!statusField.present && !statusIdField.present) {
    return { status: PROJECT_STATUSES.byKey.Planned, archived, archivedAt };
  }
  if (PROJECT_STATUSES.is(raw)) {
    return { status: raw, archived, archivedAt };
  }
  const lower = raw.toLowerCase();
  const mapped = PROJECT_STATUS_SYNONYMS[lower];
  if (mapped) {
    return { status: mapped, archived: archived || lower === "archived", archivedAt };
  }
  reportInvalid("Unknown project status in manifest entry; restored as planned.");
  return { status: PROJECT_STATUSES.byKey.Planned, archived, archivedAt };
}

function reportInvalidEntry(
  diagnostics: ImportManifestDiagnostic[],
  warnings: string[],
  manifestPath: typeof INKADE_TASKS_MANIFEST_PATH | typeof INKADE_RELATIONS_MANIFEST_PATH,
  entryPath: string,
  message: string,
): void {
  recordImportDiagnostic(diagnostics, warnings, {
    manifestPath,
    severity: "error",
    code: "invalid_entry",
    entryPath,
    message,
  });
}

function parseProjectEntry(
  raw: unknown,
  index: number,
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedImportProjectCandidate | null {
  const entryPath = `${INKADE_TASKS_MANIFEST_PATH}#projects[${index}]`;
  const reportInvalid: InvalidEntryReporter = (message) =>
    reportInvalidEntry(diagnostics, warnings, INKADE_TASKS_MANIFEST_PATH, entryPath, message);
  if (!isPlainRecord(raw)) {
    reportInvalid(`Skipped invalid project entry at index ${index} in _inkade/tasks.json.`);
    return null;
  }
  const sourceId = readNonEmptyString(raw, "id");
  const name = readNonEmptyString(raw, "name") ?? readNonEmptyString(raw, "title");
  if (!sourceId || !name) {
    reportInvalid(`Skipped project entry at index ${index} missing id or name/title.`);
    return null;
  }
  const { status, archived, archivedAt } = resolveProjectStatus(raw, reportInvalid);
  const rawSlug = readNonEmptyString(raw, "slug");
  const slugParsed = rawSlug ? projectSlugSchema.safeParse(rawSlug) : null;
  if (rawSlug && !slugParsed?.success) {
    reportInvalid(`Ignored invalid project slug at index ${index} in _inkade/tasks.json.`);
  }
  const rawPrefix = readNonEmptyString(raw, "keyPrefix");
  const prefixParsed = rawPrefix ? projectKeyPrefixSchema.safeParse(rawPrefix) : null;
  if (rawPrefix && !prefixParsed?.success) {
    reportInvalid(`Ignored invalid project keyPrefix at index ${index} in _inkade/tasks.json.`);
  }
  const sortOrderRaw = raw["sortOrder"];
  const properties = isPlainRecord(raw["properties"]) ? raw["properties"] : undefined;
  const icon = readNonEmptyString(raw, "icon") ?? undefined;
  const color = readNonEmptyString(raw, "color") ?? undefined;
  const startDate = readOptionalDate(raw, "startDate", reportInvalid, "project startDate");
  const targetDate = readOptionalDate(raw, "targetDate", reportInvalid, "project targetDate");
  const leadId = readNonEmptyString(raw, "leadId") ?? undefined;
  const descriptionDocId = readNonEmptyString(raw, "descriptionDocId") ?? undefined;
  const guidanceDocId = readNonEmptyString(raw, "guidanceDocId") ?? undefined;
  const summary = readStringOrEmpty(raw, "summary");

  return {
    sourceId,
    sourceSpaceId: readNonEmptyString(raw, "spaceId"),
    name,
    summary,
    status,
    archived,
    ...(archivedAt ? { archivedAt } : {}),
    ...(leadId ? { leadId } : {}),
    ...(descriptionDocId ? { descriptionDocId } : {}),
    ...(guidanceDocId ? { guidanceDocId } : {}),
    ...(slugParsed?.success ? { slug: slugParsed.data } : {}),
    ...(prefixParsed?.success ? { keyPrefix: prefixParsed.data } : {}),
    ...(icon ? { icon } : {}),
    ...(color ? { color } : {}),
    ...(startDate ? { startDate } : {}),
    ...(targetDate ? { targetDate } : {}),
    ...(properties ? { properties } : {}),
    sortOrder: typeof sortOrderRaw === "number" && Number.isInteger(sortOrderRaw) ? sortOrderRaw : 0,
  };
}

function parseTaskScheduleFields(
  raw: Record<string, unknown>,
  reportInvalid: InvalidEntryReporter,
) {
  const scheduledDate = readOptionalDate(raw, "scheduledDate", reportInvalid, "task scheduledDate");
  const rawScheduledEnd = readOptionalDate(
    raw,
    "scheduledEndDate",
    reportInvalid,
    "task scheduledEndDate",
  );
  let scheduledEndDate = rawScheduledEnd;
  if (scheduledDate && rawScheduledEnd && rawScheduledEnd < scheduledDate) {
    reportInvalid("Ignored task scheduledEndDate earlier than scheduledDate in manifest entry.");
    scheduledEndDate = undefined;
  }
  const slotField = readPresentTrimmedString(raw, "scheduledSlot");
  let scheduledSlot: TaskScheduleSlot | undefined;
  if (slotField.present) {
    if (TASK_SCHEDULE_SLOTS.is(slotField.value)) {
      scheduledSlot = slotField.value;
    } else {
      reportInvalid("Ignored invalid task scheduledSlot in manifest entry.");
    }
  }
  const scheduledStartMin = readOptionalInt(raw, "scheduledStartMin", 0, 1439);
  const durationMin = readOptionalInt(raw, "durationMin", 1, 1440);
  const dueDate = readOptionalDate(raw, "dueDate", reportInvalid, "task dueDate");
  const dueTimeMin = readOptionalInt(raw, "dueTimeMin", 0, 1439);
  const ruleField = readPresentTrimmedString(raw, "recurrenceRule");
  const ruleParsed = ruleField.present
    ? taskRecurrenceRuleSchema.safeParse(ruleField.value)
    : null;
  if (ruleField.present && !ruleParsed?.success) {
    reportInvalid("Ignored invalid task recurrenceRule in manifest entry.");
  }
  const modeField = readPresentTrimmedString(raw, "recurrenceMode");
  let recurrenceMode: TaskRecurrenceMode | undefined;
  if (modeField.present) {
    if (TASK_RECURRENCE_MODES.is(modeField.value)) {
      recurrenceMode = modeField.value;
    } else {
      reportInvalid("Ignored invalid task recurrenceMode in manifest entry.");
    }
  }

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

function parseTaskPriority(
  raw: Record<string, unknown>,
  reportInvalid: InvalidEntryReporter,
): TaskPriority | undefined {
  const field = readPresentTrimmedString(raw, "priority");
  if (!field.present) return undefined;
  if (TASK_PRIORITIES.is(field.value)) return field.value;
  reportInvalid("Ignored invalid task priority in manifest entry.");
  return undefined;
}

function parseTaskTrustTier(
  raw: Record<string, unknown>,
  reportInvalid: InvalidEntryReporter,
) {
  const field = readPresentTrimmedString(raw, "trustTier");
  if (!field.present) return undefined;
  if (CONTENT_TRUST_TIERS.is(field.value)) return contentTrustTierSchema.parse(field.value);
  reportInvalid("Ignored invalid task trustTier in manifest entry.");
  return undefined;
}

function parseTaskSourceKind(
  raw: Record<string, unknown>,
  reportInvalid: InvalidEntryReporter,
) {
  const field = readPresentTrimmedString(raw, "sourceKind");
  if (!field.present) return undefined;
  if (TASK_SOURCE_KINDS.is(field.value)) return taskSourceKindSchema.parse(field.value);
  reportInvalid("Ignored invalid task sourceKind in manifest entry.");
  return undefined;
}

function parseTaskEntry(
  raw: unknown,
  index: number,
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedImportTasksBundle["tasks"][number] | null {
  const entryPath = `${INKADE_TASKS_MANIFEST_PATH}#tasks[${index}]`;
  const reportInvalid: InvalidEntryReporter = (message) =>
    reportInvalidEntry(diagnostics, warnings, INKADE_TASKS_MANIFEST_PATH, entryPath, message);
  if (!isPlainRecord(raw)) {
    reportInvalid(`Skipped invalid task entry at index ${index} in _inkade/tasks.json.`);
    return null;
  }
  const sourceId = readNonEmptyString(raw, "id");
  const title = readNonEmptyString(raw, "title");
  if (!sourceId || !title) {
    reportInvalid(`Skipped task entry at index ${index} missing id or title.`);
    return null;
  }
  const priority = parseTaskPriority(raw, reportInvalid);
  const rawOrderKey = readNonEmptyString(raw, "orderKey");
  const orderKey = rawOrderKey && isValidOrderKey(rawOrderKey) ? rawOrderKey : undefined;
  const descriptionMarkdown = readStringOrEmpty(raw, "descriptionMarkdown");
  const estimate = readOptionalFiniteNumber(raw, "estimate", 0, 10_000);
  const timezone = readNonEmptyString(raw, "timezone");
  const properties = isPlainRecord(raw["properties"]) ? raw["properties"] : undefined;
  const trustTier = parseTaskTrustTier(raw, reportInvalid);
  const sourceKind = parseTaskSourceKind(raw, reportInvalid);
  const assigneeId = readNonEmptyString(raw, "assigneeId") ?? undefined;
  const milestoneId = readNonEmptyString(raw, "milestoneId");
  const reporterId = readNonEmptyString(raw, "reporterId") ?? undefined;
  const completedAt = readOptionalTimestamp(raw, "completedAt", reportInvalid, "task completedAt");
  const canceledAt = readOptionalTimestamp(raw, "canceledAt", reportInvalid, "task canceledAt");
  const trashedAt = readOptionalTimestamp(raw, "trashedAt", reportInvalid, "task trashedAt");

  return {
    sourceId,
    sourceSpaceId: readNonEmptyString(raw, "spaceId"),
    sourceProjectId: readNonEmptyString(raw, "projectId"),
    sourceParentTaskId: readNonEmptyString(raw, "parentTaskId"),
    title,
    descriptionMarkdown,
    statusId: readNonEmptyString(raw, "statusId"),
    ...(priority ? { priority } : {}),
    ...(orderKey ? { orderKey } : {}),
    ...(trustTier ? { trustTier } : {}),
    ...(sourceKind ? { sourceKind } : {}),
    ...(assigneeId ? { assigneeId } : {}),
    ...(milestoneId ? { milestoneId } : {}),
    ...(reporterId ? { reporterId } : {}),
    ...(estimate !== undefined ? { estimate } : {}),
    ...(timezone ? { timezone } : {}),
    ...parseTaskScheduleFields(raw, reportInvalid),
    ...(properties ? { properties } : {}),
    tags: readTaskTags(raw),
    completedAt: completedAt ?? null,
    canceledAt: canceledAt ?? null,
    trashedAt: trashedAt ?? null,
  };
}

function recordMalformedManifest(
  diagnostics: ImportManifestDiagnostic[],
  warnings: string[],
  manifestPath: typeof INKADE_TASKS_MANIFEST_PATH | typeof INKADE_RELATIONS_MANIFEST_PATH,
  code: "malformed_manifest" | "unsupported_version",
  message: string,
): void {
  recordImportDiagnostic(diagnostics, warnings, {
    manifestPath,
    severity: "error",
    code,
    entryPath: manifestPath,
    message,
  });
}

/** Parses optional `_inkade/tasks.json` emitted by Inkade local-vault backups. */
export function readInkadeTasksManifest(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedImportTasksBundle | null {
  const bytes = entries.find((entry) => entry.path === INKADE_TASKS_MANIFEST_PATH)?.bytes;
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch (err) {
    recordMalformedManifest(
      diagnostics,
      warnings,
      INKADE_TASKS_MANIFEST_PATH,
      "malformed_manifest",
      `Ignored malformed _inkade/tasks.json: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
  if (!isPlainRecord(parsed)) {
    recordMalformedManifest(
      diagnostics,
      warnings,
      INKADE_TASKS_MANIFEST_PATH,
      "malformed_manifest",
      "Ignored malformed _inkade/tasks.json: expected an object.",
    );
    return null;
  }
  if (parsed["version"] !== undefined && parsed["version"] !== EXPECTED_MANIFEST_VERSION) {
    recordMalformedManifest(
      diagnostics,
      warnings,
      INKADE_TASKS_MANIFEST_PATH,
      "unsupported_version",
      `Ignored unsupported _inkade/tasks.json version ${JSON.stringify(parsed["version"])}.`,
    );
    return null;
  }
  let rawProjects: unknown[] = [];
  if (Array.isArray(parsed["projects"])) rawProjects = parsed["projects"];
  let rawTasks: unknown[] = [];
  if (Array.isArray(parsed["tasks"])) rawTasks = parsed["tasks"];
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
}

function parseRelationEntry(
  raw: unknown,
  index: number,
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedImportRelationCandidate | null {
  const entryPath = `${INKADE_RELATIONS_MANIFEST_PATH}#links[${index}]`;
  const reportInvalid: InvalidEntryReporter = (message) =>
    reportInvalidEntry(diagnostics, warnings, INKADE_RELATIONS_MANIFEST_PATH, entryPath, message);
  if (!isPlainRecord(raw)) {
    reportInvalid(`Skipped invalid relation entry at index ${index} in _inkade/relations.json.`);
    return null;
  }
  const srcTypeParsed = openEntityTypeSchema.safeParse(raw["srcType"]);
  const dstTypeParsed = openEntityTypeSchema.safeParse(raw["dstType"]);
  const srcId = readNonEmptyString(raw, "srcId");
  const dstId = readNonEmptyString(raw, "dstId");
  const dstUnresolvedKey = readNonEmptyString(raw, "dstUnresolvedKey");
  const relParsed = entityLinkRelationKindSchema.safeParse(raw["relationKind"] ?? "relates_to");
  if (
    !srcTypeParsed.success ||
    !dstTypeParsed.success ||
    !srcId ||
    (!dstId && !dstUnresolvedKey) ||
    !relParsed.success
  ) {
    reportInvalid(`Skipped invalid relation entry at index ${index} in _inkade/relations.json.`);
    return null;
  }
  const anchorRaw = raw["anchor"];
  const anchorParsed = anchorRaw ? entityLinkAnchorSchema.safeParse(anchorRaw) : null;
  const label = readNonEmptyString(raw, "label");
  if (!anchorParsed?.success && label && label.length > 400) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Imported relation label at index ${index} exceeds maximum length of 400 characters.`,
    );
  }
  const anchor = anchorParsed?.success
    ? anchorParsed.data
    : label
      ? { anchorText: label }
      : undefined;
  const reanchorField = readPresentTrimmedString(raw, "reanchorStatus");
  const reanchorParsed = reanchorField.present
    ? entityLinkReanchorStatusSchema.safeParse(reanchorField.value)
    : null;
  if (reanchorField.present && !reanchorParsed?.success) {
    reportInvalid(`Ignored invalid relation reanchorStatus at index ${index} in _inkade/relations.json.`);
  }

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
    ...(reanchorParsed?.success ? { reanchorStatus: reanchorParsed.data } : {}),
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch (err) {
    recordMalformedManifest(
      diagnostics,
      warnings,
      INKADE_RELATIONS_MANIFEST_PATH,
      "malformed_manifest",
      `Ignored malformed _inkade/relations.json: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
  if (!isPlainRecord(parsed)) {
    recordMalformedManifest(
      diagnostics,
      warnings,
      INKADE_RELATIONS_MANIFEST_PATH,
      "malformed_manifest",
      "Ignored malformed _inkade/relations.json: expected an object.",
    );
    return null;
  }
  if (parsed["version"] !== undefined && parsed["version"] !== EXPECTED_MANIFEST_VERSION) {
    recordMalformedManifest(
      diagnostics,
      warnings,
      INKADE_RELATIONS_MANIFEST_PATH,
      "unsupported_version",
      `Ignored unsupported _inkade/relations.json version ${JSON.stringify(parsed["version"])}.`,
    );
    return null;
  }
  let rawLinks: unknown[] = [];
  if (Array.isArray(parsed["links"])) rawLinks = parsed["links"];
  const links: ParsedImportRelationCandidate[] = [];
  for (let i = 0; i < rawLinks.length; i += 1) {
    const candidate = parseRelationEntry(rawLinks[i], i, warnings, diagnostics);
    if (candidate) links.push(candidate);
  }
  const documentPathBySourceId = parseDocumentPathBySourceId(parsed["documentPathBySourceId"]);
  return { links, documentPathBySourceId };
}
