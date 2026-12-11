import type {
  AiProviderPreset,
  AskCitation,
  AskSynthesisDepth,
  DocumentId,
  EntityRef,
  EntityType,
  ParsedAskRequestInput,
  ProjectId,
  ProjectRecord,
  SpaceId,
  TaskRecord,
} from "@inkade/core";
import type {
  AiConfigRepo,
  DocumentRepo,
  EntityCommentRepo,
  EntityTagRepo,
  ProjectRepo,
  SavedViewRepo,
  SpaceRepo,
  TaskRepo,
} from "@inkade/db";
import type { AgentStepSource, AskContextMode, DocumentKind } from "@inkade/core";
import type { SafeFetchTestTransport } from "../../lib/ssrf-fetch.ts";
import type { Principal } from "../../types.ts";
import type { SemanticSearchService } from "../semantic-search-service.ts";
import type { ViewQueryService } from "../view-query-service.ts";

export type AskServiceTransport = SafeFetchTestTransport;

export interface AskServiceDeps {
  readonly aiConfigRepo: AiConfigRepo;
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
  readonly savedViewRepo: SavedViewRepo;
  readonly semanticSearch: SemanticSearchService;
  readonly viewQuery: ViewQueryService;
  readonly taskRepo?: TaskRepo | undefined;
  readonly projectRepo?: ProjectRepo | undefined;
  readonly entityCommentRepo?: EntityCommentRepo | undefined;
  readonly entityTagRepo?: EntityTagRepo | undefined;
}

export interface PreparedAskContext {
  readonly input: ParsedAskRequestInput;
  readonly citations: readonly AskCitation[];
  readonly evidencePrompt: string;
  readonly scopeSources?: readonly AgentStepSource[] | undefined;
  readonly settings: {
    readonly enabled: boolean;
    readonly provider: AiProviderPreset;
    readonly baseUrl: string;
    readonly model: string;
    readonly apiKey: string;
    readonly temperature: number;
  };
  readonly fallbackMode: boolean;
}

export interface ValidatedAskContext {
  readonly principal: Principal;
  readonly input: ParsedAskRequestInput;
  readonly mode: AskContextMode;
  readonly strictGrounded: boolean;
  readonly depth: AskSynthesisDepth;
  readonly scopeSources: readonly AgentStepSource[];
  readonly spaceIdFilter?: SpaceId | undefined;
  readonly projectIdFilter?: ProjectId | undefined;
  readonly entityTypeFilter?: EntityType | undefined;
  readonly kindFilter?: DocumentKind | undefined;
  readonly tagFilter?: string | undefined;
  readonly narrowedEntityIds?: ReadonlySet<string> | undefined;
  readonly explicitDocs?: readonly DocumentId[] | undefined;
  readonly explicitRefs?: readonly EntityRef[] | undefined;
  readonly explicitTasks?: readonly TaskRecord[] | undefined;
  readonly explicitProjects?: readonly ProjectRecord[] | undefined;
  readonly settings: PreparedAskContext["settings"];
  readonly fallbackMode: boolean;
  readonly validationDurationMs: number;
}
