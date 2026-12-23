import { type DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import * as Clipboard from "expo-clipboard";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  MobileButton,
  MobileInput,
  MobileSegmentedControl,
  NativeRichText,
} from "../components/native/index.ts";
import { ThreadDiffPreview } from "../components/threads/ThreadDiffPreview.tsx";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { DocumentSelectionAnchor } from "./useDocumentActions.ts";
import { AI_REWRITE_ACTIONS, ASK_CONTEXT_MODES } from "@inkade/core";

export type DocumentAiAdeTab = "rewrite" | "ask";

export interface DocumentAiAdeSheetProps {
  readonly visible: boolean;
  readonly initialTab: DocumentAiAdeTab;
  readonly document: DocumentRecord;
  readonly displayTitle: string;
  readonly selection: DocumentSelectionAnchor | null;
  readonly onApplyRewrite: (input: {
    readonly documentId: string;
    readonly originalText: string;
    readonly rewrittenText: string;
    readonly expectedVersion?: number | undefined;
    readonly prefixContext?: string | undefined;
    readonly suffixContext?: string | undefined;
  }) => Promise<{ readonly applied: boolean; readonly error?: string | undefined }>;
  readonly lastRewriteError?: string | null | undefined;
  readonly onUndoRewrite?: (() => void) | undefined;
  readonly onClearSelection: () => void;
  readonly onRestoreSelection?: (() => void) | undefined;
  readonly onClose: () => void;
}

type AiAdeTaskState =
  | { readonly kind: "idle" }
  | { readonly kind: "streaming" }
  | { readonly kind: "applying" }
  | { readonly kind: "error"; readonly message: string };

function resolveRewriteErrorDetail(
  code: string | null | undefined,
  t: (
    key:
      | "editor.aiConflictVersionMismatch"
      | "editor.aiConflictDocumentMismatch"
      | "editor.aiConflictTitle",
  ) => string,
): string | null {
  if (code === "VERSION_MISMATCH") return t("editor.aiConflictVersionMismatch");
  if (code === "DOCUMENT_MISMATCH" || code === "WORKSPACE_MISMATCH") {
    return t("editor.aiConflictDocumentMismatch");
  }
  if (code === "MATCH_NOT_FOUND" || code === "AMBIGUOUS_MATCH") {
    return t("editor.aiConflictTitle");
  }
  return null;
}

function resolveAiAdeTitle(
  tab: DocumentAiAdeTab,
  t: (key: "mobile.doc.aiAskTitle" | "mobile.doc.aiRewriteTitle") => string,
): string {
  return tab === "ask" ? t("mobile.doc.aiAskTitle") : t("mobile.doc.aiRewriteTitle");
}

const MAX_MOBILE_REWRITE_CONTEXT_CHARS = 800;

function buildMobileOutboundContext(
  fullMarkdown: string,
  quote: string,
  includeContext: boolean,
): string | undefined {
  if (!includeContext) return undefined;
  const trimmedQuote = quote.trim();
  if (!trimmedQuote || !fullMarkdown) return undefined;
  const idx = fullMarkdown.indexOf(trimmedQuote);
  if (idx < 0) return fullMarkdown.slice(0, MAX_MOBILE_REWRITE_CONTEXT_CHARS);
  const half = Math.floor(MAX_MOBILE_REWRITE_CONTEXT_CHARS / 2);
  const start = Math.max(0, idx - half);
  const end = Math.min(fullMarkdown.length, idx + trimmedQuote.length + half);
  const excerpt = fullMarkdown.slice(start, end);
  return excerpt.trim() === trimmedQuote ? undefined : excerpt;
}

export function DocumentAiAdeSheet({
  visible,
  initialTab,
  document,
  displayTitle,
  selection,
  onApplyRewrite,
  lastRewriteError,
  onUndoRewrite,
  onClearSelection,
  onRestoreSelection,
  onClose,
}: DocumentAiAdeSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const sdkCtx = useOptionalInkadeSdkContext();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [tab, setTab] = useState<DocumentAiAdeTab>(initialTab);
  const [rewritePrompt, setRewritePrompt] = useState("");
  const [rewrittenText, setRewrittenText] = useState("");
  const [includeDocContext, setIncludeDocContext] = useState(false);
  const [askPrompt, setAskPrompt] = useState("");
  const [askAnswer, setAskAnswer] = useState("");
  const [taskState, setTaskState] = useState<AiAdeTaskState>({ kind: "idle" });
  const streaming = taskState.kind === "streaming";
  const applying = taskState.kind === "applying";
  const errorMessage = taskState.kind === "error" ? taskState.message : null;

  const abortRef = useRef<AbortController | null>(null);
  const expectedVersionRef = useRef<number>(document.version);
  const sessionKeyRef = useRef<string>("");
  const [candidateCopied, setCandidateCopied] = useState(false);

  const sessionDocId = selection ? selection.documentId : "";
  const sessionQuote = selection ? selection.quote : "";
  const sessionKey = visible ? `${initialTab}:${sessionDocId}:${sessionQuote}` : "closed";

  useEffect(() => {
    if (sessionKeyRef.current === sessionKey) {
      return;
    }
    sessionKeyRef.current = sessionKey;
    expectedVersionRef.current = document.version;
    setTab(initialTab);
    setRewritePrompt("");
    setRewrittenText("");
    setIncludeDocContext(false);
    setAskPrompt("");
    setAskAnswer("");
    setCandidateCopied(false);
    setTaskState({ kind: "idle" });
  }, [document.version, initialTab, sessionKey]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [sessionKey]);

  const quote = selection?.quote?.trim() ?? "";

  const tabOptions = useMemo(
    () => [
      { value: "rewrite", label: t("mobile.doc.aiRewriteTitle") },
      { value: "ask", label: t("mobile.doc.aiAskTitle") },
    ],
    [t],
  );

  const cancelInFlight = (): void => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setTaskState((prev) => (prev.kind === "streaming" ? { kind: "idle" } : prev));
    onRestoreSelection?.();
  };

  const handleDismiss = (): void => {
    if (streaming) cancelInFlight();
    if (!applying) {
      onRestoreSelection?.();
      onClose();
    }
  };

  const runStreamingTask = async (args: {
    readonly resetOutput: () => void;
    readonly execute: (signal: AbortSignal) => Promise<void>;
  }): Promise<void> => {
    const client = sdkCtx?.client;
    if (!client) {
      setTaskState({ kind: "error", message: t("mobile.doc.aiRewriteError") });
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setTaskState({ kind: "streaming" });
    args.resetOutput();
    try {
      await args.execute(controller.signal);
    } catch (err) {
      onRestoreSelection?.();
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      setTaskState({ kind: "error", message: t("mobile.doc.aiRewriteError") });
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setTaskState((prev) => (prev.kind === "streaming" ? { kind: "idle" } : prev));
      }
    }
  };

  const handleRunRewrite = (): void => {
    if (!quote) {
      setTaskState({ kind: "error", message: t("mobile.doc.aiRewriteEmpty") });
      return;
    }
    const client = sdkCtx?.client;
    if (!client) {
      setTaskState({ kind: "error", message: t("mobile.doc.aiRewriteError") });
      return;
    }
    void runStreamingTask({
      resetOutput: () => setRewrittenText(""),
      execute: async (signal) => {
        const contextMarkdown = buildMobileOutboundContext(
          document.contentMarkdown,
          quote,
          includeDocContext,
        );
        const result = await client.ai.rewriteStream(
          {
            documentId: document.id,
            action: AI_REWRITE_ACTIONS.byKey.Polish,
            ...(rewritePrompt.trim() ? { prompt: rewritePrompt.trim() } : {}),
            selectedText: quote,
            ...(contextMarkdown ? { contextMarkdown } : {}),
            docTitle: displayTitle,
          },
          {
            signal,
            onDelta: (_chunk, accumulated) => {
              if (!signal.aborted) setRewrittenText(accumulated);
            },
          },
        );
        if (!signal.aborted) setRewrittenText(result);
      },
    });
  };

  const handleCopyCandidate = (): void => {
    const candidate = rewrittenText.trim();
    if (!candidate) return;
    void Clipboard.setStringAsync(candidate)
      .then(() => {
        setCandidateCopied(true);
        void triggerOutcomeHaptic(hapticsEnabled, "success");
      })
      .catch(() => {
        showToast({ message: t("document.actionFailed"), tone: "error" });
      });
  };

  const handleApplyRewrite = async (): Promise<void> => {
    if (!selection || !rewrittenText.trim() || taskState.kind === "applying" || taskState.kind === "streaming") return;
    if (selection.documentId !== document.id) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      const detail = t("editor.aiConflictDocumentMismatch");
      setTaskState({
        kind: "error",
        message: `${t("mobile.doc.aiRewriteApplyFailed")} (${detail})`,
      });
      return;
    }
    if (document.version !== expectedVersionRef.current) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      const detail = t("editor.aiConflictVersionMismatch");
      setTaskState({
        kind: "error",
        message: `${t("mobile.doc.aiRewriteApplyFailed")} (${detail})`,
      });
      return;
    }
    setTaskState({ kind: "applying" });
    try {
      const result = await onApplyRewrite({
        documentId: document.id,
        originalText: selection.quote,
        rewrittenText: rewrittenText.trim(),
        expectedVersion: expectedVersionRef.current,
        prefixContext: selection.prefixContext,
        suffixContext: selection.suffixContext,
      });
      if (!result.applied) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        const detail = resolveRewriteErrorDetail(result.error ?? lastRewriteError, t);
        const message = detail
          ? `${t("mobile.doc.aiRewriteApplyFailed")} (${detail})`
          : t("mobile.doc.aiRewriteApplyFailed");
        setTaskState({ kind: "error", message });
        return;
      }
      setTaskState({ kind: "idle" });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast(
        {
          message: t("mobile.doc.aiRewriteApplied"),
          tone: "success",
          ...(onUndoRewrite
            ? {
                onUndo: () => {
                  onUndoRewrite();
                },
              }
            : {}),
        },
        5000,
      );
      onClearSelection();
      onClose();
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setTaskState({ kind: "error", message: t("mobile.doc.aiRewriteApplyFailed") });
    }
  };

  const handleRunAsk = (): void => {
    const cleanPrompt = askPrompt.trim();
    if (!cleanPrompt || !quote) return;
    const client = sdkCtx?.client;
    if (!client) {
      setTaskState({ kind: "error", message: t("mobile.doc.aiRewriteError") });
      return;
    }
    void runStreamingTask({
      resetOutput: () => setAskAnswer(""),
      execute: async (signal) => {
        const result = await client.ai.askStream(
          {
            question: `${cleanPrompt}\n\n> ${quote}`,
            context: { mode: ASK_CONTEXT_MODES.byKey.Entities, documentIds: [document.id] },
          },
          {
            signal,
            onDelta: (_chunk, accumulated) => {
              if (!signal.aborted) setAskAnswer(accumulated);
            },
          },
        );
        if (!signal.aborted) setAskAnswer(result.fullText);
      },
    });
  };

  const titleText = resolveAiAdeTitle(tab, t);

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={handleDismiss}
      title={titleText}
      subtitle={`@${displayTitle}`}
      detent="tall"
      testID="doc-ai-ade-sheet"
    >
      <View style={styles.body}>
        <MobileSegmentedControl
          value={tab}
          options={tabOptions}
          onChange={(next) => {
            void triggerSelectionHaptic(hapticsEnabled);
            cancelInFlight();
            setTaskState({ kind: "idle" });
            setTab(next as DocumentAiAdeTab);
          }}
        />

        {quote ? (
          <View
            style={[
              styles.quoteCard,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderLeftColor: theme.colors.actionTint,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <Text
              numberOfLines={4}
              maxFontSizeMultiplier={1.25}
              style={[styles.quoteText, { color: theme.colors.foreground }]}
            >
              {quote}
            </Text>
          </View>
        ) : null}

        {errorMessage ? (
          <Text
            testID="doc-ai-ade-error"
            maxFontSizeMultiplier={1.2}
            style={[styles.errorText, { color: theme.colors.destructive }]}
          >
            {errorMessage}
          </Text>
        ) : null}

        {tab === "rewrite" ? (
          <View style={styles.section}>
            <MobileInput
              testID="doc-ai-rewrite-input"
              value={rewritePrompt}
              onChangeText={setRewritePrompt}
              placeholder={t("mobile.doc.aiRewritePlaceholder")}
              multiline
            />
            <View style={styles.scopeRow}>
              <Text
                testID="doc-ai-outbound-scope-notice"
                maxFontSizeMultiplier={1.2}
                style={[styles.scopeText, { color: theme.colors.mutedForeground }]}
              >
                {includeDocContext
                  ? t("outboundScope.withContext", { chars: MAX_MOBILE_REWRITE_CONTEXT_CHARS })
                  : t("outboundScope.selectionOnly")}
              </Text>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: includeDocContext }}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  setIncludeDocContext((prev) => !prev);
                }}
                style={styles.scopeToggle}
                testID="doc-ai-include-context-toggle"
              >
                <View
                  style={[
                    styles.checkbox,
                    {
                      borderColor: includeDocContext ? theme.colors.actionTint : theme.colors.surfaceRim,
                      backgroundColor: includeDocContext ? theme.colors.actionTint : "transparent",
                    },
                  ]}
                />
                <Text
                  maxFontSizeMultiplier={1.2}
                  style={[styles.scopeToggleLabel, { color: theme.colors.foreground }]}
                >
                  {t("outboundScope.includeContextToggle")}
                </Text>
              </Pressable>
            </View>
            <View style={styles.rowActions}>
              <MobileButton
                testID="doc-ai-rewrite-submit-btn"
                variant="primary"
                size="md"
                loading={streaming}
                disabled={!quote}
                label={streaming ? t("mobile.doc.aiRewriteStreaming") : t("mobile.doc.aiRewriteSubmit")}
                onPress={handleRunRewrite}
              />
              {streaming ? (
                <MobileButton
                  testID="doc-ai-cancel-btn"
                  variant="secondary"
                  size="md"
                  label={t("mobile.common.cancel")}
                  onPress={cancelInFlight}
                />
              ) : null}
            </View>
            {rewrittenText ? (
              <View testID="doc-ai-diff-preview" style={styles.diffWrap}>
                <ThreadDiffPreview
                  oldText={quote}
                  newText={rewrittenText}
                  additions={1}
                  deletions={1}
                  title={t("mobile.doc.aiRewriteDiffTitle")}
                />
                {!streaming ? (
                  <View style={styles.rowActions}>
                    <MobileButton
                      testID="doc-ai-copy-candidate-btn"
                      variant="secondary"
                      size="md"
                      label={candidateCopied ? t("editor.aiCandidateCopied") : t("editor.aiCopyCandidate")}
                      onPress={handleCopyCandidate}
                    />
                    <MobileButton
                      testID="doc-ai-apply-btn"
                      variant="primary"
                      size="md"
                      loading={applying}
                      label={t("mobile.doc.aiRewriteApply")}
                      onPress={() => void handleApplyRewrite()}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {tab === "ask" ? (
          <View style={styles.section}>
            <MobileInput
              testID="doc-ai-ask-input"
              value={askPrompt}
              onChangeText={setAskPrompt}
              placeholder={t("mobile.doc.aiAskPlaceholder")}
              multiline
            />
            <View style={styles.rowActions}>
              <MobileButton
                testID="doc-ai-ask-submit-btn"
                variant="primary"
                size="md"
                loading={streaming}
                disabled={!askPrompt.trim() || !quote}
                label={streaming ? t("mobile.doc.aiAskStreaming") : t("mobile.doc.aiAskSubmit")}
                onPress={handleRunAsk}
              />
              {streaming ? (
                <MobileButton
                  testID="doc-ai-cancel-btn"
                  variant="secondary"
                  size="md"
                  label={t("mobile.common.cancel")}
                  onPress={cancelInFlight}
                />
              ) : null}
            </View>
            {askAnswer ? (
              <View
                testID="doc-ai-ask-answer"
                style={[
                  styles.answerCard,
                  {
                    backgroundColor: theme.colors.subtleSurface,
                    borderColor: theme.colors.surfaceRim,
                    borderRadius: theme.radii.card,
                  },
                ]}
              >
                <NativeRichText markdown={askAnswer} usePaperPalette={false} />
              </View>
            ) : null}
          </View>
        ) : null}

      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingBottom: 16 },
  quoteCard: { borderLeftWidth: 3, paddingHorizontal: 12, paddingVertical: 10 },
  quoteText: { fontSize: 14.5, lineHeight: 20, fontStyle: "italic" },
  section: { gap: 12 },
  rowActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  diffWrap: { gap: 10 },
  answerCard: { padding: 12, borderWidth: StyleSheet.hairlineWidth },
  scopeRow: { gap: 6 },
  scopeText: { fontSize: 12, lineHeight: 16 },
  scopeToggle: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 },
  checkbox: { width: 16, height: 16, borderRadius: 4, borderWidth: 1.5 },
  scopeToggleLabel: { fontSize: 12.5, lineHeight: 17 },
  errorText: { fontSize: 13.5, lineHeight: 19, fontWeight: "500" },
});
