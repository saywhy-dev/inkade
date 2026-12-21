import { evaluateViewQueryOnDocuments } from "@inkade/core/pure";
import { parseInkadeViewBlock } from "@inkade/core/editor-lite";
import type {
  DocumentId,
  ObjectDefaultLayout,
  Space,
  ViewQueryDocumentItem,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import type { InkadeTranslate } from "../editor-formatters.ts";
import type { EditorWorkspaceDocSummary } from "../editor-surface-context.tsx";
import { resolveEditorError } from "../UserFacingErrorNotice.tsx";
import { toFallbackDocumentSummaries } from "./view-block-viewmodel.tsx";

export interface UseInkadeViewQueryOptions {
  readonly rawYaml: string;
  readonly workspaceDocs: readonly EditorWorkspaceDocSummary[];
  readonly spaces: readonly Pick<Space, "id" | "name" | "color" | "icon">[];
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly embeddedSnapshot?: ViewQueryResponse | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
  readonly t: InkadeTranslate;
}

export function useInkadeViewQuery({
  rawYaml,
  workspaceDocs,
  spaces,
  onQueryInkadeView,
  embeddedSnapshot,
  onOpenDocument,
  onOpenWikilink,
  t,
}: UseInkadeViewQueryOptions) {
  const parsed = useMemo(() => parseInkadeViewBlock(rawYaml), [rawYaml]);

  const [modeOverride, setModeOverride] = useState<{
    readonly rawYaml: string;
    readonly mode: ObjectDefaultLayout;
  } | null>(null);
  const [serverResponse, setServerResponse] = useState<ViewQueryResponse | null>(
    embeddedSnapshot ?? null,
  );
  const [loading, setLoading] = useState(() =>
    Boolean(!embeddedSnapshot && parsed.ok && onQueryInkadeView),
  );
  const [queryError, setQueryError] = useState<string | null>(null);
  const [queryErrorDetail, setQueryErrorDetail] = useState<string | null>(null);

  const onQueryRef = useRef(onQueryInkadeView);
  const tRef = useRef(t);
  useEffect(() => {
    onQueryRef.current = onQueryInkadeView;
    tRef.current = t;
  });

  const displayMode: ObjectDefaultLayout =
    modeOverride && modeOverride.rawYaml === rawYaml
      ? modeOverride.mode
      : parsed.ok
        ? parsed.spec.mode
        : "table";

  const setDisplayMode = useCallback(
    (mode: ObjectDefaultLayout) => {
      setModeOverride({ rawYaml, mode });
    },
    [rawYaml],
  );

  const hasQueryFn = Boolean(onQueryInkadeView);

  useEffect(() => {
    if (embeddedSnapshot) {
      setServerResponse(embeddedSnapshot);
      setLoading(false);
      setQueryError(null);
      setQueryErrorDetail(null);
      return;
    }
    const queryFn = onQueryRef.current;
    if (!parsed.ok || !queryFn) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setQueryError(null);
    setQueryErrorDetail(null);
    void queryFn(parsed.spec)
      .then((res) => {
        if (!cancelled) {
          setServerResponse(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const resolved = resolveEditorError(err, tRef.current("inkadeView.error"));
          setQueryError(resolved.message);
          setQueryErrorDetail(resolved.detail);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [embeddedSnapshot, hasQueryFn, parsed]);

  const effectiveResponse = useMemo<ViewQueryResponse>(() => {
    if (embeddedSnapshot) return embeddedSnapshot;
    if (serverResponse) return serverResponse;
    if (!parsed.ok) {
      return {
        documents: [],
        totalCount: 0,
        limit: 24,
        offset: 0,
        schemaFields: [],
        numericAggregates: [],
      };
    }
    return evaluateViewQueryOnDocuments(toFallbackDocumentSummaries(workspaceDocs), [], parsed.spec);
  }, [embeddedSnapshot, parsed, serverResponse, workspaceDocs]);

  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const schemaByKey = useMemo(
    () => new Map(effectiveResponse.schemaFields.map((f) => [f.key, f])),
    [effectiveResponse.schemaFields],
  );

  const columnKeys = useMemo(() => {
    if (parsed.ok && parsed.spec.columns && parsed.spec.columns.length > 0) {
      return parsed.spec.columns;
    }
    const schemaCols = effectiveResponse.schemaFields
      .filter((f) => f.showInTable)
      .map((f) => f.key)
      .slice(0, 3);
    return schemaCols.length > 0
      ? ["title", "kind", ...schemaCols]
      : ["title", "kind", "updatedAt"];
  }, [effectiveResponse.schemaFields, parsed]);

  const handleOpenDocItem = useCallback(
    (doc: ViewQueryDocumentItem, event: React.MouseEvent): void => {
      if (onOpenDocument) {
        onOpenDocument(doc.id, doc.publicShareToken ?? null);
        return;
      }
      onOpenWikilink?.(doc.slug || doc.title, event);
    },
    [onOpenDocument, onOpenWikilink],
  );

  return {
    parsed,
    displayMode,
    setDisplayMode,
    effectiveResponse,
    loading,
    queryError,
    queryErrorDetail,
    spaceById,
    schemaByKey,
    columnKeys,
    handleOpenDocItem,
  };
}
