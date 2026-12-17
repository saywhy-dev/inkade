import { formatRelativeTime, type Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileRow,
  NativeInlineMarkdown,
  type MobileRowMetaItem,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import { resolveSearchResultRoute, type MobileSearchResultItem } from "./search-helpers.ts";

export interface SearchResultRowProps {
  readonly item: MobileSearchResultItem;
  readonly space: Space | undefined;
  readonly kindLabel: string;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
  readonly inset?: "none" | "screen" | undefined;
  readonly testID?: string | undefined;
  readonly onOpen?: (() => void) | undefined;
}

export function SearchResultRow({
  item,
  space,
  kindLabel,
  locale,
  hapticsEnabled,
  inset = "screen",
  testID,
  onOpen,
}: SearchResultRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const displayTitle = item.title || t("document.untitledPlaceholder");

  const meta: MobileRowMetaItem[] = [];
  if (space) {
    meta.push({
      key: "space",
      label: space.name,
      icon: (
        <View
          style={[
            styles.spaceDot,
            { backgroundColor: resolveSpaceColor(space.color) },
          ]}
        />
      ),
    });
  }
  meta.push({
    key: "kind",
    label: kindLabel,
  });
  if (item.updatedAt) {
    meta.push({
      key: "time",
      label: formatRelativeTime(item.updatedAt, { locale }),
    });
  }

  return (
    <MobileRow
      testID={testID ?? `search-result-${item.id}`}
      density="card"
      inset={inset}
      surface="canvas"
      title={displayTitle}
      subtitle={
        item.snippetMarkdown ? (
          <NativeInlineMarkdown
            text={item.snippetMarkdown}
            variant="secondary"
            numberOfLines={2}
            color={theme.colors.mutedForeground}
          />
        ) : undefined
      }
      meta={meta.slice(0, 3)}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onOpen?.();
        const route = resolveSearchResultRoute(item);
        // Search is a root-stack modal: jumping back into Tabs must dismiss to the existing
        // `(tabs)` instance instead of pushing a duplicate Tabs stack on top of it.
        if (route.startsWith("/(tabs)/")) router.dismissTo(route);
        else router.push(route);
      }}
    />
  );
}

const styles = StyleSheet.create({
  spaceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
});
