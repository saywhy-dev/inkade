import type {
  AudioLanguageHint,
  AudioTranscribeMode,
  AudioTranscribeTarget,
  CaptureSource,
  DocumentId,
  SpaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { CommandPipeline } from "../../application/command-pipeline.ts";
import { resolveTargetSpaceOrThrow } from "../../lib/default-space-resolver.ts";
import type { SlidingWindowRateLimiter } from "../../lib/rate-limiter.ts";
import type { SafeFetchTestTransport, SafeFetchTransport } from "../../lib/ssrf-fetch.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AiRewriteService } from "../ai-rewrite-service.ts";
import type { AttachmentService } from "../attachment-service.ts";
import type { BlobProcessorRegistry } from "../blob/processor-registry.ts";
import type { AuditService } from "../audit-service.ts";
import type { DocumentService } from "../document-service.ts";
import type { OutlineService } from "../outline-service.ts";
import { assertScope, getAllWorkspaceSpaces } from "../scope-guard.ts";
import { MAX_AUDIO_BYTES } from "../blob/blob-limits.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core";
export { MAX_AUDIO_BYTES };

export const MAX_RSS_BYTES = 5 * 1024 * 1024;
export const MAX_REDIRECTS = 5;
export const FETCH_TIMEOUT_MS = 15_000;
export const WEBHOOK_RATE_WINDOW_MS = 60_000;
export const WEBHOOK_RATE_LIMIT = 60;
export const MAX_AUDIO_RESPONSE_BYTES = 1024 * 1024;
export const AUDIO_TRANSCRIPTION_TIMEOUT_MS = 30_000;

export type IngestServiceTransport = SafeFetchTestTransport;

export interface IngestServiceExternalDeps {
  readonly kernel: InkadeDbKernel;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
  readonly attachmentService: AttachmentService;
  /** Bounded derivative processor; a local registry is built when the host omits it. */
  readonly blobProcessors?: BlobProcessorRegistry | undefined;
  readonly aiRewriteService?: AiRewriteService | undefined;
  readonly auditService: AuditService;
  readonly sseHub: SseHub;
  readonly onDocumentChanged?: ((workspaceId: Principal["workspaceId"], docId: DocumentId) => void) | undefined;
  /** Shared transactional command pipeline; `IngestService` builds one when the host omits it. */
  readonly commandPipeline?: CommandPipeline | undefined;
}

export interface IngestServiceRuntimeDeps extends IngestServiceExternalDeps {
  readonly transport: SafeFetchTransport;
  readonly webhookRateLimiter: SlidingWindowRateLimiter;
  readonly commandPipeline: CommandPipeline;
}

export interface TranscribeAudioInput {
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly language?: string | undefined;
  readonly languageHint?: AudioLanguageHint | undefined;
  readonly mode?: AudioTranscribeMode | undefined;
  readonly userNotesMarkdown?: string | undefined;
  readonly title?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly target?: AudioTranscribeTarget | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly targetDocumentId?: DocumentId | undefined;
  readonly dailyDate?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly transcriptionModel?: string | undefined;
  readonly captureSource?: CaptureSource | undefined;
  readonly captureOriginUrl?: string | undefined;
  readonly captureClient?: string | undefined;
}

export async function resolveDefaultCaptureSpaceId(
  deps: Pick<IngestServiceRuntimeDeps, "kernel">,
  principal: Principal,
  requestedSpaceId?: SpaceId,
): Promise<SpaceId> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const space = resolveTargetSpaceOrThrow(allSpaces, {
    preferredSpaceId: requestedSpaceId,
    preferredPresets: ["inbox"],
    notFoundMessage: "Target capture space not found",
  });
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id },
    allSpaces,
  );
  return space.id;
}
