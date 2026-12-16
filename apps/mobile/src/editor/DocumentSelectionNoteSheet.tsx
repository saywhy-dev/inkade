import type { HighlightColor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBottomSheet,
  MobileButton,
} from "../components/native/index.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface DocumentSelectionNoteSaveInput {
  readonly color: HighlightColor;
  readonly bodyMarkdown: string;
}

const NOTE_COLORS: readonly {
  readonly color: HighlightColor;
  readonly labelKey: (typeof MOBILE_NATIVE_I18N_KEYS.highlights)[keyof typeof MOBILE_NATIVE_I18N_KEYS.highlights];
}[] = [
  { color: "amber", labelKey: MOBILE_NATIVE_I18N_KEYS.highlights.colorAmber },
  { color: "emerald", labelKey: MOBILE_NATIVE_I18N_KEYS.highlights.colorEmerald },
  { color: "blue", labelKey: MOBILE_NATIVE_I18N_KEYS.highlights.colorBlue },
  { color: "rose", labelKey: MOBILE_NATIVE_I18N_KEYS.highlights.colorRose },
];

export interface DocumentSelectionNoteSheetProps {
  readonly visible: boolean;
  readonly quote: string;
  readonly onSave: (input: DocumentSelectionNoteSaveInput) => Promise<void>;
  readonly onClose: () => void;
}

/**
 * Craft-style selection note sheet: quotation preview, four highlight swatches, an optional
 * comment body, and one-tap Highlight Only / Save Note persistence.
 */
export function DocumentSelectionNoteSheet({
  visible,
  quote,
  onSave,
  onClose,
}: DocumentSelectionNoteSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [color, setColor] = useState<HighlightColor>("amber");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setColor("amber");
    setNote("");
    setSaving(false);
  }, [quote, visible]);

  const handleSave = (bodyMarkdown: string): void => {
    if (saving) return;
    setSaving(true);
    void Promise.resolve(onSave({ color, bodyMarkdown }))
      .catch(() => undefined)
      .finally(() => setSaving(false));
  };

  return (
    <MobileBottomSheet
      visible={visible && quote.trim().length > 0}
      onClose={saving ? () => undefined : onClose}
      detent="half"
      dismissOnBackdropPress={!saving}
      title={t(MOBILE_NATIVE_I18N_KEYS.doc.selectionNoteTitle)}
      testID="doc-selection-note-sheet"
    >
      <View style={styles.body}>
        <View
          style={[
            styles.quoteCard,
            {
              backgroundColor: theme.colors.subtleSurface,
              borderLeftColor: theme.colors.highlights[color].border,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Text
            testID="doc-selection-note-quote"
            numberOfLines={4}
            maxFontSizeMultiplier={1.3}
            style={[styles.quoteText, { color: theme.colors.foreground }]}
          >
            {quote.trim()}
          </Text>
        </View>

        <View style={styles.swatchRow}>
          {NOTE_COLORS.map((option) => {
            const selected = option.color === color;
            const swatch = theme.colors.highlights[option.color];
            return (
              <Pressable
                key={option.color}
                testID={`doc-selection-note-color-${option.color}`}
                accessibilityRole="button"
                accessibilityLabel={t(option.labelKey)}
                accessibilityHint={t(MOBILE_NATIVE_I18N_KEYS.doc.selectionNoteColorA11y)}
                accessibilityState={{ selected }}
                hitSlop={6}
                onPress={() => setColor(option.color)}
                style={({ pressed }) => [
                  styles.swatch,
                  {
                    backgroundColor: swatch.bg,
                    borderColor: selected ? swatch.border : theme.colors.hairline,
                    borderWidth: selected ? 2 : StyleSheet.hairlineWidth,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                {selected ? (
                  <View style={[styles.swatchDot, { backgroundColor: swatch.border }]} />
                ) : null}
              </Pressable>
            );
          })}
        </View>

        <TextInput
          testID="doc-selection-note-input"
          value={note}
          onChangeText={setNote}
          multiline
          placeholder={t(MOBILE_NATIVE_I18N_KEYS.doc.selectionNotePlaceholder)}
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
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

        <View style={styles.actions}>
          <MobileButton
            testID="doc-selection-note-save-btn"
            variant="primary"
            size="lg"
            fullWidth
            loading={saving}
            label={t(MOBILE_NATIVE_I18N_KEYS.doc.selectionNoteSave)}
            onPress={() => handleSave(note)}
          />
          <MobileButton
            testID="doc-selection-note-highlight-btn"
            variant="secondary"
            size="md"
            fullWidth
            disabled={saving}
            label={t(MOBILE_NATIVE_I18N_KEYS.doc.selectionNoteHighlightOnly)}
            onPress={() => handleSave("")}
          />
        </View>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingBottom: 12 },
  quoteCard: {
    borderLeftWidth: 3,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  quoteText: { fontSize: 15, lineHeight: 21, fontStyle: "italic" },
  swatchRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  swatch: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  swatchDot: { width: 10, height: 10, borderRadius: 5 },
  input: {
    minHeight: 88,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 20,
    borderWidth: StyleSheet.hairlineWidth,
    textAlignVertical: "top",
  },
  actions: { gap: 8, paddingTop: 2 },
});
