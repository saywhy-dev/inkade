import { router } from "expo-router";
import React, { useCallback, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileHeader, MobileScreen, ScrollEdgeMask } from "../../components/native/index.ts";
import { navigateBackOrFallback } from "../../navigation/mobile-navigation.ts";
import { useRequireMobileConnection } from "../../shell/useRequireMobileConnection.tsx";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export function navigateSettingsBack(fallbackPath: "/settings" | "/(tabs)/daily" = "/settings"): void {
  navigateBackOrFallback(router, fallbackPath);
}

/**
 * Shared Stack sub-route container for Settings detail pages (`MobileScreen surface="grouped"`,
 * `MobileHeader variant="detail"`, scrollable padded body, and bottom safe edge mask).
 */
export function SettingsSubScreenShell({
  title,
  subtitle,
  testID,
  fallbackBackPath = "/settings",
  children,
}: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly testID: string;
  readonly fallbackBackPath?: "/settings" | "/(tabs)/daily" | undefined;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connectionGate = useRequireMobileConnection();
  const [scrolled, setScrolled] = useState(false);

  const handleScroll = useCallback((evt: NativeSyntheticEvent<NativeScrollEvent>): void => {
    setScrolled(evt.nativeEvent.contentOffset.y > 4);
  }, []);

  if (connectionGate) return connectionGate;

  const bottomPad = insets.bottom > 0 ? insets.bottom + 36 : 48;

  return (
    <MobileScreen surface="grouped" testID={testID}>
      <MobileHeader
        variant="detail"
        title={title}
        subtitle={subtitle}
        bordered={scrolled}
        onBack={() => navigateSettingsBack(fallbackBackPath)}
      />
      <ScrollView
        style={styles.scroll}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          {
            paddingHorizontal: theme.spacing.screenX,
            paddingBottom: bottomPad,
          },
        ]}
      >
        {children}
      </ScrollView>
      {insets.bottom > 0 ? (
        <ScrollEdgeMask edge="bottom" color={theme.colors.groupedCanvas} />
      ) : null}
    </MobileScreen>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { paddingTop: 14, gap: 20 },
});
