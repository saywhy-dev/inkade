import { MOBILE_CAPTURE_MORPH_MODES } from "@inkade/core";
import { useRouter, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCaptureSubmission } from "../src/capture/useCaptureSubmission.ts";
import type { CaptureMediaAdapter } from "../src/capture/native-media-adapter.ts";
import { NativeGlassCanvasHost } from "../src/components/native/index.ts";
import { useActiveKeyboardHeight } from "../src/editor/useActiveKeyboardHeight.ts";
import { CaptureAccessoryToolbar } from "../src/features/capture/CaptureAccessoryToolbar.tsx";
import { CaptureComposerBody } from "../src/features/capture/CaptureComposerBody.tsx";
import { CaptureModalHeader } from "../src/features/capture/CaptureModalHeader.tsx";
import { CaptureTriggerBar } from "../src/features/capture/CaptureTriggerBar.tsx";
import { KeyboardStickyAdapter } from "../src/features/capture/KeyboardStickyAdapter.tsx";
import { resolveCaptureScrollPaddingBottom } from "../src/features/capture/capture-helpers.ts";
import { useCaptureEditorState } from "../src/features/capture/useCaptureEditorState.ts";
import { isCaptureClipUrlMode } from "../src/lib/capture-intent.ts";
import { useCaptureScopeKey } from "../src/shell/activity-recovery.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../src/theme/tokens.ts";

export interface CaptureModalScreenProps {
  readonly mediaAdapter?: Partial<CaptureMediaAdapter> | undefined;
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
  const clipUrlMode = isCaptureClipUrlMode(submission.form.mode, submission.form.target);
  return (
    <View pointerEvents="box-none" style={styles.floatingBottomOverlay}>
      <KeyboardStickyAdapter offset={{ closed: 0, opened: bottomInset }}>
        <View pointerEvents="box-none" style={{ paddingBottom: bottomInset }}>
          {clipUrlMode ? null : (
            <CaptureTriggerBar
              trigger={editor.activeTrigger}
              onSelectValue={editor.handleSelectTriggerSuggestion}
              onDismiss={() => {
                if (editor.activeTrigger) editor.setTriggerDismissedAt(editor.activeTrigger.rangeFrom);
              }}
            />
          )}
          <CaptureAccessoryToolbar
            mode={submission.form.mode}
            target={submission.form.target}
            selectedSpaceName={selectedSpace?.name}
            selectedSpaceColor={resolveSpaceColor(selectedSpace?.color)}
            optionsExpanded={editor.optionsExpanded}
            isPreview={editor.isPreview}
            mediaBusyAction={submission.mediaBusyAction}
            isVoiceRecording={submission.isVoiceRecording}
            onToggleSpaceOptions={() => editor.setOptionsExpanded((prev) => !prev)}
            onCommand={editor.handleToolbarCommand}
            onTogglePreview={() => editor.setIsPreview((prev) => !prev)}
            onPickPhoto={() => void submission.handlePickPhoto()}
            onPickFile={() => void submission.handlePickFile()}
            onToggleVoice={() => void submission.handleToggleVoice()}
          />
        </View>
      </KeyboardStickyAdapter>
    </View>
  );
}

export default function CaptureModalScreen(props: CaptureModalScreenProps = {}): React.ReactElement {
  const scope = useCaptureScopeKey();
  return <CaptureComposer key={scope} {...props} />;
}

function CaptureComposer({ mediaAdapter }: CaptureModalScreenProps): React.ReactElement {
  const router = useRouter();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connection = useAppStore((s) => s.connection);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const isOnline = useAppStore((s) => s.isOnline);
  const keyboardHeight = useActiveKeyboardHeight();

  const params = useLocalSearchParams<{
    target?: string;
    url?: string;
    text?: string;
    title?: string;
    spaceId?: string;
    shareHandle?: string;
  }>();

  useEffect(() => {
    if (sessionMode === "local_only") return;
    if (sessionMode === "auth_expired") {
      router.replace("/connect?mode=reauth");
      return;
    }
    if (connection.status === "unconfigured" || connection.status === "error") {
      router.replace("/connect");
    }
  }, [router, connection.status, sessionMode]);

  const submission = useCaptureSubmission(
    {
      target: typeof params.target === "string" ? params.target : undefined,
      url: typeof params.url === "string" ? params.url : undefined,
      text: typeof params.text === "string" ? params.text : undefined,
      title: typeof params.title === "string" ? params.title : undefined,
      spaceId: typeof params.spaceId === "string" ? params.spaceId : undefined,
      shareHandle: typeof params.shareHandle === "string" ? params.shareHandle : undefined,
    },
    { mediaAdapter },
  );
  const editor = useCaptureEditorState({
    form: submission.form,
    hasIncomingUrl: submission.hasIncomingUrl,
    hasIncomingText: submission.hasIncomingText,
    setField: submission.setField,
    selectMorphMode: submission.selectMorphMode,
  });

  const clipUrlMode = isCaptureClipUrlMode(submission.form.mode, submission.form.target);
  const isLocalOnly = sessionMode === "local_only";
  const hasTaskTitle =
    submission.form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Task &&
    submission.form.title.trim().length > 0;
  const canSave =
    !submission.submitting &&
    (isLocalOnly || (connection.status === "connected" && !sessionExpired)) &&
    (clipUrlMode
      ? !isLocalOnly && submission.form.url.trim().length > 0
      : submission.form.content.trim().length > 0 ||
        hasTaskTitle ||
        submission.hasStagedShareAttachment ||
        submission.isVoiceRecording ||
        submission.hasQueuedVoice);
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
        mode={submission.form.mode}
        target={submission.form.target}
        canSave={canSave}
        submitting={submission.submitting}
        onDismiss={submission.dismissCapture}
        onSelectMode={editor.handleSelectCaptureMorph}
        onSubmit={() => void submission.handleSubmit()}
      />
      <CaptureComposerBody
        form={submission.form}
        isOnline={isOnline}
        isPreview={editor.isPreview}
        optionsExpanded={editor.optionsExpanded}
        clipboardUrl={submission.clipboardUrl}
        visibleSpaces={submission.visibleSpaces}
        selectedSpace={selectedSpace}
        defaultSpaceId={submission.defaultSpaceId}
        hasIncomingUrl={submission.hasIncomingUrl}
        hasIncomingText={submission.hasIncomingText}
        scrollPaddingBottom={resolveCaptureScrollPaddingBottom(
          submission.form.target,
          insets.bottom,
          keyboardHeight,
        )}
        mediaBusyAction={submission.mediaBusyAction}
        isVoiceRecording={submission.isVoiceRecording}
        hasQueuedVoice={submission.hasQueuedVoice}
        failedItems={submission.failedItems}
        contentInputRef={editor.contentInputRef}
        onSetField={submission.setField}
        onSelectTarget={(nextTarget) => submission.setField("target", nextTarget)}
        onToggleOptions={() => editor.setOptionsExpanded((prev) => !prev)}
        onSelectSpace={submission.setSelectedSpaceId}
        onApplyClipboardUrl={submission.applyClipboardUrl}
        onChangeContent={(next) => {
          submission.setField("content", next);
          editor.setTriggerDismissedAt(null);
        }}
        onChangeSelection={editor.setSelection}
        onSelectTemplate={submission.handleSelectTemplate}
        onDiscardQueuedVoice={() => void submission.handleDiscardQueuedVoice()}
        onRetryFailedItem={submission.handleRetryFailedItem}
        onDismissFailedItem={submission.handleDismissFailedItem}
      />
    </NativeGlassCanvasHost>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  floatingBottomOverlay: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 40 },
});
