import { CORE_ENTITY_TYPES, formatRelativeTime, type Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useRouter } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileRow,
  NativeInlineMarkdown,
  type MobileRowMetaItem,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { usePrefetchMobileDocument } from "../../lib/mobile-doc-prefetch.ts";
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
  readonly onPressIn?: (() => void) | undefined;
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
  onPressIn,
}: SearchResultRowProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const prefetchDocument = usePrefetchMobileDocument();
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
      onPressIn={() => {
        if (onPressIn) {
          onPressIn();
          return;
        }
        if (
          (item.entityType === CORE_ENTITY_TYPES.byKey.Document || item.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) &&
          item.documentId
        ) {
          void prefetchDocument({
            documentId: item.documentId,
            spaceIdHint: item.spaceId,
            tagsHint: item.tags,
          });
        }
      }}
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
