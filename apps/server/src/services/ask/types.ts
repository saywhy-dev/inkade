import type {
  AiProviderPreset,
  AskCitation,
  AskSynthesisDepth,
  DocumentId,
  EntityRef,
  OpenEntityType,
  ParsedAskRequestInput,
  ProjectId,
  ProjectRecord,
  SpaceId,
  TaskRecord,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { AgentStepSource, AskContextMode, DocumentKind } from "@inkade/core";
import type { SafeFetchTestTransport } from "../../lib/ssrf-fetch.ts";
import type { ServerLogger } from "../../logger.ts";
import type { Principal } from "../../types.ts";
import type { SemanticSearchService } from "../semantic-search-service.ts";
import type { ViewQueryService } from "../view-query-service.ts";

export type AskServiceTransport = SafeFetchTestTransport;

export interface AskServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly semanticSearch: SemanticSearchService;
  readonly viewQuery: ViewQueryService;
  readonly logger?: Pick<ServerLogger, "warn"> | undefined;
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
  readonly entityTypeFilter?: OpenEntityType | undefined;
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
