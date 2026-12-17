import { asDocumentId, type DocumentId, type DocumentRecord } from "@inkade/core";
import { useInkadeClient } from "@inkade/sdk/react";
import { Outlet, useMatches } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { DocumentDetailView } from "./DocumentDetailView.tsx";
import type { DocDetailSearchParams, DocNewSearchParams } from "../shell/route-search.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { resolveActiveNewDocDraftKey } from "../shell/new-doc-draft-session.ts";

/**
 * Shared parent host mounted under `/docs` layout route so transitioning `/docs/new` -> `/docs/$docId`
 * preserves the live DOM, ProseMirror/Tiptap instance, CJK IME composition, cursor, and undo stack.
 */
export function DocumentWorkspaceHost(): React.ReactElement {
  const matches = useMatches();
  const navigation = useAppNavigation();
  const client = useInkadeClient();
  const workspaceScope = useMemo(
    () => resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl),
    [client],
  );
  const [materializedSession, setMaterializedSession] = useState<{
    readonly draftKey: string;
    readonly docId: DocumentId;
  } | null>(null);

  const activeRouteInfo = useMemo(() => {
    const leaf = matches[matches.length - 1];
    const pathname = leaf?.pathname ?? "";
    const params = (leaf?.params ?? {}) as Readonly<Record<string, unknown>>;
    const search = (leaf?.search ?? {}) as DocNewSearchParams & DocDetailSearchParams;
    const rawDocId = typeof params["docId"] === "string" ? params["docId"].trim() : "";

    if (pathname === "/docs/new" || (!rawDocId && matches.some((m) => m.staticData?.tabKind === "doc-new"))) {
      const draftKey = resolveActiveNewDocDraftKey(
        workspaceScope,
        typeof search.draftKey === "string" ? search.draftKey : undefined,
      );
      return {
        isDraft: true as const,
        draftKey,
        newSearch: search,
        docId: undefined,
        docSearch: undefined,
      };
    }

    const docId = rawDocId ? asDocumentId(rawDocId) : undefined;
    return {
      isDraft: false as const,
      draftKey: undefined,
      newSearch: undefined,
      docId,
      docSearch: search,
    };
  }, [matches, workspaceScope]);

  const handleDraftMaterialized = useCallback((draftKey: string, created: DocumentRecord) => {
    setMaterializedSession({ draftKey, docId: created.id });
  }, []);

  const initialReviewDiff = Boolean(activeRouteInfo.docSearch?.reviewDiff);
  const consumeReviewDiff = useCallback(() => {
    if (!activeRouteInfo.docId || !initialReviewDiff) return;
    const search = activeRouteInfo.docSearch;
    navigation.openDocument(activeRouteInfo.docId, {
      ...(search?.nodeId ? { nodeId: search.nodeId } : {}),
      ...(search?.heading ? { heading: search.heading } : {}),
      ...(search?.comment ? { comment: search.comment } : {}),
      ...(search?.page !== undefined ? { page: search.page } : {}),
      ...(search?.annotation ? { annotation: search.annotation } : {}),
      replace: true,
    });
  }, [activeRouteInfo.docId, activeRouteInfo.docSearch, initialReviewDiff, navigation]);

  const editorSessionKey = activeRouteInfo.isDraft
    ? activeRouteInfo.draftKey
    : activeRouteInfo.docId && materializedSession?.docId === activeRouteInfo.docId
      ? materializedSession.draftKey
      : activeRouteInfo.docId;

  return (
    <>
      {activeRouteInfo.isDraft ? (
        <DocumentDetailView
          draftSeed={{
            draftKey: activeRouteInfo.draftKey,
            ...(activeRouteInfo.newSearch.spaceId ? { spaceId: activeRouteInfo.newSearch.spaceId } : {}),
            ...(activeRouteInfo.newSearch.kind ? { kind: activeRouteInfo.newSearch.kind } : {}),
            ...(activeRouteInfo.newSearch.templateId ? { templateId: activeRouteInfo.newSearch.templateId } : {}),
            ...(activeRouteInfo.newSearch.starterAction ? { starterAction: activeRouteInfo.newSearch.starterAction } : {}),
          }}
          editorSessionKey={editorSessionKey}
          isDraftRoute
          key={editorSessionKey}
          onDraftMaterialized={handleDraftMaterialized}
        />
      ) : activeRouteInfo.docId ? (
        <DocumentDetailView
          documentId={activeRouteInfo.docId}
          editorSessionKey={editorSessionKey}
          focusAnnotationId={activeRouteInfo.docSearch?.annotation}
          focusCommentId={activeRouteInfo.docSearch?.comment}
          focusHeading={activeRouteInfo.docSearch?.heading}
          focusNodeId={activeRouteInfo.docSearch?.nodeId}
          focusPage={activeRouteInfo.docSearch?.page}
          initialReviewDiff={initialReviewDiff}
          key={editorSessionKey}
          onConsumeReviewDiff={consumeReviewDiff}
        />
      ) : null}
      <Outlet />
    </>
  );
}
