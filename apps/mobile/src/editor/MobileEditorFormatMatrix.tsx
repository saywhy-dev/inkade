import type {
  HighlightColor,
  MobileCanvasSelectionState,
  MobileEditorCommand,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  FORMAT_MATRIX_HIGHLIGHT_COLORS,
  resolveActiveHighlightColor,
  resolveFormatMatrixKeycapAppearance,
  type FormatMatrixKeycapAppearance,
  type FormatMatrixTileZone,
} from "./FormatMatrixKeycap.tsx";
import {
  FormatMatrixBlocksRow,
  FormatMatrixHighlightRow,
  FormatMatrixInlineRow,
  FormatMatrixInsertRow,
  FormatMatrixKeyLoopRow,
} from "./FormatMatrixRows.tsx";

export {
  FORMAT_MATRIX_HIGHLIGHT_COLORS,
  resolveActiveHighlightColor,
  resolveFormatMatrixKeycapAppearance,
  type FormatMatrixKeycapAppearance,
  type FormatMatrixTileZone,
};

export interface MobileEditorFormatMatrixProps {
  readonly visible: boolean;
  readonly selection: MobileCanvasSelectionState | null;
  readonly onExecCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ) => void;
  readonly onOpenTrigger: (kind: "wikilink" | "tag" | "slash") => void;
  readonly testID?: string | undefined;
}

/**
 * Bear 2 tactile 4×6 physical keycap format deck docked flush beneath the keyboard toolbar
 * in Edit Mode. Preserves Bridge v2 IME suppression (`set_ime_suppressed`), protruding `S̶`
 * strikethrough bar, generous `>= 44×44dp` swatch hit targets, and single active swatch rings.
 */
export function MobileEditorFormatMatrix({
  visible,
  selection,
  onExecCommand,
  onOpenTrigger,
  testID,
}: MobileEditorFormatMatrixProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [preferredHighlight, setPreferredHighlight] = useState<HighlightColor>("amber");

  if (!visible) return null;

  const activeMarks = new Set(selection?.activeMarks ?? []);
  const activeBlock = selection?.activeBlock ?? null;
  const activeHighlightColor = resolveActiveHighlightColor(selection, preferredHighlight);
  const deckBg = theme.isDark ? "#111215" : "#ECEEF2";

  const fireCommand = (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onExecCommand(command, payload);
  };

  return (
    <View
      testID={testID ?? "editor-format-matrix"}
      accessibilityLabel={t("mobile.editor.formatMatrixTitle")}
      style={[
        styles.container,
        {
          backgroundColor: deckBg,
          borderTopColor: theme.colors.surfaceRim,
          paddingBottom: Math.max(insets.bottom, 10),
        },
      ]}
    >
      <View style={styles.grid}>
        <FormatMatrixInlineRow
          activeBlock={activeBlock}
          activeMarks={activeMarks}
          onFireCommand={fireCommand}
        />
        <FormatMatrixBlocksRow
          activeBlock={activeBlock}
          activeMarks={activeMarks}
          onFireCommand={fireCommand}
          onOpenWikilink={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenTrigger("wikilink");
          }}
        />
        <FormatMatrixInsertRow onFireCommand={fireCommand} />
        <FormatMatrixHighlightRow
          activeHighlightColor={activeHighlightColor}
          onToggleHighlight={() => fireCommand("toggle_highlight", { color: preferredHighlight })}
          onSelectHighlight={(color) => {
            setPreferredHighlight(color);
            fireCommand("toggle_highlight", { color });
          }}
        />
        <FormatMatrixKeyLoopRow selection={selection} onFireCommand={fireCommand} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: "100%",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingTop: 8,
  },
  grid: { gap: 6 },
});
