import { sql } from "drizzle-orm";
import {
  sqliteTable,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  CONTENT_TRUST_TIERS,
  FOCUS_SESSION_MODES,
  PROJECT_STATUSES,
  TASK_ASSIGNMENT_RELEASE_REASONS,
  TASK_PRIORITIES,
  TASK_RECURRENCE_MODES,
  TASK_REMINDER_CHANNELS,
  TASK_SCHEDULE_SLOTS,
  TASK_SOURCE_KINDS,
  WORKFLOW_SCOPE_TYPES,
  WORKFLOW_STATE_CATEGORIES,
} from "@inkade/core";
import { workspaces } from "./workspace-auth.ts";
import { documents, objects, spaces } from "./documents.ts";
import { adeThreadBindings } from "./agent-collab.ts";

export const workflowStates = sqliteTable(
  "workflow_states",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scopeType: text("scope_type", { enum: WORKFLOW_SCOPE_TYPES.values }).notNull().default("workspace"),
    scopeId: text("scope_id"),
    name: text("name").notNull(),
    category: text("category", { enum: WORKFLOW_STATE_CATEGORIES.values }).notNull(),
    color: text("color").notNull().default("slate"),
    position: integer("position").notNull().default(0),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("chk_workflow_states_is_default", sql`is_default IN (0, 1)`),
    check(
      "chk_workflow_states_scope",
      sql`(scope_type = 'workspace' AND scope_id IS NULL) OR (scope_type IN ('space', 'project') AND scope_id IS NOT NULL)`,
    ),
    uniqueIndex("idx_ws_default")
      .on(table.workspaceId, table.scopeType, sql`coalesce(${table.scopeId}, '')`)
      .where(sql`is_default = 1`),
    uniqueIndex("idx_ws_name").on(
      table.workspaceId,
      table.scopeType,
      sql`coalesce(${table.scopeId}, '')`,
      table.name,
    ),
    uniqueIndex("idx_ws_pos").on(
      table.workspaceId,
      table.scopeType,
      sql`coalesce(${table.scopeId}, '')`,
      table.position,
    ),
  ],
);

export const taskSequenceCounters = sqliteTable(
  "task_sequence_counters",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scopeKey: text("scope_key").notNull(),
    nextSeq: integer("next_seq").notNull().default(1),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.scopeKey] })],
);

export const projects = sqliteTable(
  "projects",
  {
    id: text("id")
      .primaryKey()
      .references(() => objects.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    name: text("name").notNull(),
    summary: text("summary").notNull().default(""),
    icon: text("icon"),
    color: text("color").notNull().default("indigo"),
    status: text("status", { enum: PROJECT_STATUSES.values }).notNull().default("planned"),
    leadId: text("lead_id"),
    descriptionDocId: text("description_doc_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    guidanceDocId: text("guidance_doc_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    startDate: text("start_date"),
    targetDate: text("target_date"),
    propertiesJson: text("properties_json"),
    sortOrder: integer("sort_order").notNull().default(0),
    version: integer("version").notNull().default(1),
    archivedAt: text("archived_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_projects_ws_slug").on(table.workspaceId, table.slug),
    uniqueIndex("idx_projects_ws_prefix").on(table.workspaceId, table.keyPrefix),
    index("idx_projects_ws_space").on(
      table.workspaceId,
      table.spaceId,
      table.archivedAt,
      table.sortOrder,
    ),
  ],
);

export const projectMilestones = sqliteTable(
  "project_milestones",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    targetDate: text("target_date"),
    sortOrder: integer("sort_order").notNull().default(0),
    completedAt: text("completed_at"),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_project_milestones_ws_proj").on(table.workspaceId, table.projectId, table.sortOrder),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id")
      .primaryKey()
      .references(() => objects.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "restrict" }),
    milestoneId: text("milestone_id").references(() => projectMilestones.id, {
      onDelete: "set null",
    }),
    parentTaskId: text("parent_task_id"),
    treeDepth: integer("tree_depth").notNull().default(0),
    sequenceNumber: integer("sequence_number"),
    taskKey: text("task_key"),
    orderKey: text("order_key").notNull(),
    title: text("title").notNull(),
    descriptionMarkdown: text("description_markdown").notNull().default(""),
    descriptionText: text("description_text").notNull().default(""),
    statusId: text("status_id")
      .notNull()
      .references(() => workflowStates.id, { onDelete: "restrict" }),
    cancelRevertStatusId: text("cancel_revert_status_id").references(() => workflowStates.id, {
      onDelete: "set null",
    }),
    priority: text("priority", { enum: TASK_PRIORITIES.values }).notNull().default("none"),
    assigneeId: text("assignee_id"),
    delegatedBindingId: text("delegated_binding_id").references(() => adeThreadBindings.id, {
      onDelete: "restrict",
    }),
    reporterId: text("reporter_id"),
    estimate: real("estimate"),
    scheduledDate: text("scheduled_date"),
    scheduledEndDate: text("scheduled_end_date"),
    scheduledSlot: text("scheduled_slot", { enum: TASK_SCHEDULE_SLOTS.values }),
    scheduledStartMin: integer("scheduled_start_min"),
    durationMin: integer("duration_min"),
    dueDate: text("due_date"),
    dueTimeMin: integer("due_time_min"),
    timezone: text("timezone").notNull().default("UTC"),
    recurrenceRule: text("recurrence_rule"),
    recurrenceMode: text("recurrence_mode", { enum: TASK_RECURRENCE_MODES.values })
      .notNull()
      .default("schedule"),
    spawnedNextTaskId: text("spawned_next_task_id"),
    sourceKind: text("source_kind", { enum: TASK_SOURCE_KINDS.values }).notNull().default("native"),
    trustTier: text("trust_tier", { enum: CONTENT_TRUST_TIERS.values })
      .notNull()
      .default("owner_authored"),
    propertiesJson: text("properties_json"),
    version: integer("version").notNull().default(1),
    completedAt: text("completed_at"),
    canceledAt: text("canceled_at"),
    trashedAt: text("trashed_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_tasks_parent_task_id",
      columns: [table.parentTaskId],
      foreignColumns: [table.id],
    }).onDelete("restrict"),
    check("chk_tasks_no_self_parent", sql`parent_task_id IS NULL OR parent_task_id <> id`),
    check("chk_tasks_tree_depth", sql`tree_depth >= 0 AND tree_depth <= 64`),
    check(
      "chk_tasks_trust_tier",
      sql`trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input')`,
    ),
    uniqueIndex("idx_tasks_ws_seq")
      .on(table.workspaceId, table.sequenceNumber)
      .where(sql`sequence_number IS NOT NULL`),
    uniqueIndex("idx_tasks_ws_key")
      .on(table.workspaceId, table.taskKey)
      .where(sql`task_key IS NOT NULL`),
    index("idx_tasks_ws_space_status").on(
      table.workspaceId,
      table.spaceId,
      table.trashedAt,
      table.statusId,
      table.orderKey,
    ),
    index("idx_tasks_ws_project").on(
      table.workspaceId,
      table.projectId,
      table.trashedAt,
      table.statusId,
    ),
    index("idx_tasks_ws_sched").on(
      table.workspaceId,
      table.trashedAt,
      table.scheduledDate,
      table.scheduledStartMin,
    ),
    index("idx_tasks_ws_due").on(table.workspaceId, table.trashedAt, table.dueDate),
    index("idx_tasks_parent").on(table.workspaceId, table.parentTaskId, table.orderKey),
    index("idx_tasks_delegate").on(table.workspaceId, table.delegatedBindingId),
    index("idx_tasks_trust").on(table.workspaceId, table.trustTier),
  ],
);

export const taskReminders = sqliteTable(
  "task_reminders",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    fireAt: text("fire_at").notNull(),
    firedAt: text("fired_at"),
    channel: text("channel", { enum: TASK_REMINDER_CHANNELS.values }).notNull().default("in_app"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_task_reminders_ws_fire").on(table.workspaceId, table.firedAt, table.fireAt),
    index("idx_task_reminders_task").on(table.taskId),
  ],
);

export const focusSessions = sqliteTable(
  "focus_sessions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    mode: text("mode", { enum: FOCUS_SESSION_MODES.values }).notNull().default("pomodoro"),
    plannedMinutes: integer("planned_minutes"),
    actualSeconds: integer("actual_seconds").notNull().default(0),
    startedAt: text("started_at").notNull(),
    endedAt: text("ended_at"),
    completed: integer("completed", { mode: "boolean" }).notNull().default(false),
    note: text("note"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_focus_sessions_ws_task").on(table.workspaceId, table.taskId, table.startedAt),
    index("idx_focus_sessions_ws_user").on(table.workspaceId, table.userId, table.startedAt),
  ],
);

export const taskAssignments = sqliteTable(
  "task_assignments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    bindingId: text("binding_id").references(() => adeThreadBindings.id, {
      onDelete: "set null",
    }),
    assignedAt: text("assigned_at").notNull(),
    releasedAt: text("released_at"),
    releaseReason: text("release_reason", { enum: TASK_ASSIGNMENT_RELEASE_REASONS.values }),
  },
  (table) => [
    index("idx_task_assignments_task").on(table.workspaceId, table.taskId, table.assignedAt),
    index("idx_task_assignments_binding").on(table.workspaceId, table.bindingId, table.releasedAt),
  ],
);
