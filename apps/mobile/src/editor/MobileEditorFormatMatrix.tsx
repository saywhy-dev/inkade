import type { DocumentKind, HighlightColor } from "@inkade/core";
import type {
  MobileCanvasSelectionState,
  MobileCanvasTriggerKind,
  MobileEditorCommand,
} from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  resolveActiveHighlightColor,
  type FormatMatrixKeycapAppearance,
  type FormatMatrixTileZone,
} from "./FormatMatrixKeycap.tsx";
import {
  FormatMatrixBlocksRow,
  FormatMatrixHighlightRow,
  FormatMatrixInlineRow,
  FormatMatrixOutlineRow,
} from "./FormatMatrixRows.tsx";
import { DOCUMENT_KINDS } from "@inkade/core";

export {
  type FormatMatrixKeycapAppearance,
  type FormatMatrixTileZone,
};

export interface MobileEditorFormatMatrixProps {
  readonly visible: boolean;
  readonly docKind?: DocumentKind | undefined;
  readonly selection: MobileCanvasSelectionState | null;
  readonly onExecCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ) => void;
  readonly onOpenTrigger: (
    kind:
      | Extract<MobileCanvasTriggerKind, "wikilink">
      | Extract<MobileCanvasTriggerKind, "tag">
      | Extract<MobileCanvasTriggerKind, "slash">,
  ) => void;
  readonly testID?: string | undefined;
}

/**
 * Bear 2 tactile 3-row physical keycap format deck docked flush beneath the keyboard toolbar
 * in Edit Mode: inline headings/styles, context-aware blocks or Outline indent/outdent/focus row,
 * and highlight color swatches.
 */
export function MobileEditorFormatMatrix({
  visible,
  docKind = "article",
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
          paddingLeft: Math.max(insets.left, 10),
          paddingRight: Math.max(insets.right, 10),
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
        {docKind === DOCUMENT_KINDS.byKey.Outline ? (
          <FormatMatrixOutlineRow
            selection={selection}
            activeBlock={activeBlock}
            onFireCommand={fireCommand}
          />
        ) : (
          <FormatMatrixBlocksRow
            activeBlock={activeBlock}
            activeMarks={activeMarks}
            onFireCommand={fireCommand}
            onOpenWikilink={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onOpenTrigger("wikilink");
            }}
          />
        )}
        <FormatMatrixHighlightRow
          activeHighlightColor={activeHighlightColor}
          onToggleHighlight={() => fireCommand("toggle_highlight", { color: preferredHighlight })}
          onSelectHighlight={(color) => {
            setPreferredHighlight(color);
            fireCommand("toggle_highlight", { color });
          }}
          onBackspace={() => fireCommand("backspace")}
          onNewline={() => fireCommand("insert_newline")}
        />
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
