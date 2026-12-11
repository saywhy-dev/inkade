import { EntityCommentService } from "../entity-comment-service.ts";
import { EntityLinkService } from "../entity-link-service.ts";
import { EntityPropertySchemaService } from "../entity-property-schema-service.ts";
import { GuidanceService } from "../guidance-service.ts";
import { ProjectService } from "../project-service.ts";
import { TaskService } from "../task-service.ts";
import { WorkflowStateService } from "../workflow-state-service.ts";
import type { CoreServices } from "./core.ts";
import type { CreateInkadeServicesDeps } from "./types.ts";
import {
  createCommentMentionWakeBridge,
  createTaskWakeEventBridge,
} from "./wake-bridges.ts";

export interface EntityKernelServices {
  readonly project: ProjectService;
  readonly workflowState: WorkflowStateService;
  readonly task: TaskService;
  readonly entityComment: EntityCommentService;
  readonly entityLink: EntityLinkService;
  readonly entityPropertySchema: EntityPropertySchemaService;
  readonly guidance: GuidanceService;
}

export function createEntityKernelServices(
  deps: CreateInkadeServicesDeps,
  core: CoreServices,
): EntityKernelServices {
  const { audit, wake } = core;

  const project = new ProjectService({
    tx: deps.repos.tx,
    projectRepo: deps.repos.project,
    spaceRepo: deps.repos.space,
    documentRepo: deps.repos.document,
    entityTagRepo: deps.repos.entityTag,
    sseHub: deps.sseHub,
    auditService: audit,
  });

  const workflowState = new WorkflowStateService({
    tx: deps.repos.tx,
    workflowStateRepo: deps.repos.workflowState,
    spaceRepo: deps.repos.space,
    projectRepo: deps.repos.project,
    entityTagRepo: deps.repos.entityTag,
  });

  const task = new TaskService({
    tx: deps.repos.tx,
    taskRepo: deps.repos.task,
    workflowStateRepo: deps.repos.workflowState,
    projectRepo: deps.repos.project,
    taskReminderRepo: deps.repos.taskReminder,
    focusSessionRepo: deps.repos.focusSession,
    taskAssignmentRepo: deps.repos.taskAssignment,
    threadBindingRepo: deps.repos.threadBinding,
    entityTagRepo: deps.repos.entityTag,
    entityLinkRepo: deps.repos.entityLink,
    spaceRepo: deps.repos.space,
    documentRepo: deps.repos.document,
    tagRepo: deps.repos.tag,
    sseHub: deps.sseHub,
    auditService: audit,
    onWakeEvent: createTaskWakeEventBridge(wake),
  });

  const entityComment = new EntityCommentService({
    tx: deps.repos.tx,
    entityCommentRepo: deps.repos.entityComment,
    spaceRepo: deps.repos.space,
    documentRepo: deps.repos.document,
    taskRepo: deps.repos.task,
    projectRepo: deps.repos.project,
    outlineRepo: deps.repos.outline,
    entityTagRepo: deps.repos.entityTag,
    threadBindingRepo: deps.repos.threadBinding,
    sseHub: deps.sseHub,
    auditService: audit,
    onCommentMentionWake: createCommentMentionWakeBridge(wake),
  });

  const entityLink = new EntityLinkService({
    tx: deps.repos.tx,
    entityLinkRepo: deps.repos.entityLink,
    spaceRepo: deps.repos.space,
    documentRepo: deps.repos.document,
    taskRepo: deps.repos.task,
    projectRepo: deps.repos.project,
    outlineRepo: deps.repos.outline,
    entityTagRepo: deps.repos.entityTag,
    entityRootRepo: deps.repos.entityRoot,
    sseHub: deps.sseHub,
    auditService: audit,
  });

  const entityPropertySchema = new EntityPropertySchemaService({
    tx: deps.repos.tx,
    entityPropertyRepo: deps.repos.entityProperty,
    spaceRepo: deps.repos.space,
    projectRepo: deps.repos.project,
    entityTagRepo: deps.repos.entityTag,
    sseHub: deps.sseHub,
    auditService: audit,
  });

  const guidance = new GuidanceService({
    documentRepo: deps.repos.document,
    spaceRepo: deps.repos.space,
    projectRepo: deps.repos.project,
    entityTagRepo: deps.repos.entityTag,
  });

  return {
    project,
    workflowState,
    task,
    entityComment,
    entityLink,
    entityPropertySchema,
    guidance,
  };
}
