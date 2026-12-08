import { asSpaceId, parseQuickTaskSyntax, type Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys, isLikelyNetworkError, type InkadeClient } from "@inkade/sdk";
import {
  useInkadeMutation,
  useLocalFirstCreateDocument,
  useLocalFirstDailyAppend,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import type { CommandPaletteUrlClipAction } from "./command-palette-types.tsx";

export interface UseCommandQuickMutationsOptions {
  readonly onOpenChange: (open: boolean) => void;
  readonly todayStr: string;
  readonly detectedClipUrl: string | null;
  readonly resolvedSpace: Space | null;
  readonly effectiveScopeSpace: Space | null;
  readonly defaultArticleSpace: Space | null;
  readonly tags: readonly string[];
}

async function createQuickTodoWithOfflineFallback(params: {
  readonly rawText: string;
  readonly todayStr: string;
  readonly effectiveScopeSpace: Space | null;
  readonly client: InkadeClient;
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly localFirstDailyAppend: ReturnType<typeof useLocalFirstDailyAppend>;
}) {
  const { rawText, todayStr, effectiveScopeSpace, client, syncCtx, localFirstDailyAppend } = params;
  const parsed = parseQuickTaskSyntax(rawText, new Date(`${todayStr}T12:00:00`));
  const targetScheduledDate = parsed.scheduledDate !== undefined ? parsed.scheduledDate : todayStr;
  const isOffline =
    syncCtx?.engine?.getState().online === false ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
  const appendOfflineTodo = async () => {
    const fallbackDate = targetScheduledDate ?? todayStr;
    const appended = await localFirstDailyAppend.mutateAsync({
      date: fallbackDate,
      input: { contentMarkdown: parsed.title || rawText, checked: false },
    });
    return { node: { ...appended.node, scheduledDate: fallbackDate } };
  };
  if (isOffline && syncCtx?.engine) return appendOfflineTodo();
  try {
    return await client.tasks.create({
      title: rawText,
      parseQuickSyntax: true,
      referenceDate: todayStr,
      scheduledDate: targetScheduledDate,
      ...(effectiveScopeSpace ? { spaceId: effectiveScopeSpace.id } : {}),
    });
  } catch (err) {
    if (syncCtx?.engine && isLikelyNetworkError(err)) return appendOfflineTodo();
    throw err;
  }
}

export function useCommandQuickMutations({
  onOpenChange,
  todayStr,
  detectedClipUrl,
  resolvedSpace,
  effectiveScopeSpace,
  defaultArticleSpace,
  tags,
}: UseCommandQuickMutationsOptions) {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const localFirstCreateDoc = useLocalFirstCreateDocument();
  const localFirstDailyAppend = useLocalFirstDailyAppend();
  const navigate = useNavigate();

  const ingestUrlMutation = useInkadeMutation(
    {
      mutationFn: (client, url: string) =>
        client.clips.ingestUrl({
          url,
          ...(resolvedSpace ? { spaceId: resolvedSpace.id } : {}),
          ...(tags.length > 0 ? { tags: [...tags] } : {}),
        }),
      onSuccessInvalidate: ({ data, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, {
          documentId: data.document.id,
          kind: data.document.kind,
        }),
    },
    {
      onSuccess: (res) => {
        inkadeNotifier.success(t("command.clipUrlSuccessTitle"), res.document.title);
        onOpenChange(false);
        if (res.document?.id) void navigate({ to: "/docs/$docId", params: { docId: res.document.id } });
        else void navigate({ to: "/inbox" });
      },
      onError: (err) => inkadeNotifier.error(t("command.clipUrlFailed"), err),
    },
  );

  const urlClipAction = useMemo<CommandPaletteUrlClipAction | null>(() => {
    if (!detectedClipUrl) return null;
    return {
      url: detectedClipUrl,
      label: ingestUrlMutation.isPending ? t("command.clipUrlActionLoading") : t("command.clipUrlActionLabel"),
      loading: ingestUrlMutation.isPending,
      onClip: () => { if (!ingestUrlMutation.isPending) ingestUrlMutation.mutate(detectedClipUrl); },
    };
  }, [detectedClipUrl, ingestUrlMutation, t]);

  const createArticleMutation = useInkadeMutation(
    {
      mutationFn: async (_client, title: string) => {
        const targetSpaceId = defaultArticleSpace?.id ?? asSpaceId("spc_research");
        const res = await localFirstCreateDoc.mutateAsync({
          spaceId: targetSpaceId, kind: "article", title,
          contentMarkdown: `# ${title}\n\n`, tags: [...tags],
        });
        return res.document;
      },
      onSuccessInvalidate: ({ data, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: data.id, kind: data.kind }),
    },
    {
      onSuccess: (created) => {
        inkadeNotifier.success(t("command.articleCreatedFromCommand", { title: created.title }));
        void navigate({ to: "/docs/$docId", params: { docId: created.id } });
      },
      onError: (err) => inkadeNotifier.error(t("command.articleCreateFailed"), err),
    },
  );

  const createTodoMutation = useInkadeMutation(
    {
      mutationFn: (client, rawText: string) =>
        createQuickTodoWithOfflineFallback({
          rawText, todayStr, effectiveScopeSpace, client, syncCtx, localFirstDailyAppend,
        }),
      onSuccessInvalidate: ({ data, queryClient }) => {
        const targetDate = data.node.scheduledDate ?? todayStr;
        return [
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(targetDate) }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(todayStr) }),
          ...inkadeInvalidations.taskChanged(queryClient),
          ...inkadeInvalidations.documentChanged(queryClient),
        ];
      },
    },
    {
      onSuccess: () => {
        inkadeNotifier.success(t("command.todoQuickAddSuccess"));
        onOpenChange(false);
      },
      onError: (err) => inkadeNotifier.error(t("command.todoQuickAddFailed"), err),
    },
  );

  return { ingestUrlMutation, urlClipAction, createArticleMutation, createTodoMutation };
}
