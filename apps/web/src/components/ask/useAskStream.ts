import {
  asProjectId,
  asSavedViewId,
  asSpaceId,
  type AgentStepItem,
  type AskCitation,
  type AskContextMode,
  type AskSynthesisDepth,
  type DocumentId,
  type EntityCommentId,
  type EntityRef,
  type ProjectId,
  type SemanticSearchMode,
  type TaskId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useCallback, useEffect, useReducer, useRef } from "react";

interface AskStreamBase {
  readonly submittedQuestion: string;
  readonly answerText: string;
  readonly citations: readonly AskCitation[];
  readonly stages: readonly AgentStepItem[];
  readonly fallbackMode: boolean;
  readonly provider: string;
  readonly model: string;
}

export type AskStreamState =
  | (AskStreamBase & { readonly phase: "idle"; readonly error: null })
  | (AskStreamBase & { readonly phase: "streaming"; readonly error: null })
  | (AskStreamBase & { readonly phase: "done"; readonly error: null })
  | (AskStreamBase & { readonly phase: "error"; readonly error: string });

export const INITIAL_ASK_STREAM_STATE: AskStreamState = {
  phase: "idle",
  submittedQuestion: "",
  answerText: "",
  citations: [],
  stages: [],
  fallbackMode: false,
  provider: "",
  model: "",
  error: null,
};

export type AskStreamAction =
  | { readonly type: "start"; readonly question: string }
  | { readonly type: "stage"; readonly step: AgentStepItem }
  | {
      readonly type: "meta";
      readonly citations: readonly AskCitation[];
      readonly fallbackMode: boolean;
      readonly provider: string;
      readonly model: string;
    }
  | { readonly type: "delta"; readonly answerText: string }
  | {
      readonly type: "complete";
      readonly fullText: string;
      readonly citations: readonly AskCitation[];
      readonly fallbackMode: boolean;
      readonly provider: string;
      readonly model: string;
    }
  | { readonly type: "fail"; readonly error: string }
  | { readonly type: "stop" }
  | { readonly type: "clear" };

function upsertStage(
  prev: readonly AgentStepItem[],
  nextStep: AgentStepItem,
): readonly AgentStepItem[] {
  const idx = prev.findIndex((s) => s.id === nextStep.id);
  if (idx === -1) return [...prev, nextStep];
  const copy = [...prev];
  copy[idx] = nextStep;
  return copy;
}

export function askStreamReducer(state: AskStreamState, action: AskStreamAction): AskStreamState {
  switch (action.type) {
    case "start":
      return {
        phase: "streaming",
        submittedQuestion: action.question,
        answerText: "",
        citations: [],
        stages: [],
        fallbackMode: false,
        provider: "",
        model: "",
        error: null,
      };
    case "stage":
      if (state.phase !== "streaming") return state;
      return {
        ...state,
        stages: upsertStage(state.stages, action.step),
      };
    case "meta":
      if (state.phase === "idle" || state.phase === "error") return state;
      return {
        ...state,
        citations: action.citations,
        fallbackMode: action.fallbackMode,
        provider: action.provider,
        model: action.model,
      };
    case "delta":
      if (state.phase !== "streaming") return state;
      return { ...state, answerText: action.answerText };
    case "complete":
      if (state.phase !== "streaming") return state;
      return {
        phase: "done",
        submittedQuestion: state.submittedQuestion,
        answerText: action.fullText,
        citations: action.citations,
        stages: state.stages.map((s) =>
          s.status === "running" ? { ...s, status: "completed" as const } : s,
        ),
        fallbackMode: action.fallbackMode,
        provider: action.provider,
        model: action.model,
        error: null,
      };
    case "fail":
      if (state.phase !== "streaming") return state;
      return {
        phase: "error",
        submittedQuestion: state.submittedQuestion,
        answerText: state.answerText,
        citations: state.citations,
        stages: state.stages,
        fallbackMode: state.fallbackMode,
        provider: state.provider,
        model: state.model,
        error: action.error,
      };
    case "stop":
      if (state.phase !== "streaming") return state;
      return {
        phase: "done",
        submittedQuestion: state.submittedQuestion,
        answerText: state.answerText,
        citations: state.citations,
        stages: state.stages,
        fallbackMode: state.fallbackMode,
        provider: state.provider,
        model: state.model,
        error: null,
      };
    case "clear":
      return INITIAL_ASK_STREAM_STATE;
  }
}

export interface AskScopeInput {
  readonly contextMode: AskContextMode;
  readonly selectedSpaceId: string;
  readonly selectedProjectId?: string | undefined;
  readonly selectedViewId: string;
  readonly selectedTag: string;
  readonly selectedDocIds: readonly DocumentId[];
  readonly selectedTaskIds?: readonly TaskId[] | undefined;
  readonly selectedProjectIds?: readonly ProjectId[] | undefined;
  readonly commentIds?: readonly EntityCommentId[] | undefined;
  readonly searchMode: SemanticSearchMode;
  readonly strictGrounded?: boolean | undefined;
  readonly depth?: AskSynthesisDepth | undefined;
}

function buildSelectedEntities(scope: AskScopeInput): EntityRef[] {
  const refs: EntityRef[] = [];
  for (const docId of scope.selectedDocIds) {
    refs.push({ entityType: "document", entityId: docId });
  }
  for (const taskId of scope.selectedTaskIds ?? []) {
    refs.push({ entityType: "task", entityId: taskId });
  }
  for (const projectId of scope.selectedProjectIds ?? []) {
    refs.push({ entityType: "project", entityId: projectId });
  }
  for (const commentId of scope.commentIds ?? []) {
    refs.push({ entityType: "entity_comment", entityId: commentId });
  }
  return refs;
}

function resolveAskRequestScope(scope: AskScopeInput) {
  const resolvedSpaceId =
    scope.contextMode === "space" && scope.selectedSpaceId
      ? asSpaceId(scope.selectedSpaceId)
      : undefined;
  const resolvedProjectId =
    scope.contextMode === "project" && scope.selectedProjectId
      ? asProjectId(scope.selectedProjectId)
      : undefined;
  const resolvedViewId =
    scope.contextMode === "savedView" && scope.selectedViewId
      ? asSavedViewId(scope.selectedViewId)
      : undefined;
  const resolvedTag =
    scope.contextMode === "tag" && scope.selectedTag.trim() ? scope.selectedTag.trim() : undefined;
  const resolvedEntities = buildSelectedEntities(scope);
  const resolvedDocs =
    scope.contextMode === "entities" && scope.selectedDocIds.length > 0
      ? [...scope.selectedDocIds]
      : undefined;
  const depth = scope.depth ?? "concise";
  return {
    resolvedSpaceId,
    resolvedProjectId,
    resolvedViewId,
    resolvedTag,
    resolvedEntities: resolvedEntities.length > 0 ? resolvedEntities : undefined,
    resolvedDocs,
    depth,
  };
}

export function useAskStream(targetLanguage: "zh-CN" | "en-US") {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const [state, dispatch] = useReducer(askStreamReducer, INITIAL_ASK_STREAM_STATE);
  const abortRef = useRef<AbortController | null>(null);

  // Leaving `/ask` (or navigating anywhere) must not leave a model-backed SSE generation running
  // with nobody listening.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
    },
    [],
  );

  const stopStream = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    dispatch({ type: "stop" });
  }, []);

  const clearStream = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    dispatch({ type: "clear" });
  }, []);

  const runAsk = useCallback(
    async (promptText: string, scope: AskScopeInput): Promise<boolean> => {
      const clean = promptText.trim();
      if (!clean) return false;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      let succeeded = false;
      dispatch({ type: "start", question: clean });

      const {
        resolvedSpaceId,
        resolvedProjectId,
        resolvedViewId,
        resolvedTag,
        resolvedEntities,
        resolvedDocs,
        depth,
      } = resolveAskRequestScope(scope);

      try {
        const result = await client.ai.askStream(
          {
            question: clean,
            limit: depth === "detailed" ? 12 : 8,
            mode: scope.searchMode,
            targetLanguage,
            strictGrounded: scope.strictGrounded ?? false,
            depth,
            context: {
              mode: scope.contextMode,
              ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
              ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
              ...(resolvedViewId ? { savedViewId: resolvedViewId } : {}),
              ...(resolvedTag ? { tag: resolvedTag } : {}),
              ...(resolvedEntities ? { entities: resolvedEntities } : {}),
              ...(resolvedDocs ? { documentIds: resolvedDocs } : {}),
            },
          },
          {
            signal: controller.signal,
            onStage: (step) => dispatch({ type: "stage", step }),
            onMeta: (meta) =>
              dispatch({
                type: "meta",
                citations: meta.citations,
                fallbackMode: meta.fallbackMode,
                provider: meta.provider,
                model: meta.model,
              }),
            onDelta: (_chunk, accumulated) => dispatch({ type: "delta", answerText: accumulated }),
          },
        );
        dispatch({
          type: "complete",
          fullText: result.fullText,
          citations: result.citations,
          fallbackMode: result.fallbackMode,
          provider: result.provider,
          model: result.model,
        });
        succeeded = true;
      } catch (err) {
        if (!controller.signal.aborted) {
          dispatch({
            type: "fail",
            error: err instanceof Error ? err.message : t("common.unknownError"),
          });
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
      return succeeded;
    },
    [client.ai, t, targetLanguage],
  );

  return { state, runAsk, stopStream, clearStream };
}
