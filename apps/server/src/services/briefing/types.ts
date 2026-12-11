import type {
  AgentBriefingJobRecord,
  AiProviderPreset,
  BRIEFING_PRESET_TEMPLATES,
  BriefingCitation,
  DocumentId,
  ProjectId,
  SpaceId,
  TaskId,
  WorkspaceId,
} from "@inkade/core";
import type {
  AiConfigRepo,
  BriefingRepo,
  ContextPackRepo,
  DocumentRepo,
  EntityTagRepo,
  IngestRepo,
  OutlineRepo,
  ProjectRepo,
  RevisionRepo,
  SpaceRepo,
  TaskRepo,
  ThreadBindingRepo,
  TokenRuleRepo,
  WorkspaceRepo,
} from "@inkade/db";
import type { PrincipalResolver } from "../../auth/principal-resolver.ts";
import type { SafeFetchTestTransport, SafeFetchTransport } from "../../lib/ssrf-fetch.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { AuditService } from "../audit-service.ts";
import type { ContextPackService } from "../context-pack-service.ts";
import type { DocumentService } from "../document-service.ts";
import type { OutlineService } from "../outline-service.ts";
import type { SemanticSearchService } from "../semantic-search-service.ts";
import type { ThreadBindingService } from "../thread-binding-service.ts";

export interface BriefingLlmOverrideResult {
  readonly text: string;
}

export interface BriefingServiceTransport extends SafeFetchTestTransport {
  readonly generateBriefingText?:
    | ((params: {
        readonly job: AgentBriefingJobRecord;
        readonly prompt: string;
        readonly evidencePrompt: string;
        readonly settings: {
          readonly provider: AiProviderPreset;
          readonly baseUrl: string;
          readonly model: string;
          readonly apiKey: string;
          readonly temperature: number;
        };
      }) => Promise<BriefingLlmOverrideResult>)
    | undefined;
}

export interface BriefingRuntimeTransport extends SafeFetchTransport {
  generateBriefingText?: BriefingServiceTransport["generateBriefingText"];
}

export interface BriefingServiceDeps {
  readonly threadBindingRepo: ThreadBindingRepo;
  readonly briefingRepo: BriefingRepo;
  readonly ingestRepo: IngestRepo;
  readonly contextPackRepo: ContextPackRepo;
  readonly aiConfigRepo: AiConfigRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly spaceRepo: SpaceRepo;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly revisionRepo: RevisionRepo;
  readonly taskRepo?: TaskRepo | undefined;
  readonly projectRepo?: ProjectRepo | undefined;
  readonly entityTagRepo?: EntityTagRepo | undefined;
  readonly workspaceRepo?: WorkspaceRepo | undefined;
  readonly principalResolver?: PrincipalResolver | undefined;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
  readonly contextPackService: ContextPackService;
  readonly semanticSearch: SemanticSearchService;
  readonly threadBindingService: ThreadBindingService;
  readonly auditService: AuditService;
  readonly sseHub: SseHub;
  readonly logger?:
    | {
        readonly warn?: (msg: string, meta?: unknown) => void;
        readonly error?: (msg: string, meta?: unknown) => void;
      }
    | undefined;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
}

export interface ListBriefingJobsResult {
  readonly jobs: readonly AgentBriefingJobRecord[];
  readonly presets: typeof BRIEFING_PRESET_TEMPLATES;
}

export interface OpenTaskSummary {
  readonly entityType: "task";
  readonly taskId: TaskId;
  readonly title: string;
  readonly spaceId: SpaceId;
  readonly projectId: ProjectId | null;
  readonly taskKey: string | null;
  readonly docId?: DocumentId | undefined;
  readonly docTitle: string;
  readonly dueDate: string | null;
  readonly scheduledDate: string | null;
}

export interface GatheredBriefingEvidence {
  readonly citations: readonly BriefingCitation[];
  readonly evidencePrompt: string;
  readonly openTasks: readonly OpenTaskSummary[];
  readonly contextPackSlugs: readonly string[];
  readonly allowedDocumentIds: readonly DocumentId[];
}
