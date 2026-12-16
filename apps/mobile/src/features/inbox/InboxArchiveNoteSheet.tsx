import { resolveDocumentDisplayTitle, type DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBottomSheet,
  MobileButton,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface InboxArchiveNoteSheetProps {
  readonly visible: boolean;
  readonly document: DocumentSummary | null;
  readonly saving?: boolean | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly onSave: (doc: DocumentSummary, noteMarkdown: string | null) => Promise<boolean | void>;
  readonly onClose: () => void;
}

/**
 * Single-layer bottom sheet allowing users to leave an optional retention memo
 * right after archiving an Inbox item, keeping parity with Web's InboxArchiveNoteDialog.
 */
export function InboxArchiveNoteSheet({
  visible,
  document,
  saving = false,
  errorMessage,
  onSave,
  onClose,
}: InboxArchiveNoteSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [draft, setDraft] = useState("");
  const [internalError, setInternalError] = useState<string | null>(null);
  const resolvedError = errorMessage ?? internalError;

  useEffect(() => {
    setDraft(document?.triage?.noteMarkdown ?? "");
    if (!visible) {
      setInternalError(null);
    }
  }, [document?.id, document?.triage?.noteMarkdown, visible]);

  const title = document
    ? resolveDocumentDisplayTitle(document, t("document.untitledPlaceholder"))
    : "";

  const handleSave = (): void => {
    if (!document || saving) return;
    setInternalError(null);
    const trimmed = draft.trim();
    void Promise.resolve(onSave(document, trimmed.length > 0 ? trimmed : null))
      .then((ok) => {
        if (ok === false) {
          setInternalError(t("document.actionFailed"));
        }
      })
      .catch((err: unknown) => {
        setInternalError(err instanceof Error && err.message ? err.message : t("document.actionFailed"));
      });
  };

  return (
    <MobileBottomSheet
      visible={visible && document !== null}
      onClose={saving ? () => undefined : onClose}
      detent="compact"
      scrollable={false}
      dismissOnBackdropPress={!saving}
      title={t("inbox.archiveNoteDialogTitle")}
      testID="inbox-archive-note-sheet"
    >
      <View style={styles.body}>
        <Text
          maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
          style={[styles.desc, { color: theme.colors.mutedForeground }]}
        >
          {t("inbox.archiveNoteDialogDesc", { title })}
        </Text>

        <TextInput
          testID="inbox-archive-note-input"
          value={draft}
          onChangeText={(text) => {
            setDraft(text);
            if (internalError) setInternalError(null);
          }}
          multiline
          placeholder={t(MOBILE_NATIVE_I18N_KEYS.inbox.archiveNotePlaceholder)}
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          autoFocus
          style={[
            styles.input,
            {
              color: theme.colors.foreground,
              backgroundColor: theme.colors.subtleSurface,
              borderColor: theme.colors.surfaceRim,
              borderRadius: theme.radii.control,
            },
          ]}
        />

        {resolvedError ? (
          <View
            testID="inbox-archive-note-error"
            style={[
              styles.errorBox,
              {
                backgroundColor: theme.colors.destructiveSubtle,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <Text style={[styles.errorText, { color: theme.colors.destructive }]}>
              {resolvedError}
            </Text>
          </View>
        ) : null}

        <View style={styles.actions}>
          <MobileButton
            testID="inbox-archive-note-save-btn"
            variant="primary"
            size="lg"
            fullWidth
            loading={saving}
            label={t("inbox.archiveNoteSave")}
            onPress={handleSave}
          />
          <MobileButton
            testID="inbox-archive-note-cancel-btn"
            variant="secondary"
            size="md"
            fullWidth
            disabled={saving}
            label={t(MOBILE_NATIVE_I18N_KEYS.common.cancel)}
            onPress={onClose}
          />
        </View>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12, paddingBottom: 12 },
  desc: { fontSize: 14, lineHeight: 19 },
  input: {
    minHeight: 88,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 20,
    borderWidth: StyleSheet.hairlineWidth,
    textAlignVertical: "top",
  },
  errorBox: { paddingHorizontal: 12, paddingVertical: 10 },
  errorText: { fontSize: 13.5, lineHeight: 18, fontWeight: "500" },
  actions: { gap: 8, paddingTop: 4 },
});
