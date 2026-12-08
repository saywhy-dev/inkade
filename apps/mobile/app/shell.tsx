import { useInkadeTranslation } from "@inkade/i18n";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import { router } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { signOutMobileSession } from "../src/api/client.ts";
import {
  MobileActionButton,
  MobileModalHeader,
  type InfoRowItem,
} from "../src/components/MobileShellPrimitives.tsx";
import { ShellInfoCard } from "../src/features/shell-modal/ShellInfoCard.tsx";
import { ShellOfflineSearchCard } from "../src/features/shell-modal/ShellOfflineSearchCard.tsx";
import {
  ShellHapticsArchCard,
  ShellSyncCard,
} from "../src/features/shell-modal/ShellSyncAndHapticsCards.tsx";
import { formatPrincipalDisplayName } from "../src/lib/view-models.ts";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function NativeShellModalScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const connection = useAppStore((s) => s.connection);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const scrollViewRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const searchCardYRef = useRef(0);

  useEffect(() => {
    if (searchFocused && keyboardInset > 0) {
      scrollViewRef.current?.scrollTo({
        y: Math.max(0, searchCardYRef.current - 12),
        animated: true,
      });
    }
  }, [keyboardInset, searchFocused]);

  const connected = connection.status === "connected" ? connection : null;
  const whoami = connected?.whoami;
  const connectionRows: readonly InfoRowItem[] = [
    {
      key: "server",
      label: t("mobile.settings.serverUrlLabel"),
      value: connected?.baseUrl ?? t("common.none"),
      numberOfLines: 1,
    },
    {
      key: "principal",
      label: t("mobile.settings.principalLabel"),
      value: formatPrincipalDisplayName(whoami, t("common.none")),
    },
    {
      key: "permission",
      label: t("mobile.settings.permissionLabel"),
      value: whoami?.scope.permission ?? t("common.none"),
    },
    {
      key: "spaces",
      label: t("mobile.settings.visibleSpacesLabel"),
      value: String(whoami?.visibleSpaces.length ?? 0),
    },
  ];

  const dismissShell = (): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/daily");
    }
  };

  return (
    <KeyboardAvoidingView
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.ground,
          paddingBottom: keyboardInset > 0 ? keyboardInset : insets.bottom,
        },
      ]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <MobileModalHeader
        title={t("mobile.shell.title")}
        subtitle={t("mobile.shell.subtitle")}
        onClose={dismissShell}
      />

      <ScrollView
        ref={scrollViewRef}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: keyboardInset > 0 ? 20 : Math.max(insets.bottom, 20) + 24 },
        ]}
      >
        <ShellInfoCard title={t("mobile.settings.connectionSection")} rows={connectionRows}>
          <MobileActionButton
            icon={<ServerIcon size={15} color={theme.colors.foreground} />}
            label={t("mobile.settings.switchServerBtn")}
            onPress={() => void signOutMobileSession()}
          />
        </ShellInfoCard>

        <ShellOfflineSearchCard
          searchQuery={searchQuery}
          searchFocused={searchFocused}
          onChangeQuery={setSearchQuery}
          onFocus={() => {
            setSearchFocused(true);
            scrollViewRef.current?.scrollTo({
              y: Math.max(0, searchCardYRef.current - 12),
              animated: true,
            });
          }}
          onBlur={() => setSearchFocused(false)}
          onLayoutY={(y) => {
            searchCardYRef.current = y;
          }}
        />

        <ShellSyncCard />
        <ShellHapticsArchCard />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 20 },
});
