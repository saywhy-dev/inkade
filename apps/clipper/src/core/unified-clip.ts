import { renderClipTemplate, type RenderedClipPlan } from "@inkade/clipper-core/templates";
import { matchTemplateForPage } from "@inkade/clipper-core/templates/matcher";
import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import {
  parseArticleSnapshotDocument,
  type ExtractedArticle,
  type ExtractedHighlightAnchor,
} from "@inkade/clipper-core/utils";
import {
  CLIPPER_TEMPLATE_BEHAVIORS,
  sha256Hex,
  type ClipperTemplate,
  type ClipperTemplateBehavior,
} from "@inkade/core/pure";
import type {
  AttachmentId,
  ClipLookupResult,
  DocumentId,
  DocumentRecord,
  EntityCommentRecord,
  OutlineNode,
  OutlineNodeId,
  SpaceId,
} from "@inkade/core";
import type { FetchLike, InkadeClient } from "@inkade/sdk";
import { commentsToTemplateHighlights } from "../shared/comment-helpers.ts";
import type { ClipExtractionMode, ClipperAiProviderConfig } from "../shared/storage/types.ts";
import { resolveTemplateAiPrompts } from "./interpreter.ts";
import { syncClipPage, type SyncClipPageResult } from "./clip-sync.ts";
import { appendClipToDaily, lookupClipState } from "./connection.ts";

export interface UnifiedClipTemplateResolution {
  readonly template: ClipperTemplate | null;
  readonly autoMatched: boolean;
  readonly plan: RenderedClipPlan | null;
}

export async function resolveTemplatePlanForArticle(input: {
  readonly article: ExtractedArticle;
  readonly templates?: readonly ClipperTemplate[] | undefined;
  readonly aiProvider?: ClipperAiProviderConfig | undefined;
  readonly client?: Pick<InkadeClient, "ai"> | undefined;
  readonly selection?: ExtractedHighlightAnchor | null | undefined;
  readonly selectionMarkdown?: string | undefined;
  readonly comments?: readonly EntityCommentRecord[] | undefined;
  readonly templateIdOverride?: string | undefined;
  readonly fetchFn?: FetchLike | undefined;
}): Promise<UnifiedClipTemplateResolution> {
  const catalog =
    input.templates && input.templates.length > 0
      ? input.templates
      : BUILTIN_CLIPPER_TEMPLATES;

  let template: ClipperTemplate | null = null;
  let autoMatched = false;

  if (input.templateIdOverride) {
    template = catalog.find((tpl) => tpl.id === input.templateIdOverride) ?? null;
  }
  if (!template) {
    const matched = matchTemplateForPage(catalog, {
      url: input.article.url,
      schemaTypes: input.article.meta.schemaTypes,
    });
    template = matched.template;
    autoMatched = matched.autoMatched;
  }

  if (!template) {
    return { template: null, autoMatched: false, plan: null };
  }

  let plan = renderClipTemplate(template, {
    article: input.article,
    doc: parseArticleSnapshotDocument(input.article.htmlSnapshot),
    selection: input.selection,
    selectionMarkdown: input.selectionMarkdown,
    highlights: commentsToTemplateHighlights(input.comments),
  });

  if (plan.pendingPrompts.length > 0 && (input.client || input.aiProvider)) {
    plan = await resolveTemplateAiPrompts(
      input.aiProvider,
      input.article,
      plan,
      input.fetchFn,
      input.client ? { client: input.client } : undefined,
    );
  }

  return { template, autoMatched, plan };
}

export interface ResolvedClipPlanPayload {
  readonly title: string;
  readonly markdownOverride?: string | undefined;
  readonly tags: readonly string[];
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly dailyLineOverride?: string | undefined;
  readonly appendToDaily: boolean;
  readonly mirrorImages: boolean;
  readonly saveHtmlSnapshot: boolean;
  readonly spaceId?: SpaceId | undefined;
  readonly templateBehavior: ClipperTemplateBehavior;
}

/**
 * Materializes the resolved template plan + caller defaults into concrete clip options that are
 * persisted into offline payloads and reused verbatim for the online path so replay is equivalent.
 */
export function buildResolvedClipPlanPayload(input: {
  readonly extractedTitle: string;
  readonly base: {
    readonly spaceId?: SpaceId | undefined;
    readonly title?: string | undefined;
    readonly markdownOverride?: string | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly properties?: Record<string, unknown> | null | undefined;
    readonly dailyLineOverride?: string | undefined;
    readonly appendToDaily?: boolean | undefined;
    readonly mirrorImages?: boolean | undefined;
    readonly saveHtmlSnapshot?: boolean | undefined;
    readonly templateBehavior?: ClipperTemplateBehavior | undefined;
  };
  readonly template: ClipperTemplate | null;
  readonly plan: RenderedClipPlan | null;
  readonly preferTemplateDefaults: boolean;
}): ResolvedClipPlanPayload {
  const { base, plan, template } = input;
  const preferPlan = input.preferTemplateDefaults;
  const pickPref = <T>(primary: T | undefined, secondary: T | undefined): T | undefined =>
    preferPlan ? (secondary ?? primary) : (primary ?? secondary);
  const planSpaceId = plan?.targetSpaceId || undefined;
  const templateBehavior: ClipperTemplateBehavior =
    base.templateBehavior ?? template?.behavior ?? "create";
  const baseTags = base.tags ? [...base.tags] : [];
  const planTags = plan?.tags ? [...plan.tags] : [];
  return {
    title: base.title?.trim() || plan?.title || input.extractedTitle,
    markdownOverride: base.markdownOverride ?? plan?.contentMarkdown,
    tags: [...new Set([...baseTags, ...planTags])],
    properties: base.properties ?? plan?.properties,
    dailyLineOverride: base.dailyLineOverride ?? plan?.dailyLine,
    appendToDaily: preferPlan
      ? Boolean(base.appendToDaily) || Boolean(plan?.appendToDaily)
      : (base.appendToDaily ?? plan?.appendToDaily ?? false),
    mirrorImages: pickPref(base.mirrorImages, plan?.mirrorImages) ?? true,
    saveHtmlSnapshot: pickPref(base.saveHtmlSnapshot, plan?.saveHtmlSnapshot) ?? true,
    spaceId: pickPref(base.spaceId, planSpaceId),
    templateBehavior,
  };
}

export interface ExecuteUnifiedClipInput {
  readonly extracted: ExtractedArticle;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly markdownOverride?: string | undefined;
  readonly personalNote?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly baseVersion?: number | undefined;
  readonly baseContentSha256?: string | undefined;
  readonly entityId?: DocumentId | undefined;
  readonly mutationId?: string | undefined;
  readonly clientId?: string | undefined;
  readonly clientSeq?: number | undefined;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
  readonly dailyNodeId?: OutlineNodeId | undefined;
  readonly dailyMutationId?: string | undefined;
  readonly notePersisted?: boolean | undefined;
  readonly noteFingerprint?: string | undefined;
  readonly ingestedDocumentId?: DocumentId | undefined;
  readonly updateMetadataOnly?: boolean | undefined;
  readonly dedupeByUrl?: boolean | undefined;
  readonly preserveExistingTags?: boolean | undefined;
  readonly mode?: ClipExtractionMode | undefined;
  readonly mirrorImages?: boolean | undefined;
  readonly asyncMirror?: boolean | undefined;
  readonly fastAsyncRaceMs?: number | undefined;
  readonly compressWebp?: boolean | undefined;
  readonly saveHtmlSnapshot?: boolean | undefined;
  readonly appendToDaily?: boolean | undefined;
  readonly dailyLineOverride?: string | undefined;
  readonly templateBehavior?: ClipperTemplateBehavior | undefined;
  readonly templates?: readonly ClipperTemplate[] | undefined;
  readonly templateIdOverride?: string | undefined;
  readonly preferTemplateDefaults?: boolean | undefined;
  readonly aiProvider?: ClipperAiProviderConfig | undefined;
  readonly selection?: ExtractedHighlightAnchor | null | undefined;
  readonly selectionMarkdown?: string | undefined;
  readonly fetchFn?: FetchLike | typeof fetch | undefined;
  readonly onBackgroundTasks?: ((promise: Promise<void>) => void) | undefined;
}

export interface ExecuteUnifiedClipResult {
  readonly document: DocumentRecord | null;
  readonly mirroredImages: number;
  readonly mirrorPending: boolean;
  readonly conflictSkipped: boolean;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
  readonly dailyNode?: OutlineNode | undefined;
  readonly dailyOnly: boolean;
  readonly mode: ClipExtractionMode;
  readonly updatedExisting: boolean;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ResolvedExistingClipState {
  readonly existingLookup: ClipLookupResult | null;
  readonly existingDocId: DocumentId | undefined;
  readonly existingDocVersion: number | undefined;
  readonly existingDocContentSha256: string | undefined;
  readonly existingTags: readonly string[];
}

async function resolveExistingClipState(
  client: InkadeClient,
  input: ExecuteUnifiedClipInput,
): Promise<ResolvedExistingClipState> {
  let existingLookup: ClipLookupResult | null = null;
  let existingDocId = input.existingDocumentId;
  let existingDocVersion: number | undefined;
  let existingDocContentSha256: string | undefined;
  let existingTags: readonly string[] = [];

  if (!existingDocId && (input.dedupeByUrl ?? false)) {
    existingLookup = await lookupClipState(client, input.extracted.url);
    if (existingLookup.found && existingLookup.document) {
      existingDocId = existingLookup.document.id;
      existingDocVersion = existingLookup.document.version;
      existingDocContentSha256 =
        typeof existingLookup.document.contentMarkdown === "string"
          ? sha256Hex(existingLookup.document.contentMarkdown)
          : undefined;
      existingTags = existingLookup.document.tags;
    }
  } else if (existingDocId) {
    // Always read the existing document's version/hash (not only when preserving tags) so
    // updates carry optimistic concurrency and cannot overwrite concurrent multi-device edits.
    if (typeof client.documents?.get === "function") {
      const existingDoc = await client.documents.get(existingDocId);
      existingDocVersion = existingDoc.version;
      existingDocContentSha256 =
        typeof existingDoc.contentMarkdown === "string"
          ? sha256Hex(existingDoc.contentMarkdown)
          : undefined;
      existingTags = existingDoc.tags;
    }
  }

  return {
    existingLookup,
    existingDocId,
    existingDocVersion,
    existingDocContentSha256,
    existingTags,
  };
}

async function resolveClipTemplatePlan(
  client: InkadeClient,
  input: ExecuteUnifiedClipInput,
  existingLookup: ClipLookupResult | null,
): Promise<{
  readonly matchedTemplate: ClipperTemplate | null;
  readonly plan: RenderedClipPlan | null;
}> {
  if (input.markdownOverride !== undefined || input.templates === undefined) {
    return { matchedTemplate: null, plan: null };
  }
  const resolved = await resolveTemplatePlanForArticle({
    article: input.extracted,
    templates: input.templates,
    aiProvider: input.aiProvider,
    client,
    selection: input.selection,
    selectionMarkdown: input.selectionMarkdown,
    comments: existingLookup?.comments,
    templateIdOverride: input.templateIdOverride,
    fetchFn: input.fetchFn,
  });
  return { matchedTemplate: resolved.template, plan: resolved.plan };
}

interface ResolvedClipOptions {
  readonly effectiveBehavior: ClipperTemplateBehavior;
  readonly finalTitle: string;
  readonly finalTags: readonly string[];
  readonly shouldUseExisting: boolean;
  readonly targetSpaceId: SpaceId | undefined;
  readonly effectiveMarkdown: string | undefined;
  readonly effectiveProperties: Record<string, unknown> | null | undefined;
  readonly effectiveMirrorImages: boolean;
  readonly effectiveSaveSnapshot: boolean;
  readonly effectiveAppendDaily: boolean;
  readonly effectiveDailyLine: string | undefined;
}

function resolveClipOptions(
  input: ExecuteUnifiedClipInput,
  existingTags: readonly string[],
  existingDocId: DocumentId | undefined,
  matchedTemplate: ClipperTemplate | null,
  plan: RenderedClipPlan | null,
): ResolvedClipOptions {
  const effectiveBehavior: ClipperTemplateBehavior =
    input.templateBehavior ?? matchedTemplate?.behavior ?? "create";
  const finalTitle = input.title?.trim() || plan?.title || input.extracted.title;
  const finalTags = [
    ...new Set([
      ...(input.preserveExistingTags ? existingTags : []),
      ...(input.tags ?? []),
      ...(plan?.tags ?? []),
    ]),
  ];

  const shouldUseExisting =
    Boolean(existingDocId) &&
    (input.existingDocumentId !== undefined ||
      effectiveBehavior === CLIPPER_TEMPLATE_BEHAVIORS.byKey.AppendExisting ||
      Boolean(input.dedupeByUrl));

  const preferPlan = Boolean(input.preferTemplateDefaults);
  const pickPref = <T>(primary: T | undefined, secondary: T | undefined): T | undefined =>
    preferPlan ? (secondary ?? primary) : (primary ?? secondary);

  const planSpaceId = plan?.targetSpaceId || undefined;
  const targetSpaceId = pickPref(input.spaceId, planSpaceId);
  const effectiveMarkdown = input.markdownOverride ?? plan?.contentMarkdown;
  const effectiveProperties = input.properties ?? plan?.properties;
  const effectiveMirrorImages = pickPref(input.mirrorImages, plan?.mirrorImages) ?? true;
  const effectiveSaveSnapshot = pickPref(input.saveHtmlSnapshot, plan?.saveHtmlSnapshot) ?? true;
  const effectiveAppendDaily = preferPlan
    ? Boolean(input.appendToDaily) || Boolean(plan?.appendToDaily)
    : (input.appendToDaily ?? plan?.appendToDaily ?? false);
  const effectiveDailyLine = input.dailyLineOverride ?? plan?.dailyLine;

  return {
    effectiveBehavior,
    finalTitle,
    finalTags,
    shouldUseExisting,
    targetSpaceId,
    effectiveMarkdown,
    effectiveProperties,
    effectiveMirrorImages,
    effectiveSaveSnapshot,
    effectiveAppendDaily,
    effectiveDailyLine,
  };
}

async function executeDailyOnlyClip(
  client: InkadeClient,
  input: ExecuteUnifiedClipInput,
  finalTitle: string,
  plan: RenderedClipPlan | null,
  existingLookup: ClipLookupResult | null,
): Promise<ExecuteUnifiedClipResult> {
  const dailyNode = await appendClipToDaily(client, {
    title: finalTitle,
    url: input.extracted.url,
    customMarkdown: input.dailyLineOverride ?? plan?.dailyLine,
  });
  return {
    document: existingLookup?.document ?? null,
    mirroredImages: 0,
    mirrorPending: false,
    conflictSkipped: false,
    dailyNode,
    dailyOnly: true,
    mode: input.mode ?? "client-dom",
    updatedExisting: false,
  };
}

function buildUnifiedClipResult(
  result: SyncClipPageResult,
  updatedExisting: boolean,
): ExecuteUnifiedClipResult {
  return {
    document: result.document,
    mirroredImages: result.mirroredImages,
    mirrorPending: result.mirrorPending,
    conflictSkipped: result.conflictSkipped,
    snapshotAttachmentId: result.snapshotAttachmentId,
    dailyNode: result.dailyNode,
    dailyOnly: false,
    mode: result.mode,
    updatedExisting,
  };
}

async function resolveMirroredRefresh(
  client: InkadeClient,
  result: SyncClipPageResult,
  pendingAsset: Promise<void>,
  fastRaceMs: number,
  updatedExisting: boolean,
): Promise<ExecuteUnifiedClipResult | null> {
  const raceOutcome = await Promise.race([
    pendingAsset.then(() => "done" as const).catch(() => "done" as const),
    sleepMs(fastRaceMs).then(() => "pending" as const),
  ]);
  if (raceOutcome !== "done") return null;
  try {
    const refreshed = await client.documents.get(result.document.id);
    const mirroredCount =
      typeof refreshed.sourceMeta?.mirroredImages === "number"
        ? refreshed.sourceMeta.mirroredImages
        : result.mirroredImages;
    return {
      document: refreshed,
      mirroredImages: mirroredCount,
      mirrorPending: false,
      conflictSkipped: result.conflictSkipped,
      snapshotAttachmentId: result.snapshotAttachmentId,
      dailyNode: result.dailyNode,
      dailyOnly: false,
      mode: result.mode,
      updatedExisting,
    };
  } catch (err) {
    console.warn("[Inkade Clipper] failed to refresh mirrored clip document:", result.document.id, err);
    return null;
  }
}

export async function executeUnifiedClip(
  client: InkadeClient,
  input: ExecuteUnifiedClipInput,
): Promise<ExecuteUnifiedClipResult> {
  const existing = await resolveExistingClipState(client, input);
  const { matchedTemplate, plan } = await resolveClipTemplatePlan(
    client,
    input,
    existing.existingLookup,
  );
  const options = resolveClipOptions(
    input,
    existing.existingTags,
    existing.existingDocId,
    matchedTemplate,
    plan,
  );

  if (options.effectiveBehavior === CLIPPER_TEMPLATE_BEHAVIORS.byKey.DailyOnly) {
    return executeDailyOnlyClip(client, input, options.finalTitle, plan, existing.existingLookup);
  }

  const fastRaceMs = input.fastAsyncRaceMs ?? 1500;
  let trackedAssetPromise: Promise<void> | null = null;
  const captureBackgroundTask = (promise: Promise<void>) => {
    trackedAssetPromise = promise;
    input.onBackgroundTasks?.(promise);
  };

  const baseVersion = options.shouldUseExisting
    ? (existing.existingDocVersion ?? input.baseVersion)
    : undefined;
  const baseContentSha256 = options.shouldUseExisting
    ? (existing.existingDocContentSha256 ?? input.baseContentSha256)
    : undefined;
  const result = await syncClipPage(client, {
    extracted: input.extracted,
    spaceId: options.targetSpaceId,
    title: options.finalTitle,
    markdownOverride: options.effectiveMarkdown,
    personalNote: input.personalNote,
    tags: options.finalTags,
    properties: options.effectiveProperties,
    existingDocumentId: options.shouldUseExisting ? existing.existingDocId : undefined,
    ...(input.ingestedDocumentId ? { ingestedDocumentId: input.ingestedDocumentId } : {}),
    ...(baseVersion !== undefined ? { baseVersion } : {}),
    ...(baseContentSha256 !== undefined ? { baseContentSha256 } : {}),
    ...(input.entityId ? { entityId: input.entityId } : {}),
    ...(input.mutationId ? { mutationId: input.mutationId } : {}),
    ...(input.clientId ? { clientId: input.clientId } : {}),
    ...(input.clientSeq !== undefined ? { clientSeq: input.clientSeq } : {}),
    ...(input.snapshotAttachmentId ? { snapshotAttachmentId: input.snapshotAttachmentId } : {}),
    ...(input.dailyNodeId ? { dailyNodeId: input.dailyNodeId } : {}),
    ...(input.dailyMutationId ? { dailyMutationId: input.dailyMutationId } : {}),
    ...(input.notePersisted !== undefined ? { notePersisted: input.notePersisted } : {}),
    ...(input.noteFingerprint !== undefined ? { noteFingerprint: input.noteFingerprint } : {}),
    updateMetadataOnly: input.updateMetadataOnly,
    mode: input.mode,
    mirrorImages: options.effectiveMirrorImages,
    asyncMirror: Boolean(input.asyncMirror && input.onBackgroundTasks),
    compressWebp: input.compressWebp,
    saveHtmlSnapshot: options.effectiveSaveSnapshot,
    appendToDaily: options.effectiveAppendDaily,
    dailyLineOverride: options.effectiveDailyLine,
    fetchFn: input.fetchFn,
    onBackgroundTasks: input.onBackgroundTasks ? captureBackgroundTask : undefined,
  });

  const updatedExisting = Boolean(options.shouldUseExisting && existing.existingDocId);
  const pendingAsset = trackedAssetPromise;
  if (result.mirrorPending && pendingAsset && fastRaceMs > 0) {
    const refreshed = await resolveMirroredRefresh(
      client,
      result,
      pendingAsset,
      fastRaceMs,
      updatedExisting,
    );
    if (refreshed) return refreshed;
  }
  return buildUnifiedClipResult(result, updatedExisting);
}
