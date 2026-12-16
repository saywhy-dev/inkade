import {
  asThreadBindingId,
  ID_PREFIXES,
  isPrefixedId,
  type DocumentId,
  type DocumentKind,
  type EntityCommentId,
  inboxTabSchema,
  type OutlineNodeId,
  type ProjectId,
  type SavedViewId,
  type SpaceId,
  type TaskId,
  type TemplateId,
} from "@inkade/core";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { registerEmbedRouteNavigator, unregisterEmbedRouteNavigator } from "./embed-host-bridge.ts";
import { resolveSettingsSection } from "../../pages/settings/types.ts";
import {
  clearUnsavedNavigationBlocker,
  type NavigationBlockerOptions,
  setUnsavedNavigationBlocker,
} from "./workspace-shell-store.ts";

export interface LibraryNavigationFilter {
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly viewId?: SavedViewId | undefined;
}

export interface ThreadsNavigationFilter {
  readonly hostId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly conflictMode?: boolean | undefined;
}

export interface TasksNavigationOptions {
  readonly taskId?: TaskId | undefined;
  readonly commentId?: EntityCommentId | undefined;
}

export interface NewDocumentNavigationOptions {
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: "article" | "outline" | undefined;
  readonly templateId?: TemplateId | undefined;
  readonly starterAction?: "clip" | "import" | undefined;
  readonly draftKey?: string | undefined;
}

let draftNavSeq = 0;

function nextDraftKey(): string {
  draftNavSeq += 1;
  return `draft_${Date.now().toString(36)}_${draftNavSeq.toString(36)}`;
}

export interface AppNavigationAdapter {
  openDocument(
    documentId: DocumentId,
    options?: {
      readonly mode?: "read" | "edit" | undefined;
      readonly nodeId?: OutlineNodeId | undefined;
      readonly heading?: string | undefined;
      readonly comment?: EntityCommentId | undefined;
      readonly page?: number | undefined;
      readonly annotation?: string | undefined;
      readonly replace?: boolean | undefined;
    },
  ): void;
  openNewDocument?(options?: NewDocumentNavigationOptions): void;
  openDaily(date?: string, options?: { readonly nodeId?: OutlineNodeId | undefined }): void;
  openSpace(spaceId: SpaceId): void;
  openProjects(): void;
  openProject(projectId: ProjectId): void;
  openLibrary(filter?: LibraryNavigationFilter): void;
  openThreads(filter?: ThreadsNavigationFilter): void;
  openGraph(spaceId?: SpaceId | null): void;
  openTasks(options?: TasksNavigationOptions): void;
  openInbox(options?: { readonly tab?: string | undefined }): void;
  openTrash(): void;
  openConnect(): void;
  openSettings(section?: string): void;
}

export function useAppNavigation(): AppNavigationAdapter {
  const router = useRouter({ warn: false }) as AnyRouter | null;
  const navigator = useMemo<{ readonly openDocument: (documentId: DocumentId) => void } | null>(() => {
    if (!router) return null;
    return {
      openDocument: (documentId) => {
        void router.navigate({ to: "/docs/$docId", params: { docId: documentId } } as never);
      },
    };
  }, [router]);

  useEffect(() => {
    if (!navigator) return;
    registerEmbedRouteNavigator(navigator);
    return () => unregisterEmbedRouteNavigator(navigator);
  }, [navigator]);

  return useMemo<AppNavigationAdapter>(() => {
    const navigate = (opts: Record<string, unknown>): void => {
      if (!router) return;
      void router.navigate(opts as never);
    };

    return {
      openDocument: (documentId, options) => {
        navigate({
          to: "/docs/$docId",
          params: { docId: documentId },
          ...(options?.replace ? { replace: true } : {}),
          ...(options?.nodeId ||
          options?.heading ||
          options?.comment ||
          options?.page ||
          options?.annotation
            ? {
                search: {
                  ...(options.nodeId ? { nodeId: options.nodeId } : {}),
                  ...(options.heading ? { heading: options.heading } : {}),
                  ...(options.comment ? { comment: options.comment } : {}),
                  ...(options.page ? { page: options.page } : {}),
                  ...(options.annotation ? { annotation: options.annotation } : {}),
                },
              }
            : {}),
        });
      },
      openNewDocument: (options) => {
        const draftKey = options?.draftKey?.trim() || nextDraftKey();
        navigate({
          to: "/docs/new",
          search: {
            ...(options?.spaceId ? { spaceId: options.spaceId } : {}),
            ...(options?.kind ? { kind: options.kind } : {}),
            ...(options?.templateId ? { templateId: options.templateId } : {}),
            ...(options?.starterAction ? { starterAction: options.starterAction } : {}),
            draftKey,
          },
        });
      },
      openDaily: (date, options) => {
        if (date) {
          navigate({
            to: "/daily/$date",
            params: { date },
            search: options?.nodeId ? { nodeId: options.nodeId } : {},
          });
          return;
        }
        navigate({ to: "/daily" });
      },
      openSpace: (spaceId) => {
        navigate({ to: "/spaces/$spaceId", params: { spaceId } });
      },
      openProjects: () => {
        navigate({ to: "/projects" });
      },
      openProject: (projectId) => {
        navigate({ to: "/projects/$projectId", params: { projectId } });
      },
      openLibrary: (filter) => {
        navigate({
          to: "/library",
          search: {
            ...(filter?.spaceId ? { spaceId: filter.spaceId } : {}),
            ...(filter?.kind ? { kind: filter.kind } : {}),
            ...(filter?.tag ? { tag: filter.tag } : {}),
            ...(filter?.pinnedOnly ? { pinnedOnly: true } : {}),
            ...(filter?.unreadOnly ? { unreadOnly: true } : {}),
            ...(filter?.viewId ? { viewId: filter.viewId } : {}),
          },
        });
      },
      openThreads: (filter) => {
        const selectedId =
          filter?.threadId && isPrefixedId(ID_PREFIXES.threadBinding, filter.threadId)
            ? asThreadBindingId(filter.threadId)
            : undefined;
        navigate({
          to: "/threads",
          search: {
            ...(filter?.conflictMode ? { mode: "conflicts" } : {}),
            ...(selectedId ? { selectedId } : {}),
          },
        });
      },
      openTasks: (options) => {
        navigate({
          to: "/tasks",
          ...(options?.taskId || options?.commentId
            ? {
                search: {
                  ...(options.taskId ? { taskId: options.taskId } : {}),
                  ...(options.commentId ? { commentId: options.commentId } : {}),
                },
              }
            : {}),
        });
      },
      openInbox: (options) => {
        const parsed = options?.tab ? inboxTabSchema.safeParse(options.tab) : null;
        const tab = parsed?.success ? parsed.data : undefined;
        navigate({ to: "/inbox", search: tab ? { tab } : {} });
      },
      openTrash: () => {
        navigate({ to: "/trash" });
      },
      openGraph: (spaceId?: SpaceId | null) => {
        navigate({ to: "/graph", search: spaceId ? { spaceId } : {} });
      },
      openConnect: () => {
        navigate({ to: "/connect" });
      },
      openSettings: (section) => {
        navigate({
          to: "/settings/$section",
          params: { section: resolveSettingsSection(section) },
        });
      },
    };
  }, [router]);
}

/**
 * Registers active route unsaved-change blocker metadata into the AppShell router blocker.
 */
export function useUnsavedChangesBlocker(
  shouldBlock: boolean,
  confirmMessage: string,
  options?: NavigationBlockerOptions,
): void {
  useLayoutEffect(() => {
    setUnsavedNavigationBlocker({ shouldBlock, confirmMessage, options });
  }, [confirmMessage, options, shouldBlock]);

  useEffect(() => {
    return () => {
      clearUnsavedNavigationBlocker();
    };
  }, []);
}
