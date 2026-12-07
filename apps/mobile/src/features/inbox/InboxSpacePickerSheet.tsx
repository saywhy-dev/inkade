import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/bold/check-circle";
import React from "react";
import { StyleSheet, View } from "react-native";
import { MobileBottomSheet, MobileRow } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";

export interface InboxSpacePickerSheetProps {
  readonly visible: boolean;
  readonly spaces: readonly Space[];
  readonly currentSpaceId: SpaceId | null;
  readonly onClose: () => void;
  readonly onSelectSpace: (space: Space) => void;
}

export function InboxSpacePickerSheet({
  visible,
  spaces,
  currentSpaceId,
  onClose,
  onSelectSpace,
}: InboxSpacePickerSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="half"
      title={t("mobile.inbox.swipeMove")}
      testID="inbox-space-picker-sheet"
    >
      <View
        style={[
          styles.listCard,
          {
            backgroundColor: theme.colors.card,
            borderColor: theme.colors.border,
            borderWidth: theme.borderWidth,
            borderRadius: theme.radii.card,
          },
        ]}
      >
        {spaces.map((space, idx) => {
          const selected = space.id === currentSpaceId;
          return (
            <MobileRow
              key={space.id}
              testID={`inbox-move-space-${space.id}`}
              title={space.name}
              selected={selected}
              showDivider={idx < spaces.length - 1}
              leading={
                <View
                  style={[
                    styles.spaceDot,
                    { backgroundColor: resolveSpaceColor(space.color) },
                  ]}
                />
              }
              trailing={
                selected ? <CheckCircleIcon size={20} color={theme.colors.primary} /> : undefined
              }
              onPress={() => {
                onClose();
                onSelectSpace(space);
              }}
            />
          );
        })}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  listCard: {
    overflow: "hidden",
    marginBottom: 16,
  },
  spaceDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
});
