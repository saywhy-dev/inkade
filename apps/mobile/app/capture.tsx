import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCaptureSubmission } from "../src/capture/useCaptureSubmission.ts";
import { NativeGlassCanvasHost } from "../src/components/native/index.ts";
import { useActiveKeyboardHeight } from "../src/editor/useActiveKeyboardHeight.ts";
import { CaptureAccessoryToolbar } from "../src/features/capture/CaptureAccessoryToolbar.tsx";
import { CaptureComposerBody } from "../src/features/capture/CaptureComposerBody.tsx";
import { CaptureModalHeader } from "../src/features/capture/CaptureModalHeader.tsx";
import { CaptureTriggerBar } from "../src/features/capture/CaptureTriggerBar.tsx";
import { KeyboardStickyAdapter } from "../src/features/capture/KeyboardStickyAdapter.tsx";
import { useCaptureEditorState } from "../src/features/capture/useCaptureEditorState.ts";
import type { CaptureTarget } from "../src/lib/capture-intent.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../src/theme/tokens.ts";

function resolveScrollPaddingBottom(
  target: CaptureTarget,
  bottomInset: number,
  keyboardHeight: number,
): number {
  if (target === "clip") return Math.max(bottomInset, 16) + 28;
  if (keyboardHeight > 0) return keyboardHeight + 132;
  return Math.max(bottomInset, 16) + 124;
}

function CaptureBottomOverlay({
  bottomInset,
  submission,
  editor,
  selectedSpace,
}: {
  readonly bottomInset: number;
  readonly submission: ReturnType<typeof useCaptureSubmission>;
  readonly editor: ReturnType<typeof useCaptureEditorState>;
  readonly selectedSpace: ReturnType<typeof useCaptureSubmission>["visibleSpaces"][number] | null;
}): React.ReactElement | null {
  if (submission.form.target === "clip") return null;
  return (
    <View pointerEvents="box-none" style={styles.floatingBottomOverlay}>
      <KeyboardStickyAdapter offset={{ closed: 0, opened: bottomInset }}>
        <View pointerEvents="box-none" style={{ paddingBottom: bottomInset }}>
          <CaptureTriggerBar
            trigger={editor.activeTrigger}
            onSelectValue={editor.handleSelectTriggerSuggestion}
            onDismiss={() => {
              if (editor.activeTrigger) editor.setTriggerDismissedAt(editor.activeTrigger.rangeFrom);
            }}
          />
          <CaptureAccessoryToolbar
            target={submission.form.target}
            selectedSpaceName={selectedSpace?.name}
            selectedSpaceColor={resolveSpaceColor(selectedSpace?.color)}
            optionsExpanded={editor.optionsExpanded}
            isPreview={editor.isPreview}
            onSelectTarget={editor.handleSelectCaptureTarget}
            onToggleSpaceOptions={() => editor.setOptionsExpanded((prev) => !prev)}
            onCommand={editor.handleToolbarCommand}
            onTogglePreview={() => editor.setIsPreview((prev) => !prev)}
          />
        </View>
      </KeyboardStickyAdapter>
    </View>
  );
}

export default function CaptureModalScreen(): React.ReactElement {
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const keyboardHeight = useActiveKeyboardHeight();

  const params = useLocalSearchParams<{
    target?: string;
    url?: string;
    text?: string;
    title?: string;
    spaceId?: string;
    voice?: string;
  }>();
  const isVoiceMode = params.voice === "1" || params.voice === "true";

  useEffect(() => {
    if (connection.status === "unconfigured" || connection.status === "error") {
      router.replace("/connect");
    }
  }, [connection.status]);

  const dismissCapture = useCallback((): void => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/daily");
  }, []);

  const submission = useCaptureSubmission({
    target: typeof params.target === "string" ? params.target : undefined,
    url: typeof params.url === "string" ? params.url : undefined,
    text: typeof params.text === "string" ? params.text : undefined,
    title: typeof params.title === "string" ? params.title : undefined,
    spaceId: typeof params.spaceId === "string" ? params.spaceId : undefined,
  });
  const editor = useCaptureEditorState({
    form: submission.form,
    hasIncomingUrl: submission.hasIncomingUrl,
    hasIncomingText: submission.hasIncomingText,
    setField: submission.setField,
    selectTarget: submission.selectTarget,
  });

  const canSave =
    !submission.submitting &&
    connection.status === "connected" &&
    (submission.form.target === "clip"
      ? submission.form.url.trim().length > 0
      : submission.form.content.trim().length > 0);
  const selectedSpace = useMemo(
    () => submission.visibleSpaces.find((sp) => sp.id === submission.defaultSpaceId) ?? null,
    [submission.defaultSpaceId, submission.visibleSpaces],
  );

  return (
    <NativeGlassCanvasHost
      style={[styles.container, { backgroundColor: theme.colors.canvas }]}
      overlay={
        <CaptureBottomOverlay
          bottomInset={insets.bottom}
          submission={submission}
          editor={editor}
          selectedSpace={selectedSpace}
        />
      }
    >
      <CaptureModalHeader
        topInset={insets.top}
        target={submission.form.target}
        canSave={canSave}
        submitting={submission.submitting}
        onDismiss={dismissCapture}
        onSelectTarget={editor.handleSelectCaptureTarget}
        onSubmit={() => void submission.handleSubmit()}
      />
      <CaptureComposerBody
        form={submission.form}
        isOnline={isOnline}
        isVoiceMode={isVoiceMode}
        isPreview={editor.isPreview}
        optionsExpanded={editor.optionsExpanded}
        clipboardUrl={submission.clipboardUrl}
        visibleSpaces={submission.visibleSpaces}
        selectedSpace={selectedSpace}
        defaultSpaceId={submission.defaultSpaceId}
        hasIncomingUrl={submission.hasIncomingUrl}
        hasIncomingText={submission.hasIncomingText}
        scrollPaddingBottom={resolveScrollPaddingBottom(submission.form.target, insets.bottom, keyboardHeight)}
        contentInputRef={editor.contentInputRef}
        onSetField={submission.setField}
        onSelectTarget={editor.handleSelectCaptureTarget}
        onToggleOptions={() => editor.setOptionsExpanded((prev) => !prev)}
        onSelectSpace={submission.setSelectedSpaceId}
        onApplyClipboardUrl={submission.applyClipboardUrl}
        onVoiceToggle={() => editor.handleToolbarCommand("voiceToggle")}
        onChangeContent={(next) => {
          submission.setField("content", next);
          editor.setTriggerDismissedAt(null);
        }}
        onChangeSelection={editor.setSelection}
      />
    </NativeGlassCanvasHost>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  floatingBottomOverlay: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 40 },
});
