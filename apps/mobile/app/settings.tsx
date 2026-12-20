import { useInkadeTranslation } from "@inkade/i18n";
import { useRouter, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileHeader, MobileScreen, ScrollEdgeMask } from "../src/components/native/index.ts";
import { SettingsHubContent } from "../src/features/settings/SettingsHubContent.tsx";
import { useMobileBackAction } from "../src/navigation/mobile-navigation.ts";
import { resolveSettingsRouteFromSection } from "../src/features/settings/settings-helpers.ts";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export default function NativeSettingsScreen(): React.ReactElement {
  const router = useRouter();
  const handleBack = useMobileBackAction();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connectionGate = useRequireMobileConnection();
  const params = useLocalSearchParams<{
    readonly section?: string | string[];
    readonly page?: string | string[];
  }>();
  const initialSection = firstParam(params.section) ?? firstParam(params.page);
  const lastForwardedRef = useRef<string | undefined>(undefined);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    if (!initialSection || initialSection === lastForwardedRef.current) return;
    lastForwardedRef.current = initialSection;
    const route = resolveSettingsRouteFromSection(initialSection);
    if (route) router.replace(route);
  }, [router, initialSection]);

  if (connectionGate) return connectionGate;

  return (
    <MobileScreen surface="grouped" testID="settings-hub-screen">
      <MobileHeader
        variant="detail"
        title={t("mobile.settings.title")}
        onBack={handleBack}
        bordered={scrolled}
      />

      <SettingsHubContent onScrolledChange={setScrolled} />

      {insets.bottom > 0 ? (
        <ScrollEdgeMask
          edge="bottom"
          testID="settings-bottom-safe-shield"
          color={theme.colors.groupedCanvas}
        />
      ) : null}
    </MobileScreen>
  );
}
