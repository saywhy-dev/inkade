import type { TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileButton,
  NativeInlineMarkdown,
  NativeRichText,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface TaskDetailDetailsPatch {
  readonly title?: string;
  readonly descriptionMarkdown?: string;
}

export type OnUpdateTaskDetails = (
  task: TaskRecord,
  patch: TaskDetailDetailsPatch,
) => Promise<boolean> | boolean | void;

export interface TaskDetailEditableTitleProps {
  readonly task: TaskRecord;
  readonly isCompleted: boolean;
  readonly onSaveTitle?: ((nextTitle: string) => Promise<boolean>) | undefined;
}

/**
 * Editable task title block inside `TaskDetailSheet`: renders styled inline
 * markdown when idle and switches inline to a validated text editor on tap.
 */
export function TaskDetailEditableTitle({
  task,
  isCompleted,
  onSaveTitle,
}: TaskDetailEditableTitleProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.title);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleSave = async (): Promise<void> => {
    if (!onSaveTitle || saving) return;
    const trimmed = draft.trim();
    if (!trimmed || trimmed === task.title) {
      setDraft(task.title);
      setSaveError(null);
      setEditing(false);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const ok = await onSaveTitle(trimmed);
      if (ok) {
        setEditing(false);
      } else {
        setSaveError(t("tasks.detailSaveFailed"));
      }
    } catch (err) {
      setSaveError(err instanceof Error && err.message ? err.message : t("tasks.detailSaveFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (editing && onSaveTitle) {
    return (
      <View style={styles.editBlock}>
        <TextInput
          testID="task-detail-title-input"
          value={draft}
          onChangeText={(text) => {
            setDraft(text);
            if (saveError) setSaveError(null);
          }}
          placeholder={t("tasks.detailTitlePlaceholder")}
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          autoFocus
          style={[
            styles.titleInput,
            {
              color: theme.colors.foreground,
              backgroundColor: theme.colors.subtleSurface,
              borderColor: theme.colors.actionTint,
              borderRadius: theme.radii.control,
            },
          ]}
        />
        {saveError ? (
          <Text testID="task-detail-title-error" style={[styles.inlineError, { color: theme.colors.destructive }]}>
            {saveError}
          </Text>
        ) : null}
        <View style={styles.editActions}>
          <MobileButton
            testID="task-detail-title-cancel-btn"
            variant="ghost"
            size="sm"
            label={t(MOBILE_NATIVE_I18N_KEYS.common.cancel)}
            disabled={saving}
            onPress={() => {
              setDraft(task.title);
              setSaveError(null);
              setEditing(false);
            }}
          />
          <MobileButton
            testID="task-detail-title-save-btn"
            variant="primary"
            size="sm"
            label={t(MOBILE_NATIVE_I18N_KEYS.common.save)}
            loading={saving}
            disabled={draft.trim().length === 0}
            onPress={() => {
              void handleSave().then(undefined, () => undefined);
            }}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.titleViewRow}>
      <Pressable
        testID="task-detail-title-edit-trigger"
        disabled={!onSaveTitle}
        accessibilityRole={onSaveTitle ? "button" : "text"}
        accessibilityLabel={onSaveTitle ? t("tasks.detailTitleLabel") : undefined}
        onPress={() => {
          if (!onSaveTitle) return;
          setDraft(task.title);
          setEditing(true);
        }}
        style={styles.titleTrigger}
      >
        <NativeInlineMarkdown
          text={task.title}
          variant="prose"
          muted={isCompleted}
          selectable={!onSaveTitle}
          style={[
            styles.titleText,
            isCompleted
              ? { textDecorationLine: "line-through", color: theme.colors.mutedForeground }
              : undefined,
          ]}
        />
      </Pressable>
      {onSaveTitle ? (
        <MobileButton
          testID="task-detail-title-edit-btn"
          variant="ghost"
          size="sm"
          label={t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
          onPress={() => {
            setDraft(task.title);
            setEditing(true);
          }}
        />
      ) : null}
    </View>
  );
}

export interface TaskDetailEditableNotesProps {
  readonly noteMarkdown: string;
  readonly onSaveNotes?: ((nextNotes: string) => Promise<boolean>) | undefined;
}

/**
 * Editable task notes section inside `TaskDetailSheet`: renders markdown preview
 * when reading and switches to a multiline editor with Save/Cancel when editing.
 */
export function TaskDetailEditableNotes({
  noteMarkdown,
  onSaveNotes,
}: TaskDetailEditableNotesProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(noteMarkdown);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleSave = async (): Promise<void> => {
    if (!onSaveNotes || saving) return;
    if (draft === noteMarkdown) {
      setSaveError(null);
      setEditing(false);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const ok = await onSaveNotes(draft);
      if (ok) {
        setEditing(false);
      } else {
        setSaveError(t("tasks.detailSaveFailed"));
      }
    } catch (err) {
      setSaveError(err instanceof Error && err.message ? err.message : t("tasks.detailSaveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeaderRow}>
        <Text
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={[
            styles.sectionLabel,
            {
              fontSize: theme.typography.caption.fontSize,
              lineHeight: theme.typography.caption.lineHeight,
              color: theme.colors.mutedForeground,
            },
          ]}
        >
          {t("mobile.library.taskNotes")}
        </Text>
        {onSaveNotes && !editing ? (
          <MobileButton
            testID="task-detail-notes-edit-btn"
            variant="ghost"
            size="sm"
            label={t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
            onPress={() => {
              setDraft(noteMarkdown);
              setSaveError(null);
              setEditing(true);
            }}
          />
        ) : null}
      </View>

      {editing && onSaveNotes ? (
        <View style={styles.editBlock}>
          <TextInput
            testID="task-detail-notes-input"
            value={draft}
            onChangeText={(text) => {
              setDraft(text);
              if (saveError) setSaveError(null);
            }}
            multiline
            placeholder={t(MOBILE_NATIVE_I18N_KEYS.library.taskNotesPlaceholder)}
            placeholderTextColor={theme.colors.mutedForeground}
            cursorColor={theme.colors.actionTint}
            keyboardAppearance={theme.isDark ? "dark" : "light"}
            autoFocus
            style={[
              styles.notesInput,
              {
                color: theme.colors.foreground,
                backgroundColor: theme.colors.subtleSurface,
                borderColor: theme.colors.actionTint,
                borderRadius: theme.radii.control,
              },
            ]}
          />
          {saveError ? (
            <Text testID="task-detail-notes-error" style={[styles.inlineError, { color: theme.colors.destructive }]}>
              {saveError}
            </Text>
          ) : null}
          <View style={styles.editActions}>
            <MobileButton
              testID="task-detail-notes-cancel-btn"
              variant="ghost"
              size="sm"
              label={t(MOBILE_NATIVE_I18N_KEYS.common.cancel)}
              disabled={saving}
              onPress={() => {
                setDraft(noteMarkdown);
                setSaveError(null);
                setEditing(false);
              }}
            />
            <MobileButton
              testID="task-detail-notes-save-btn"
              variant="primary"
              size="sm"
              label={t(MOBILE_NATIVE_I18N_KEYS.common.save)}
              loading={saving}
              onPress={() => {
                void handleSave().then(undefined, () => undefined);
              }}
            />
          </View>
        </View>
      ) : (
        <Pressable
          testID="task-detail-notes-preview"
          disabled={!onSaveNotes}
          onPress={() => {
            if (!onSaveNotes) return;
            setDraft(noteMarkdown);
            setEditing(true);
          }}
          style={[
            styles.notesCard,
            { backgroundColor: theme.colors.subtleSurface, borderRadius: theme.radii.control },
          ]}
        >
          {noteMarkdown.length > 0 ? (
            <NativeRichText markdown={noteMarkdown} usePaperPalette={false} />
          ) : (
            <Text
              maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
              style={{
                fontSize: theme.typography.bodySecondary.fontSize,
                lineHeight: theme.typography.bodySecondary.lineHeight,
                color: theme.colors.mutedForeground,
              }}
            >
              {t(MOBILE_NATIVE_I18N_KEYS.library.taskNotesPlaceholder)}
            </Text>
          )}
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  titleViewRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  titleTrigger: { flex: 1 },
  titleText: { fontWeight: "600" },
  editBlock: { gap: 8 },
  inlineError: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  editActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  titleInput: {
    minHeight: 42,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
    borderWidth: StyleSheet.hairlineWidth,
  },
  section: { gap: 8 },
  sectionHeaderRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionLabel: { fontWeight: "600" },
  notesCard: { padding: 14, minHeight: 72 },
  notesInput: {
    minHeight: 96,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14.5,
    lineHeight: 20,
    borderWidth: StyleSheet.hairlineWidth,
    textAlignVertical: "top",
  },
});
