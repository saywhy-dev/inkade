import {
  formatHostDisplayName,
  truncateText,
  type DocumentRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  MobileButton,
  MobileChip,
  MobileInput,
  MobileSegmentedControl,
  NativeRichText,
} from "../components/native/index.ts";
import { ThreadDiffPreview } from "../features/threads/ThreadDiffPreview.tsx";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { DocumentSelectionAnchor } from "./useDocumentActions.ts";

export type DocumentAiAdeTab = "rewrite" | "ask" | "ade";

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
    readonly prefixContext?: string | undefined;
    readonly suffixContext?: string | undefined;
  }) => Promise<boolean>;
  readonly onClearSelection: () => void;
  readonly onRestoreSelection?: (() => void) | undefined;
  readonly onClose: () => void;
}

const MAX_BRIDGE_PROMPT_CHARS = 4000;
const SUGGESTION_MODE_INSTRUCTION =
  "[Track Changes] Propose reviewable suggestions or change proposals only; do not directly overwrite or silently replace the document body.";

function buildDispatchTitle(
  displayTitle: string,
  quote: string,
  untitledFallback: string,
): string {
  const cleanTitle = displayTitle.trim() || untitledFallback;
  const shortQuote = quote.replace(/\s+/g, " ").trim().slice(0, 64);
  return shortQuote ? `@${cleanTitle} · ${shortQuote}` : `@${cleanTitle}`;
}

function buildMobileDispatchPrompt(input: {
  readonly document: DocumentRecord;
  readonly displayTitle: string;
  readonly quote: string;
  readonly prompt: string;
  readonly adeKind?: string | undefined;
  readonly suggestionMode: boolean;
  readonly untitledFallback: string;
}): string {
  const title = input.displayTitle.trim() || input.untitledFallback;
  const lines = [
    `Work on this selection dispatched from Inkade (document: "${title}"):`,
    "",
    `> ${input.quote}`,
    "",
    "## Inkade Callback Coordinates",
    "- targetEntityType: document",
    `- targetEntityId: ${input.document.id}`,
    `- resourceUri: inkade://entity/document/${input.document.id}`,
    `- spaceId: ${input.document.spaceId}`,
  ];
  if (input.adeKind) lines.push(`- adeKind: ${input.adeKind}`);
  const trimmedPrompt = input.prompt.trim();
  if (trimmedPrompt) lines.push("", "## Additional instructions", trimmedPrompt);
  if (input.suggestionMode) lines.push("", `- ${SUGGESTION_MODE_INSTRUCTION}`);
  return lines.join("\n");
}

function resolveAiAdeTitle(
  tab: DocumentAiAdeTab,
  t: (key: "mobile.doc.dispatchAdeTitle" | "mobile.doc.aiAskTitle" | "mobile.doc.aiRewriteTitle") => string,
): string {
  if (tab === "ade") return t("mobile.doc.dispatchAdeTitle");
  if (tab === "ask") return t("mobile.doc.aiAskTitle");
  return t("mobile.doc.aiRewriteTitle");
}

export function DocumentAiAdeSheet({
  visible,
  initialTab,
  document,
  displayTitle,
  selection,
  onApplyRewrite,
  onClearSelection,
  onRestoreSelection,
  onClose,
}: DocumentAiAdeSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [tab, setTab] = useState<DocumentAiAdeTab>(initialTab);
  const [rewritePrompt, setRewritePrompt] = useState("");
  const [rewrittenText, setRewrittenText] = useState("");
  const [askPrompt, setAskPrompt] = useState("");
  const [askAnswer, setAskAnswer] = useState("");
  const [adePrompt, setAdePrompt] = useState("");
  const [selectedBridgeId, setSelectedBridgeId] = useState<string | null>(null);
  const [suggestionMode, setSuggestionMode] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const [applying, setApplying] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const bridgeSessionsQuery = useQuery({
    queryKey: inkadeQueryKeys.bridgeSessions({ status: "online" }),
    queryFn: () => {
      if (!sdkCtx?.client) return Promise.resolve([]);
      return sdkCtx.client.threadBindings.listBridgeSessions({ status: "online" });
    },
    enabled: Boolean(sdkCtx?.client) && visible && tab === "ade",
  });
  const onlineBridgeSessions = useMemo(
    () => bridgeSessionsQuery.data ?? [],
    [bridgeSessionsQuery.data],
  );
  const selectedBridge = useMemo(
    () =>
      onlineBridgeSessions.find((session) => session.id === selectedBridgeId) ??
      onlineBridgeSessions[0] ??
      null,
    [onlineBridgeSessions, selectedBridgeId],
  );

  useEffect(() => {
    setTab(initialTab);
    setRewritePrompt("");
    setRewrittenText("");
    setAskPrompt("");
    setAskAnswer("");
    setAdePrompt("");
    setSelectedBridgeId(null);
    setSuggestionMode(true);
    setErrorMessage(null);
    setStreaming(false);
    setApplying(false);
    setDispatching(false);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [initialTab, selection?.documentId, selection?.quote, visible]);

  const quote = selection?.quote?.trim() ?? "";

  const tabOptions = useMemo(
    () => [
      { value: "rewrite", label: t("mobile.doc.aiRewriteTitle") },
      { value: "ask", label: t("mobile.doc.aiAskTitle") },
      { value: "ade", label: t("mobile.doc.dispatchAdeTitle") },
    ],
    [t],
  );

  const cancelInFlight = (): void => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setStreaming(false);
    onRestoreSelection?.();
  };

  const handleDismiss = (): void => {
    if (streaming) cancelInFlight();
    if (!applying && !dispatching) {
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
      setErrorMessage(t("mobile.doc.aiRewriteError"));
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);
    setErrorMessage(null);
    args.resetOutput();
    try {
      await args.execute(controller.signal);
    } catch (err) {
      onRestoreSelection?.();
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      setErrorMessage(t("mobile.doc.aiRewriteError"));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setStreaming(false);
    }
  };

  const handleRunRewrite = (): void => {
    if (!quote) {
      setErrorMessage(t("mobile.doc.aiRewriteEmpty"));
      return;
    }
    const client = sdkCtx?.client;
    if (!client) {
      setErrorMessage(t("mobile.doc.aiRewriteError"));
      return;
    }
    void runStreamingTask({
      resetOutput: () => setRewrittenText(""),
      execute: async (signal) => {
        const result = await client.ai.rewriteStream(
          {
            documentId: document.id,
            action: "polish",
            ...(rewritePrompt.trim() ? { prompt: rewritePrompt.trim() } : {}),
            selectedText: quote,
            contextMarkdown: document.contentMarkdown.slice(0, 4000),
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

  const handleApplyRewrite = async (): Promise<void> => {
    if (!selection || !rewrittenText.trim() || applying) return;
    setApplying(true);
    setErrorMessage(null);
    try {
      const ok = await onApplyRewrite({
        documentId: document.id,
        originalText: selection.quote,
        rewrittenText: rewrittenText.trim(),
        prefixContext: selection.prefixContext,
        suffixContext: selection.suffixContext,
      });
      if (!ok) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setErrorMessage(t("mobile.doc.aiRewriteApplyFailed"));
        return;
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.doc.aiRewriteApplied"), tone: "success" });
      onClearSelection();
      onClose();
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setErrorMessage(t("mobile.doc.aiRewriteApplyFailed"));
    } finally {
      setApplying(false);
    }
  };

  const handleRunAsk = (): void => {
    const cleanPrompt = askPrompt.trim();
    if (!cleanPrompt || !quote) return;
    const client = sdkCtx?.client;
    if (!client) {
      setErrorMessage(t("mobile.doc.aiRewriteError"));
      return;
    }
    void runStreamingTask({
      resetOutput: () => setAskAnswer(""),
      execute: async (signal) => {
        const result = await client.ai.askStream(
          {
            question: `${cleanPrompt}\n\n> ${quote}`,
            context: { mode: "entities", documentIds: [document.id] },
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

  const handleDispatchAde = async (): Promise<void> => {
    if (!quote || dispatching) return;
    const client = sdkCtx?.client;
    if (!client) {
      setErrorMessage(t("mobile.doc.dispatchAdeFailed"));
      return;
    }
    setDispatching(true);
    setErrorMessage(null);
    try {
      const fullPrompt = buildMobileDispatchPrompt({
        document,
        displayTitle,
        quote,
        prompt: adePrompt,
        adeKind: selectedBridge?.adeKind,
        suggestionMode,
        untitledFallback: t("document.untitledPlaceholder"),
      });
      if (selectedBridge) {
        const binding = await client.threadBindings.upsert({
          target: { entityType: "document", entityId: document.id },
          spaceId: document.spaceId,
          anchor: {
            docTarget: `@doc:${document.id}`,
            selectionAnchor: {
              quote,
              ...(selection?.prefixContext ? { prefixContext: selection.prefixContext } : {}),
              ...(selection?.suffixContext ? { suffixContext: selection.suffixContext } : {}),
            },
          },
          adeKind: selectedBridge.adeKind,
          externalWorkspaceId: selectedBridge.workspacePath,
          externalThreadId: selectedBridge.externalThreadId,
          deepLink: null,
          title: buildDispatchTitle(displayTitle, quote, t("document.untitledPlaceholder")),
          status: "running",
          lastSummary: truncateText(fullPrompt, MAX_BRIDGE_PROMPT_CHARS, ""),
          unreadResult: false,
        });
        await client.threadBindings.steer(binding.id, {
          text: truncateText(fullPrompt, MAX_BRIDGE_PROMPT_CHARS),
          mode: "queued",
        });
        await Promise.all([
          ...inkadeInvalidations.threadBindingChanged(queryClient),
          ...inkadeInvalidations.wakeChanged(queryClient),
        ]).catch(() => {
          /* Best-effort cache refresh after online Bridge dispatch. */
        });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.doc.dispatchAdeSuccess"), tone: "success" });
      } else {
        await Clipboard.setStringAsync(fullPrompt);
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.doc.dispatchAdeCopied"), tone: "success" });
      }
      onClearSelection();
      onClose();
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      onRestoreSelection?.();
      setErrorMessage(t("mobile.doc.dispatchAdeFailed"));
    } finally {
      setDispatching(false);
    }
  };

  const titleText = resolveAiAdeTitle(tab, t);
  const adeTargetLabel = `@${displayTitle}`;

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
            setErrorMessage(null);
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
                  <MobileButton
                    testID="doc-ai-apply-btn"
                    variant="primary"
                    size="lg"
                    fullWidth
                    loading={applying}
                    label={t("mobile.doc.aiRewriteApply")}
                    onPress={() => void handleApplyRewrite()}
                  />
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

        {tab === "ade" ? (
          <View style={styles.section}>
            <View testID="doc-ade-target-badge" style={styles.targetRow}>
              <MobileChip label={adeTargetLabel} selected tone="accent" />
            </View>
            {onlineBridgeSessions.length > 0 ? (
              <View style={styles.kindRow}>
                {onlineBridgeSessions.map((session) => (
                  <MobileChip
                    key={session.id}
                    testID={`doc-ade-bridge-${session.id}`}
                    label={formatHostDisplayName(session.adeKind)}
                    selected={selectedBridge?.id === session.id}
                    onPress={() => setSelectedBridgeId(session.id)}
                  />
                ))}
              </View>
            ) : (
              <Text
                testID="doc-ade-copy-hint"
                style={[styles.copyHintText, { color: theme.colors.mutedForeground }]}
              >
                {t("mobile.doc.dispatchAdeCopyHint")}
              </Text>
            )}
            <View style={styles.kindRow}>
              <MobileChip
                testID="doc-ade-suggestion-toggle"
                label={
                  suggestionMode
                    ? t("agentControl.suggestionModeActive")
                    : t("agentControl.suggestionModeLabel")
                }
                selected={suggestionMode}
                onPress={() => setSuggestionMode((prev) => !prev)}
              />
            </View>
            <MobileInput
              testID="doc-ade-input"
              value={adePrompt}
              onChangeText={setAdePrompt}
              placeholder={t("mobile.doc.dispatchAdePlaceholder")}
              multiline
            />
            <MobileButton
              testID="doc-ade-submit-btn"
              variant="primary"
              size="lg"
              fullWidth
              loading={dispatching}
              disabled={!quote}
              label={
                selectedBridge
                  ? t("mobile.doc.dispatchAdeSubmit")
                  : t("mobile.doc.dispatchAdeSubmitCopy")
              }
              onPress={() => void handleDispatchAde()}
            />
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
  targetRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  kindRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  copyHintText: { fontSize: 12.5, lineHeight: 18 },
  errorText: { fontSize: 13.5, lineHeight: 19, fontWeight: "500" },
});
