import {
  evaluateScopeAccess,
  viewQueryRequestSchema,
  type DocumentArtifact,
  type ParsedCreateDocumentArtifactInput,
  type ResolvedArtifactSourceSnapshot,
  type Space,
  type ViewQueryResponse,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { getAllWorkspaceSpaces, loadAuthorizedActiveDocument } from "../scope-guard.ts";
import {
  MAX_TEXT_ATTACHMENT_SOURCE_BYTES,
  type ArtifactServiceDeps,
  type ArtifactServiceRepos,
  type ArtifactSourceKind,
  type ArtifactSourceSpec,
} from "./types.ts";

export interface ArtifactSourceAccessContext {
  readonly repos: ArtifactServiceRepos;
  readonly deps: ArtifactServiceDeps;
  readonly principal: Principal;
}

export interface ArtifactSourceResolveContext extends ArtifactSourceAccessContext {
  readonly allSpaces: readonly Space[];
  readonly refreshedAt: string;
}

export interface ArtifactSourceHandler<S extends ArtifactSourceSpec = ArtifactSourceSpec> {
  readonly assertAccess: (ctx: ArtifactSourceAccessContext, source: S) => Promise<void>;
  readonly resolveSnapshot: (
    ctx: ArtifactSourceResolveContext,
    source: S,
  ) => Promise<ResolvedArtifactSourceSnapshot>;
}

const EMPTY_VIEW_SNAPSHOT: ViewQueryResponse = {
  documents: [],
  totalCount: 0,
  limit: 50,
  offset: 0,
  schemaFields: [],
  numericAggregates: [],
};

function decodeTextualAttachmentSource(
  mimeType: string,
  filename: string,
  bytes: Uint8Array,
): { readonly textContent?: string; readonly jsonContent?: unknown } {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = filename.toLowerCase();
  const isTextual =
    lowerMime.startsWith("text/") ||
    lowerMime.includes("json") ||
    lowerMime.includes("csv") ||
    lowerName.endsWith(".json") ||
    lowerName.endsWith(".csv") ||
    lowerName.endsWith(".txt") ||
    lowerName.endsWith(".md");
  if (!isTextual) return {};

  const slice =
    bytes.byteLength > MAX_TEXT_ATTACHMENT_SOURCE_BYTES
      ? bytes.subarray(0, MAX_TEXT_ATTACHMENT_SOURCE_BYTES)
      : bytes;
  const textContent = new TextDecoder().decode(slice);
  let jsonContent: unknown;
  if (lowerMime.includes("json") || lowerName.endsWith(".json")) {
    try {
      jsonContent = JSON.parse(textContent) as unknown;
    } catch (err) {
      console.warn("Artifact JSON attachment source parse failed; preserving text:", filename, err);
    }
  }
  return {
    textContent,
    ...(jsonContent !== undefined ? { jsonContent } : {}),
  };
}

export const ARTIFACT_SOURCE_HANDLERS: {
  readonly [K in ArtifactSourceKind]: ArtifactSourceHandler<
    Extract<ArtifactSourceSpec, { readonly kind: K }>
  >;
} = {
  inkade_view: {
    async assertAccess() {
      // View sources enforce caller scope dynamically inside ViewQueryService during evaluation.
    },
    async resolveSnapshot(ctx, source) {
      const parsedQuery = viewQueryRequestSchema.safeParse(source.query);
      let data = EMPTY_VIEW_SNAPSHOT;
      if (parsedQuery.success && ctx.deps.viewQueryService) {
        try {
          data = await ctx.deps.viewQueryService.queryView(ctx.principal, parsedQuery.data);
        } catch (err) {
          console.warn("Artifact inkade_view source evaluation failed:", err);
          data = EMPTY_VIEW_SNAPSHOT;
        }
      }
      return {
        kind: "inkade_view",
        ...(source.label ? { label: source.label } : {}),
        refreshedAt: source.refreshedAt ?? ctx.refreshedAt,
        query: source.query,
        data,
      };
    },
  },
  attachment: {
    async assertAccess(ctx, source) {
      if (ctx.deps.attachmentService) {
        await ctx.deps.attachmentService.getAttachment(ctx.principal, source.attachmentId);
      }
    },
    async resolveSnapshot(ctx, source) {
      if (!ctx.deps.attachmentService) {
        return {
          kind: "attachment",
          ...(source.label ? { label: source.label } : {}),
          refreshedAt: source.refreshedAt ?? ctx.refreshedAt,
          attachmentId: source.attachmentId,
          ...(source.filename ? { filename: source.filename } : {}),
          ...(source.mimeType ? { mimeType: source.mimeType } : {}),
          error: "Attachment service unavailable",
        };
      }
      try {
        const { attachment, bytes } = await ctx.deps.attachmentService.downloadAttachment(
          ctx.principal,
          source.attachmentId,
        );
        const decoded = decodeTextualAttachmentSource(
          attachment.mimeType,
          attachment.filename,
          bytes,
        );
        return {
          kind: "attachment",
          ...(source.label ? { label: source.label } : {}),
          refreshedAt: source.refreshedAt ?? ctx.refreshedAt,
          attachmentId: attachment.id,
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          ...decoded,
        };
      } catch (err) {
        // intentional-fallback: return a structured attachment error result
        return {
          kind: "attachment",
          ...(source.label ? { label: source.label } : {}),
          refreshedAt: source.refreshedAt ?? ctx.refreshedAt,
          attachmentId: source.attachmentId,
          ...(source.filename ? { filename: source.filename } : {}),
          ...(source.mimeType ? { mimeType: source.mimeType } : {}),
          error: err instanceof Error ? err.message : "Attachment source unavailable",
        };
      }
    },
  },
  document: {
    async assertAccess(ctx, source) {
      await loadAuthorizedActiveDocument(
        { documentRepo: ctx.repos.documentRepo, spaceRepo: ctx.repos.spaceRepo },
        ctx.principal,
        source.documentId,
        "read",
      );
    },
    async resolveSnapshot(ctx, source) {
      const doc = await ctx.repos.documentRepo.getDocumentById(
        ctx.principal.workspaceId,
        source.documentId,
      );
      if (
        !doc ||
        doc.trashedAt !== null ||
        !evaluateScopeAccess(
          ctx.principal.scope,
          "read",
          { entityType: "document", spaceId: doc.spaceId, tags: doc.tags },
          ctx.allSpaces,
        ).allowed
      ) {
        return {
          kind: "document",
          ...(source.label ? { label: source.label } : {}),
          refreshedAt: source.refreshedAt ?? ctx.refreshedAt,
          documentId: source.documentId,
          ...(source.title ? { title: source.title } : {}),
          error: "Document source unavailable or outside scope",
        };
      }
      return {
        kind: "document",
        ...(source.label ? { label: source.label } : {}),
        refreshedAt: source.refreshedAt ?? ctx.refreshedAt,
        documentId: doc.id,
        title: doc.title,
        excerpt: doc.excerpt,
        tags: doc.tags,
      };
    },
  },
};

function getSourceHandler<S extends ArtifactSourceSpec>(source: S): ArtifactSourceHandler<S> {
  return ARTIFACT_SOURCE_HANDLERS[source.kind] as ArtifactSourceHandler<S>;
}

export async function assertArtifactSourcesAccessible(
  ctx: ArtifactSourceAccessContext,
  sources: ParsedCreateDocumentArtifactInput["sources"],
): Promise<void> {
  if (!sources || sources.length === 0) return;
  for (const src of sources) {
    await getSourceHandler(src).assertAccess(ctx, src);
  }
}

export async function resolveArtifactSourceSnapshots(
  ctx: ArtifactSourceAccessContext,
  artifact: DocumentArtifact,
): Promise<readonly ResolvedArtifactSourceSnapshot[]> {
  if (artifact.capabilities.sources !== true || artifact.sources.length === 0) {
    return [];
  }
  const allSpaces = await getAllWorkspaceSpaces(ctx.repos.spaceRepo, ctx.principal.workspaceId);
  const resolveCtx: ArtifactSourceResolveContext = {
    ...ctx,
    allSpaces,
    refreshedAt: new Date().toISOString(),
  };
  const resolved: ResolvedArtifactSourceSnapshot[] = [];
  for (const source of artifact.sources) {
    resolved.push(await getSourceHandler(source).resolveSnapshot(resolveCtx, source));
  }
  return resolved;
}
