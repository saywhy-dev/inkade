import {
  DOCUMENT_KINDS, DOCUMENT_STATUSES, FILTER_RULE_OPERATORS, HUMAN_AGENT_ACTOR_TYPES,
  LIBRARY_SORT_FIELDS, LIBRARY_VIEW_MODES, OBJECT_CAPABILITIES, OBJECT_DEFAULT_LAYOUTS,
  PROJECT_STATUSES, SAVED_VIEW_DISPLAY_MODES, SAVED_VIEW_TARGETS, SORT_DIRECTIONS,
  TASK_PRIORITIES, TASK_RECURRENCE_MODES, TASK_SCHEDULE_SLOTS, TASK_SOURCE_KINDS,
  WORKFLOW_SCOPE_TYPES, WORKFLOW_STATE_CATEGORIES,
} from "../domain-constants-pure.ts";
import { ID_PREFIXES } from "../ids-pure.ts";
import {
  AGENDA_COLOR_MODES, AGENDA_SLOT_DENSITIES, AGENDA_VIEW_MODES, DAILY_VIEW_MODES,
  DEFAULT_HOME_VIEWS, INBOX_TABS, PERSONAL_PROMPT_BUILT_IN_KEYS,
  PERSONAL_PROMPT_TEMPLATE_MAX_COUNT, PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH,
  PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH, PRIMARY_NAV_ITEM_IDS, READER_FONT_FAMILIES,
  READER_FONT_SIZES, READER_MEASURES, READER_PAPER_MODES, SAVED_VIEW_BOARD_GROUPS,
  SAVED_VIEW_TASK_STATUS_FILTERS, SEND_MESSAGE_KEYS, SIDEBAR_BADGE_STYLES, SIDEBAR_MODES,
  SIDEBAR_SECTION_IDS, TASKS_BOARD_GROUP_BYS, TASKS_GROUP_FILTERS, TASKS_QUICK_ADD_PRESETS,
  TASKS_STATUS_FILTERS, TASKS_VIEW_MODES, THREADS_VIEW_MODES, UI_DENSITIES, WEEK_START_DAYS,
  WORKSPACE_CANVAS_WIDTHS,
} from "../preferences-pure.ts";
import { DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH } from "./budgets.ts";
import {
  AGENDA_WALL_CLOCK_RE, PROJECT_KEY_PREFIX_RE, PROJECT_SLUG_RE, arrayRule, attachmentIdArrayRule,
  batchOutlineNodeRefRule, boolRule, brandedIdRule, dailyDateRule, docSlugRule, entityRefRule,
  enumSetRule, highlightColorRule, intRule, isPositiveInt, isoDatetimeRule, jsonRecordRule,
  literalSetRule, normalizedTagRule, nullable, numRule, objectDataRule, objectRule,
  openEntityTypeRule, opt, optNull, orderKeyRule, outlineContentRule, outlineNoteRule,
  pdfRectRule, pred, pushRuleIssue, recordRule, safeSourceUrlRule, sha256Rule, spaceIconRule,
  strRule, taskRecurrenceRule, taskScheduleSpanRefine, unionRule,
  type FieldRule, type ObjectRuleSpec,
} from "./schemas-ops-rule-kit.ts";

// Non-exported mirror of object type icon allowlist whose canonical module imports Zod (parity locked in tests).
const OBJECT_TYPE_ICON_VALUES: ReadonlySet<string> = new Set([
  "archive", "bell", "bookmark", "box", "briefcase", "calendar", "check-square", "circle",
  "clipboard", "clock", "code", "compass", "database", "file-text", "flag", "folder", "globe",
  "hash", "image", "layers", "layout-grid", "lightbulb", "link", "list", "map", "music",
  "package", "paperclip", "pen", "search", "shield", "star", "table", "tag", "task", "user",
  "users", "video", "wrench", "zap",
]);
const LIBRARY_SORT_BY_VALUES: ReadonlySet<string> = new Set([...LIBRARY_SORT_FIELDS.values, "space"]);

const objectTypeBaseFields: Readonly<Record<string, FieldRule>> = {
  icon: optNull(enumSetRule(OBJECT_TYPE_ICON_VALUES, "object type icon")),
  description: opt(strRule({ max: 500, label: "description" })),
  capabilities: opt(arrayRule(literalSetRule(OBJECT_CAPABILITIES, "capability"), { max: OBJECT_CAPABILITIES.values.length })),
  defaultLayout: opt(literalSetRule(OBJECT_DEFAULT_LAYOUTS, "defaultLayout")),
  allowAgentWrite: opt(boolRule),
  expectedVersion: opt(pred(isPositiveInt, "expectedVersion must be a positive integer")),
};

const OBJECT_TYPE_PATCH_SPEC: ObjectRuleSpec = {
  strict: true,
  fields: {
    name: opt(strRule({ trim: true, min: 1, max: 80, label: "name" })),
    pluralName: opt(strRule({ trim: true, min: 1, max: 80, label: "pluralName" })),
    ...objectTypeBaseFields,
  },
};

const documentTriagePatchRule = objectRule({
  strict: true,
  fields: {
    archived: opt(boolRule),
    snoozedUntil: optNull(isoDatetimeRule),
    markedUnread: opt(boolRule),
    noteMarkdown: optNull(strRule({ max: 10_000, label: "noteMarkdown" })),
  },
});

const DOCUMENT_UPSERT_PAYLOAD_SPEC: ObjectRuleSpec = {
  strict: true,
  required: ["spaceId", "kind"],
  fields: {
    spaceId: brandedIdRule(ID_PREFIXES.space),
    kind: literalSetRule(DOCUMENT_KINDS, "document kind"),
    title: opt(strRule({ trim: true, max: 300, label: "title" })),
    icon: optNull(strRule({ trim: true, min: 1, max: 32, label: "icon" })),
    docStatus: optNull(literalSetRule(DOCUMENT_STATUSES, "docStatus")),
    slug: opt(docSlugRule),
    dailyDate: optNull(dailyDateRule),
    tags: opt(arrayRule(strRule({ trim: true, min: 1, label: "tag" }))),
    sourceUrl: opt(safeSourceUrlRule),
    sourceMeta: optNull(jsonRecordRule),
    properties: optNull(jsonRecordRule),
    pinned: opt(boolRule),
    referencedAttachmentIds: opt(attachmentIdArrayRule),
    contentMarkdown: opt(strRule({ max: DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH, reportTooBig: true, label: "contentMarkdown" })),
    contentBlobSha256: opt(sha256Rule),
  },
  refine: (payload, path, issues) => {
    const hasMarkdown = payload.contentMarkdown !== undefined;
    const hasBlob = payload.contentBlobSha256 !== undefined;
    if (hasMarkdown === hasBlob) {
      pushRuleIssue(
        issues,
        [...path, hasMarkdown ? "contentBlobSha256" : "contentMarkdown"],
        "Document upsert requires exactly one of contentMarkdown or contentBlobSha256",
      );
    }
  },
};

const DOCUMENT_META_PATCH_SPEC: ObjectRuleSpec = {
  strict: true,
  fields: {
    title: opt(strRule({ trim: true, max: 300, label: "title" })),
    icon: optNull(strRule({ trim: true, min: 1, max: 32, label: "icon" })),
    docStatus: optNull(literalSetRule(DOCUMENT_STATUSES, "docStatus")),
    slug: opt(docSlugRule),
    spaceId: opt(brandedIdRule(ID_PREFIXES.space)),
    pinned: opt(boolRule),
    sourceUrl: optNull(safeSourceUrlRule),
    sourceMeta: optNull(jsonRecordRule),
    addTags: opt(arrayRule(strRule({ trim: true, min: 1, max: 120, label: "tag" }), { max: 200 })),
    removeTags: opt(arrayRule(strRule({ trim: true, min: 1, max: 120, label: "tag" }), { max: 200 })),
    propertiesPatch: opt(jsonRecordRule),
    triagePatch: opt(documentTriagePatchRule),
    syncBacklinks: opt(boolRule),
  },
};

const openObjectCommonFields: Readonly<Record<string, FieldRule>> = {
  spaceId: optNull(brandedIdRule(ID_PREFIXES.space)),
  parentId: optNull(brandedIdRule(ID_PREFIXES.object)),
  summary: opt(strRule({ max: 4000, label: "summary" })),
  icon: optNull(strRule({ trim: true, min: 1, max: 64, label: "icon" })),
  coverBlobId: optNull(brandedIdRule(ID_PREFIXES.attachment)),
  data: opt(objectDataRule),
};

export const OPEN_OBJECT_UPSERT_SPEC: ObjectRuleSpec = {
  strict: true,
  required: ["title"],
  fields: { ...openObjectCommonFields, title: strRule({ trim: true, min: 1, max: 500, label: "title" }) },
};

export const OPEN_OBJECT_PATCH_SPEC: ObjectRuleSpec = {
  strict: true,
  fields: {
    ...openObjectCommonFields,
    title: opt(strRule({ trim: true, min: 1, max: 500, label: "title" })),
    expectedVersion: opt(pred(isPositiveInt, "expectedVersion must be a positive integer")),
  },
};

const spaceUpsertRule = unionRule(
  [
    objectRule({
      strict: true,
      required: ["name"],
      fields: {
        parentId: optNull(brandedIdRule(ID_PREFIXES.space)),
        name: strRule({ trim: true, min: 1, max: 120, label: "name" }),
        slug: opt(strRule({ trim: true, min: 1, max: 120, label: "slug" })),
        icon: opt(spaceIconRule),
        color: opt(strRule({ trim: true, min: 1, max: 32, label: "color" })),
        defaultKind: opt(literalSetRule(DOCUMENT_KINDS, "defaultKind")),
        guidanceDocId: optNull(brandedIdRule(ID_PREFIXES.document)),
        sortOrder: opt(intRule()),
      },
    }),
    objectRule({
      strict: true,
      fields: {
        parentId: optNull(brandedIdRule(ID_PREFIXES.space)),
        name: opt(strRule({ trim: true, min: 1, max: 120, label: "name" })),
        slug: opt(strRule({ trim: true, min: 1, max: 120, label: "slug" })),
        icon: optNull(spaceIconRule),
        color: optNull(strRule({ trim: true, min: 1, max: 32, label: "color" })),
        defaultKind: optNull(literalSetRule(DOCUMENT_KINDS, "defaultKind")),
        guidanceDocId: optNull(brandedIdRule(ID_PREFIXES.document)),
        sortOrder: opt(intRule()),
      },
    }),
  ],
  "Invalid space upsert payload",
);

const workflowScopeIdRule = unionRule(
  [brandedIdRule(ID_PREFIXES.space), brandedIdRule(ID_PREFIXES.project)],
  "scopeId must be a valid spc_ or prj_ ID",
);

const workflowStateUpsertRule = unionRule(
  [
    objectRule({
      strict: true,
      required: ["name", "category"],
      fields: {
        scopeType: opt(literalSetRule(WORKFLOW_SCOPE_TYPES, "scopeType")),
        scopeId: optNull(workflowScopeIdRule),
        name: strRule({ trim: true, min: 1, max: 80, label: "name" }),
        category: literalSetRule(WORKFLOW_STATE_CATEGORIES, "category"),
        color: opt(strRule({ trim: true, min: 1, max: 32, label: "color" })),
        position: opt(intRule(0, 10_000)),
        isDefault: opt(boolRule),
      },
      refine: (obj, path, issues) => {
        const scopeType = obj.scopeType === undefined ? WORKFLOW_SCOPE_TYPES.byKey.Workspace : obj.scopeType;
        const scopeId = typeof obj.scopeId === "string" ? obj.scopeId.trim() : obj.scopeId;
        if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace && scopeId != null) {
          pushRuleIssue(issues, [...path, "scopeId"], "scopeId must be null or omitted when scopeType is 'workspace'");
        } else if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && (typeof scopeId !== "string" || !scopeId.startsWith("spc_"))) {
          pushRuleIssue(issues, [...path, "scopeId"], "scopeId must be a valid spc_* ID when scopeType is 'space'");
        } else if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && (typeof scopeId !== "string" || !scopeId.startsWith("prj_"))) {
          pushRuleIssue(issues, [...path, "scopeId"], "scopeId must be a valid prj_* ID when scopeType is 'project'");
        }
      },
    }),
    objectRule({
      strict: true,
      fields: {
        name: opt(strRule({ trim: true, min: 1, max: 80, label: "name" })),
        category: opt(literalSetRule(WORKFLOW_STATE_CATEGORIES, "category")),
        color: opt(strRule({ trim: true, min: 1, max: 32, label: "color" })),
        position: opt(intRule(0, 10_000)),
        isDefault: opt(boolRule),
      },
    }),
  ],
  "Invalid workflow_state upsert payload",
);

const projectCommonFields: Readonly<Record<string, FieldRule>> = {
  slug: opt(strRule({ trim: true, caseTransform: "lower", min: 1, max: 120, regex: PROJECT_SLUG_RE, label: "slug" })),
  summary: opt(strRule({ trim: true, max: 4000, label: "summary" })),
  icon: optNull(spaceIconRule),
  color: opt(strRule({ trim: true, min: 1, max: 32, label: "color" })),
  status: opt(literalSetRule(PROJECT_STATUSES, "project status")),
  leadId: optNull(strRule({ trim: true, min: 1, max: 128, label: "leadId" })),
  descriptionDocId: optNull(brandedIdRule(ID_PREFIXES.document)),
  guidanceDocId: optNull(brandedIdRule(ID_PREFIXES.document)),
  startDate: optNull(dailyDateRule),
  targetDate: optNull(dailyDateRule),
  properties: optNull(jsonRecordRule),
  sortOrder: opt(intRule()),
};

const PROJECT_UPSERT_SPEC: ObjectRuleSpec = {
  strict: true,
  required: ["spaceId", "name"],
  fields: {
    ...projectCommonFields,
    spaceId: brandedIdRule(ID_PREFIXES.space),
    keyPrefix: opt(strRule({ trim: true, caseTransform: "upper", regex: PROJECT_KEY_PREFIX_RE, label: "keyPrefix" })),
    name: strRule({ trim: true, min: 1, max: 160, label: "name" }),
  },
};

const PROJECT_PATCH_SPEC: ObjectRuleSpec = {
  strict: true,
  fields: {
    ...projectCommonFields,
    spaceId: opt(brandedIdRule(ID_PREFIXES.space)),
    name: opt(strRule({ trim: true, min: 1, max: 160, label: "name" })),
    archived: opt(boolRule),
    expectedVersion: opt(pred(isPositiveInt, "expectedVersion must be a positive integer")),
  },
};

const milestoneUpsertRule = unionRule(
  [
    objectRule({
      strict: true,
      required: ["projectId", "name"],
      fields: {
        projectId: brandedIdRule(ID_PREFIXES.project),
        name: strRule({ trim: true, min: 1, max: 160, label: "name" }),
        description: opt(strRule({ trim: true, max: 4000, label: "description" })),
        targetDate: optNull(dailyDateRule),
        sortOrder: opt(intRule()),
      },
    }),
    objectRule({
      strict: true,
      required: ["projectId"],
      fields: {
        projectId: brandedIdRule(ID_PREFIXES.project),
        name: opt(strRule({ trim: true, min: 1, max: 160, label: "name" })),
        description: opt(strRule({ trim: true, max: 4000, label: "description" })),
        targetDate: optNull(dailyDateRule),
        sortOrder: opt(intRule()),
        completed: opt(boolRule),
        expectedVersion: opt(pred(isPositiveInt, "expectedVersion must be a positive integer")),
      },
    }),
  ],
  "Invalid project_milestone upsert payload",
);

const taskSharedFields: Readonly<Record<string, FieldRule>> = {
  projectId: optNull(brandedIdRule(ID_PREFIXES.project)),
  milestoneId: optNull(brandedIdRule(ID_PREFIXES.projectMilestone)),
  parentTaskId: optNull(brandedIdRule(ID_PREFIXES.task)),
  orderKey: opt(orderKeyRule),
  descriptionMarkdown: opt(strRule({ max: 200_000, label: "descriptionMarkdown" })),
  statusId: opt(brandedIdRule(ID_PREFIXES.workflowState)),
  priority: opt(literalSetRule(TASK_PRIORITIES, "priority")),
  assigneeId: optNull(strRule({ trim: true, min: 1, max: 128, label: "assigneeId" })),
  estimate: optNull(numRule(0, 10_000)),
  scheduledDate: optNull(dailyDateRule),
  scheduledEndDate: optNull(dailyDateRule),
  scheduledSlot: optNull(literalSetRule(TASK_SCHEDULE_SLOTS, "scheduledSlot")),
  scheduledStartMin: optNull(intRule(0, 1439)),
  durationMin: optNull(intRule(1, 1440)),
  dueDate: optNull(dailyDateRule),
  dueTimeMin: optNull(intRule(0, 1439)),
  timezone: opt(strRule({ trim: true, min: 1, max: 80, label: "timezone" })),
  recurrenceRule: optNull(taskRecurrenceRule),
  recurrenceMode: opt(literalSetRule(TASK_RECURRENCE_MODES, "recurrenceMode")),
  properties: optNull(jsonRecordRule),
  tags: opt(arrayRule(strRule({ trim: true, min: 1, max: 120, label: "tag" }), { max: 100 })),
};

const TASK_UPSERT_SPEC: ObjectRuleSpec = {
  strict: true,
  required: ["spaceId", "title"],
  fields: {
    ...taskSharedFields,
    spaceId: brandedIdRule(ID_PREFIXES.space),
    title: strRule({ trim: true, min: 1, max: 1000, label: "title" }),
    sourceKind: opt(literalSetRule(TASK_SOURCE_KINDS, "sourceKind")),
    parseQuickSyntax: opt(boolRule),
    referenceDate: opt(dailyDateRule),
  },
  refine: taskScheduleSpanRefine,
};

const TASK_PATCH_SPEC: ObjectRuleSpec = {
  strict: true,
  fields: {
    ...taskSharedFields,
    spaceId: opt(brandedIdRule(ID_PREFIXES.space)),
    title: opt(strRule({ trim: true, min: 1, max: 1000, label: "title" })),
    completed: opt(boolRule),
    canceled: opt(boolRule),
    trashed: opt(boolRule),
    expectedVersion: opt(pred(isPositiveInt, "expectedVersion must be a positive integer")),
  },
  refine: taskScheduleSpanRefine,
};

const templateUpsertRule = unionRule(
  [
    objectRule({
      strict: true,
      required: ["name", "kind"],
      fields: {
        name: strRule({ trim: true, min: 1, max: 120, label: "name" }),
        kind: literalSetRule(DOCUMENT_KINDS, "document kind"),
        description: opt(strRule({ trim: true, max: 500, label: "description" })),
        contentMarkdown: opt(strRule({ label: "contentMarkdown" })),
        isDefaultDaily: opt(boolRule),
      },
    }),
    objectRule({
      strict: true,
      fields: {
        name: opt(strRule({ trim: true, min: 1, max: 120, label: "name" })),
        kind: opt(literalSetRule(DOCUMENT_KINDS, "document kind")),
        description: opt(strRule({ trim: true, max: 500, label: "description" })),
        contentMarkdown: opt(strRule({ label: "contentMarkdown" })),
        isDefaultDaily: opt(boolRule),
      },
    }),
  ],
  "Invalid document_template upsert payload",
);

const canonicalFilterRule = objectRule({
  strict: false,
  required: ["dimId", "operator", "values"],
  fields: {
    dimId: strRule({ min: 1, max: 64, label: "dimId" }),
    operator: literalSetRule(FILTER_RULE_OPERATORS, "filter operator"),
    values: arrayRule(strRule({ min: 1, max: 200, label: "filter value" }), { min: 1, max: 50 }),
  },
});

const savedViewTaskFilterRule = objectRule({
  strict: false,
  fields: {
    viewMode: opt(literalSetRule(TASKS_VIEW_MODES, "viewMode")),
    boardGroup: opt(literalSetRule(SAVED_VIEW_BOARD_GROUPS, "boardGroup")),
    group: opt(literalSetRule(TASKS_GROUP_FILTERS, "group")),
    status: opt(literalSetRule(SAVED_VIEW_TASK_STATUS_FILTERS, "status")),
    statusId: opt(brandedIdRule(ID_PREFIXES.workflowState)),
    priority: opt(literalSetRule(TASK_PRIORITIES, "priority")),
    projectId: opt(brandedIdRule(ID_PREFIXES.project)),
    spaceId: opt(brandedIdRule(ID_PREFIXES.space)),
    tag: opt(strRule({ min: 1, label: "tag" })),
    query: opt(strRule({ label: "query" })),
    rules: opt(arrayRule(canonicalFilterRule, { max: 20 })),
  },
});

const savedViewFilterRule = objectRule({
  strict: false,
  fields: {
    target: opt(literalSetRule(SAVED_VIEW_TARGETS, "target")),
    targetEntityType: opt(openEntityTypeRule),
    spaceId: opt(brandedIdRule(ID_PREFIXES.space)),
    projectId: opt(brandedIdRule(ID_PREFIXES.project)),
    kind: opt(literalSetRule(DOCUMENT_KINDS, "kind")),
    tag: opt(strRule({ min: 1, label: "tag" })),
    pinnedOnly: opt(boolRule),
    unreadOnly: opt(boolRule),
    query: opt(strRule({ label: "query" })),
    viewMode: opt(literalSetRule(LIBRARY_VIEW_MODES, "viewMode")),
    sortBy: opt(literalSetRule(LIBRARY_SORT_FIELDS, "sortBy")),
    sortDir: opt(literalSetRule(SORT_DIRECTIONS, "sortDir")),
    propertyFilter: opt(jsonRecordRule),
    rules: opt(arrayRule(canonicalFilterRule, { max: 20 })),
    taskFilter: opt(savedViewTaskFilterRule),
  },
});

const savedViewSortRule = objectRule({
  strict: false,
  required: ["field"],
  fields: {
    field: strRule({ trim: true, min: 1, max: 64, label: "field" }),
    dir: opt(literalSetRule(SORT_DIRECTIONS, "dir")),
  },
});

const columnWidthsRule = recordRule(
  strRule({ trim: true, min: 1, max: 64, label: "column key" }),
  intRule(48, 960),
);

const savedViewCommonFields: Readonly<Record<string, FieldRule>> = {
  targetEntityType: opt(openEntityTypeRule),
  filter: opt(savedViewFilterRule),
  displayMode: opt(literalSetRule(SAVED_VIEW_DISPLAY_MODES, "displayMode")),
  groupByField: optNull(strRule({ trim: true, min: 1, max: 64, label: "groupByField" })),
  visibleColumns: optNull(arrayRule(strRule({ trim: true, min: 1, max: 64, label: "column" }), { max: 60 })),
  columnWidths: optNull(columnWidthsRule),
  sortRules: optNull(arrayRule(savedViewSortRule, { max: 5 })),
  sortOrder: opt(intRule()),
};

const savedViewUpsertRule = unionRule(
  [
    objectRule({
      strict: true,
      required: ["name"],
      fields: {
        ...savedViewCommonFields,
        name: strRule({ trim: true, min: 1, max: 120, label: "name" }),
        icon: opt(strRule({ trim: true, min: 1, max: 64, label: "icon" })),
        color: opt(strRule({ trim: true, min: 1, max: 32, label: "color" })),
      },
    }),
    objectRule({
      strict: true,
      fields: {
        ...savedViewCommonFields,
        name: opt(strRule({ trim: true, min: 1, max: 120, label: "name" })),
        icon: optNull(strRule({ trim: true, min: 1, max: 64, label: "icon" })),
        color: optNull(strRule({ trim: true, min: 1, max: 32, label: "color" })),
      },
    }),
  ],
  "Invalid saved_view upsert payload",
);

const WORKSPACE_TAG_UPSERT_SPEC: ObjectRuleSpec = {
  strict: true,
  fields: {
    displayName: opt(strRule({ trim: true, min: 1, max: 120, label: "displayName" })),
    color: optNull(strRule({ trim: true, min: 1, max: 32, label: "color" })),
    icon: optNull(strRule({ trim: true, min: 1, max: 32, label: "icon" })),
    description: opt(strRule({ max: 1000, label: "description" })),
    renameTo: opt(normalizedTagRule),
    mergeInto: opt(normalizedTagRule),
  },
};

const documentAssetUpsertRule = unionRule(
  [
    objectRule({
      strict: true,
      required: ["page", "rects", "quote", "annotationId", "documentId"],
      fields: {
        page: intRule(1, 10_000),
        rects: arrayRule(pdfRectRule, { min: 1, max: 50 }),
        quote: strRule({ trim: true, min: 1, max: 8000, label: "quote" }),
        color: opt(highlightColorRule),
        createCompanionNode: opt(boolRule),
        parentNodeId: optNull(brandedIdRule(ID_PREFIXES.outlineNode)),
        annotationId: brandedIdRule(ID_PREFIXES.pdfAnnotation),
        documentId: brandedIdRule(ID_PREFIXES.document),
        noteNodeId: optNull(brandedIdRule(ID_PREFIXES.outlineNode)),
      },
    }),
    objectRule({
      strict: true,
      required: ["annotationId", "documentId"],
      fields: {
        color: opt(highlightColorRule),
        quote: opt(strRule({ trim: true, min: 1, max: 8000, label: "quote" })),
        noteNodeId: optNull(brandedIdRule(ID_PREFIXES.outlineNode)),
        annotationId: brandedIdRule(ID_PREFIXES.pdfAnnotation),
        documentId: brandedIdRule(ID_PREFIXES.document),
      },
    }),
  ],
  "Invalid document_asset upsert payload",
);

export const UPSERT_PAYLOAD_RULES: Readonly<Record<string, FieldRule>> = {
  object_type: objectRule(OBJECT_TYPE_PATCH_SPEC),
  space: spaceUpsertRule,
  workflow_state: workflowStateUpsertRule,
  project: objectRule(PROJECT_UPSERT_SPEC),
  project_milestone: milestoneUpsertRule,
  document: objectRule(DOCUMENT_UPSERT_PAYLOAD_SPEC),
  task: objectRule(TASK_UPSERT_SPEC),
  document_template: templateUpsertRule,
  saved_view: savedViewUpsertRule,
  workspace_tag: objectRule(WORKSPACE_TAG_UPSERT_SPEC),
  document_asset: documentAssetUpsertRule,
};

const userPreferencesPatchSpec: ObjectRuleSpec = {
  strict: true,
  fields: {
    tasks: opt(objectRule({
      strict: false,
      fields: {
        viewMode: opt(literalSetRule(TASKS_VIEW_MODES, "viewMode")),
        boardGroupBy: opt(literalSetRule(TASKS_BOARD_GROUP_BYS, "boardGroupBy")),
        groupFilter: opt(literalSetRule(TASKS_GROUP_FILTERS, "groupFilter")),
        statusFilter: opt(literalSetRule(TASKS_STATUS_FILTERS, "statusFilter")),
        quickAddPreset: opt(literalSetRule(TASKS_QUICK_ADD_PRESETS, "quickAddPreset")),
        showCompletedInAll: opt(boolRule),
        showCardDetails: opt(boolRule),
      },
    })),
    daily: opt(objectRule({
      strict: false,
      fields: {
        viewMode: opt(literalSetRule(DAILY_VIEW_MODES, "viewMode")),
        focusRailOpen: opt(boolRule),
      },
    })),
    agenda: opt(objectRule({
      strict: false,
      fields: {
        defaultView: opt(literalSetRule(AGENDA_VIEW_MODES, "defaultView")),
        workHoursStart: opt(strRule({ trim: true, regex: AGENDA_WALL_CLOCK_RE, label: "workHoursStart" })),
        workHoursEnd: opt(strRule({ trim: true, regex: AGENDA_WALL_CLOCK_RE, label: "workHoursEnd" })),
        slotDensity: opt(literalSetRule(AGENDA_SLOT_DENSITIES, "slotDensity")),
        colorMode: opt(literalSetRule(AGENDA_COLOR_MODES, "colorMode")),
        showWeekends: opt(boolRule),
        secondaryTimezone: optNull(strRule({ trim: true, min: 1, max: 64, label: "secondaryTimezone" })),
        sidebarCollapsed: opt(boolRule),
        showCompleted: opt(boolRule),
      },
    })),
    library: opt(objectRule({
      strict: false,
      fields: {
        viewMode: opt(literalSetRule(LIBRARY_VIEW_MODES, "viewMode")),
        sortBy: opt(enumSetRule(LIBRARY_SORT_BY_VALUES, "sortBy")),
        sortDir: opt(literalSetRule(SORT_DIRECTIONS, "sortDir")),
        displayOptions: opt(objectRule({
          strict: false,
          fields: {
            showExcerpt: opt(boolRule),
            showTags: opt(boolRule),
            showAdeBadge: opt(boolRule),
            showProperties: opt(boolRule),
            showEmptyDailies: opt(boolRule),
            showSplitPreview: opt(boolRule),
            density: opt(literalSetRule(UI_DENSITIES, "density")),
          },
        })),
      },
    })),
    threads: opt(objectRule({
      strict: false,
      fields: {
        viewMode: opt(literalSetRule(THREADS_VIEW_MODES, "viewMode")),
        hostFilter: opt(strRule({ trim: true, min: 1, max: 64, label: "hostFilter" })),
      },
    })),
    inbox: opt(objectRule({
      strict: false,
      fields: { defaultTab: opt(literalSetRule(INBOX_TABS, "defaultTab")) },
    })),
    layout: opt(objectRule({
      strict: false,
      fields: {
        workspaceCanvasWidth: opt(literalSetRule(WORKSPACE_CANVAS_WIDTHS, "workspaceCanvasWidth")),
        sidebarMode: opt(literalSetRule(SIDEBAR_MODES, "sidebarMode")),
        showFormatBar: opt(boolRule),
        enableWorkspaceTabs: opt(boolRule),
        defaultHomeView: opt(literalSetRule(DEFAULT_HOME_VIEWS, "defaultHomeView")),
        sendMessageKey: opt(literalSetRule(SEND_MESSAGE_KEYS, "sendMessageKey")),
        weekStartDay: opt(literalSetRule(WEEK_START_DAYS, "weekStartDay")),
        showAiShortcuts: opt(boolRule),
      },
    })),
    reader: opt(objectRule({
      strict: false,
      fields: {
        fontFamily: opt(literalSetRule(READER_FONT_FAMILIES, "fontFamily")),
        fontSize: opt(literalSetRule(READER_FONT_SIZES, "fontSize")),
        measure: opt(literalSetRule(READER_MEASURES, "measure")),
        paper: opt(literalSetRule(READER_PAPER_MODES, "paper")),
      },
    })),
    sidebar: opt(objectRule({
      strict: false,
      fields: {
        primaryNavOrder: opt(arrayRule(literalSetRule(PRIMARY_NAV_ITEM_IDS, "primaryNavItemId"), { max: PRIMARY_NAV_ITEM_IDS.values.length })),
        hiddenPrimaryNav: opt(arrayRule(literalSetRule(PRIMARY_NAV_ITEM_IDS, "primaryNavItemId"), { max: PRIMARY_NAV_ITEM_IDS.values.length - 1 })),
        badgedPrimaryNav: opt(arrayRule(literalSetRule(PRIMARY_NAV_ITEM_IDS, "primaryNavItemId"), { max: PRIMARY_NAV_ITEM_IDS.values.length })),
        collapsedSections: opt(arrayRule(literalSetRule(SIDEBAR_SECTION_IDS, "sidebarSectionId"), { max: SIDEBAR_SECTION_IDS.values.length })),
        badgeStyle: opt(literalSetRule(SIDEBAR_BADGE_STYLES, "badgeStyle")),
      },
    })),
    appearance: opt(objectRule({ strict: false, fields: {} })),
    personalPrompts: opt(objectRule({
      strict: false,
      fields: {
        templates: opt(arrayRule(objectRule({
          strict: false,
          required: ["id", "title", "prompt"],
          fields: {
            id: strRule({ trim: true, min: 1, max: 64, label: "id" }),
            title: strRule({ trim: true, min: 1, max: PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH, label: "title" }),
            prompt: strRule({ trim: true, min: 1, max: PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH, label: "prompt" }),
            builtInKey: opt(literalSetRule(PERSONAL_PROMPT_BUILT_IN_KEYS, "builtInKey")),
          },
        }), { max: PERSONAL_PROMPT_TEMPLATE_MAX_COUNT })),
      },
    })),
  },
};

export const PATCH_PAYLOAD_RULES: Readonly<Record<string, FieldRule>> = {
  document: objectRule(DOCUMENT_META_PATCH_SPEC),
  task: objectRule(TASK_PATCH_SPEC),
  project: objectRule(PROJECT_PATCH_SPEC),
  user_preferences: objectRule(userPreferencesPatchSpec),
  object_type: objectRule(OBJECT_TYPE_PATCH_SPEC),
};

// --- Outline batch & daily.append specs (field order mirrors Zod schemas) ---

const outlineNodeBaselineFieldsRule = objectRule({
  strict: false,
  fields: {
    contentMarkdown: opt(outlineContentRule),
    noteMarkdown: optNull(outlineNoteRule),
    checked: optNull(boolRule),
    collapsed: opt(boolRule),
    embeddedEntity: optNull(entityRefRule),
    mirrorOfNodeId: optNull(batchOutlineNodeRefRule),
    rolledOverToDocId: optNull(brandedIdRule(ID_PREFIXES.document)),
  },
});

const outlineBaselineEnvelopeFields: Readonly<Record<string, FieldRule>> = {
  baseFields: opt(outlineNodeBaselineFieldsRule),
  baseUpdatedAt: opt(strRule({ label: "baseUpdatedAt" })),
  baseDeletedAt: optNull(strRule({ label: "baseDeletedAt" })),
};

// Non-strict to match `types/outline.ts` (`outlineBatch*OpSchema` uses `z.object(...)`).
export const OUTLINE_BATCH_ITEM_SPECS: Readonly<Record<string, ObjectRuleSpec>> = {
  create: {
    strict: false,
    required: ["op", "contentMarkdown"],
    fields: {
      contentMarkdown: outlineContentRule,
      noteMarkdown: opt(outlineNoteRule),
      checked: optNull(boolRule),
      collapsed: opt(boolRule),
      authorId: optNull(strRule({ min: 1, label: "authorId" })),
      sourceBindingId: optNull(brandedIdRule(ID_PREFIXES.threadBinding)),
      embeddedEntity: optNull(entityRefRule),
      orderKey: opt(orderKeyRule),
      op: pred((v) => v === "create", "Expected create"),
      tempId: opt(strRule({ min: 1, label: "tempId" })),
      documentId: opt(brandedIdRule(ID_PREFIXES.document)),
      parentNodeId: optNull(batchOutlineNodeRefRule),
      afterNodeId: optNull(batchOutlineNodeRefRule),
      beforeNodeId: optNull(batchOutlineNodeRefRule),
      authorType: opt(literalSetRule(HUMAN_AGENT_ACTOR_TYPES, "authorType")),
      mirrorOfNodeId: optNull(batchOutlineNodeRefRule),
      id: opt(brandedIdRule(ID_PREFIXES.outlineNode)),
      explicitOrderKey: opt(orderKeyRule),
    },
  },
  update: {
    strict: false,
    required: ["op", "nodeId"],
    fields: {
      // Check markdown bounds before `nodeId`, matching `outlineBatchUpdateOpSchema` shape order.
      contentMarkdown: opt(outlineContentRule),
      noteMarkdown: opt(outlineNoteRule),
      checked: optNull(boolRule),
      collapsed: opt(boolRule),
      sourceBindingId: optNull(brandedIdRule(ID_PREFIXES.threadBinding)),
      rolledOverToDocId: optNull(brandedIdRule(ID_PREFIXES.document)),
      embeddedEntity: optNull(entityRefRule),
      op: pred((v) => v === "update", "Expected update"),
      nodeId: brandedIdRule(ID_PREFIXES.outlineNode),
      documentId: opt(brandedIdRule(ID_PREFIXES.document)),
      mirrorOfNodeId: optNull(batchOutlineNodeRefRule),
      ...outlineBaselineEnvelopeFields,
    },
  },
  move: {
    strict: false,
    required: ["op", "nodeId", "parentNodeId"],
    fields: {
      orderKey: opt(orderKeyRule),
      op: pred((v) => v === "move", "Expected move"),
      nodeId: brandedIdRule(ID_PREFIXES.outlineNode),
      documentId: opt(brandedIdRule(ID_PREFIXES.document)),
      parentNodeId: nullable(batchOutlineNodeRefRule),
      afterNodeId: optNull(batchOutlineNodeRefRule),
      beforeNodeId: optNull(batchOutlineNodeRefRule),
      explicitOrderKey: opt(orderKeyRule),
    },
  },
  delete: {
    strict: false,
    required: ["op", "nodeId"],
    fields: {
      op: pred((v) => v === "delete", "Expected delete"),
      nodeId: brandedIdRule(ID_PREFIXES.outlineNode),
      documentId: opt(brandedIdRule(ID_PREFIXES.document)),
      ...outlineBaselineEnvelopeFields,
    },
  },
};

export const DAILY_APPEND_INPUT_SPEC: ObjectRuleSpec = {
  strict: true,
  required: ["contentMarkdown"],
  fields: {
    contentMarkdown: outlineContentRule,
    noteMarkdown: opt(outlineNoteRule),
    checked: optNull(boolRule),
    collapsed: opt(boolRule),
    parentNodeId: optNull(brandedIdRule(ID_PREFIXES.outlineNode)),
    orderKey: opt(orderKeyRule),
    embeddedEntity: optNull(entityRefRule),
  },
};
