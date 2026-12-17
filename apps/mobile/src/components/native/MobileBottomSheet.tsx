import { useInkadeTranslation } from "@inkade/i18n";
import React, { useEffect, useId, useState } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardInset } from "../../shell/useKeyboardInset.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ToastHost } from "../ToastHost.tsx";
import {
  BottomSheetBackdrop,
  BottomSheetFooter,
  BottomSheetHeader,
} from "./MobileBottomSheetChrome.tsx";
import {
  resolveBottomSheetMaxHeight,
  resolveBottomSheetOuterBottomPadding,
  resolveBottomSheetScrollBottomPadding,
  resolveBottomSheetSurfaceColor,
} from "./native-primitive-helpers.ts";
import { useBottomSheetMotion } from "./useBottomSheetMotion.ts";

export type MobileBottomSheetDetent = "compact" | "half" | "tall";

export interface MobileBottomSheetProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onDismissed?: (() => void) | undefined;
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly detent?: MobileBottomSheetDetent | undefined;
  readonly headerRight?: React.ReactNode | undefined;
  readonly footer?: React.ReactNode | undefined;
  readonly scrollable?: boolean | undefined;
  readonly dismissOnBackdropPress?: boolean | undefined;
  readonly testID?: string | undefined;
  readonly children: React.ReactNode;
}

function BottomSheetBody({
  scrollable,
  screenX,
  scrollBottomPadding,
  children,
}: {
  readonly scrollable: boolean;
  readonly screenX: number;
  readonly scrollBottomPadding: number;
  readonly children: React.ReactNode;
}): React.ReactElement {
  if (scrollable) {
    return (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={true}
        contentContainerStyle={[
          styles.scrollBody,
          { paddingHorizontal: screenX, paddingBottom: scrollBottomPadding },
        ]}
      >
        {children}
      </ScrollView>
    );
  }
  return <View style={[styles.staticBody, { paddingHorizontal: screenX }]}>{children}</View>;
}

export function MobileBottomSheet({
  visible,
  onClose,
  onDismissed,
  title,
  subtitle,
  detent = "half",
  headerRight,
  footer,
  scrollable = true,
  dismissOnBackdropPress = true,
  testID,
  children,
}: MobileBottomSheetProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const keyboardInset = useKeyboardInset();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const pushActiveModal = useAppStore((s) => s.pushActiveModal);
  const removeActiveModal = useAppStore((s) => s.removeActiveModal);
  const topModalId = useAppStore((s) => s.activeModalIds[s.activeModalIds.length - 1]);
  const modalId = useId();
  const [footerHeight, setFooterHeight] = useState(0);

  const maxSheetHeight = resolveBottomSheetMaxHeight({ windowHeight, detent, fontScale });
  const offscreenY = Math.min(maxSheetHeight, 360);
  const { mounted, translateY, coupledBackdropOpacity, panResponder } = useBottomSheetMotion({
    visible,
    offscreenY,
    reducedMotion: theme.effectiveReducedMotion,
    fastDurationMs: theme.motion.fast,
    quickDurationMs: theme.motion.quick,
    hapticsEnabled,
    onClose,
    onDismissed,
    isDark: theme.isDark,
    platformOs: Platform.OS,
    platformVersion: Platform.Version,
  });

  useEffect(() => {
    if (!mounted) {
      setFooterHeight(0);
      return;
    }
    pushActiveModal(modalId);
    return () => {
      removeActiveModal(modalId);
    };
  }, [modalId, mounted, pushActiveModal, removeActiveModal]);

  if (!mounted) return null;

  const sheetBg = resolveBottomSheetSurfaceColor(theme);
  const bottomSafePadding = Math.max(insets.bottom, 16);
  const outerBottomPadding = resolveBottomSheetOuterBottomPadding({
    insetBottom: insets.bottom,
    hasFooter: Boolean(footer),
    scrollable,
  });
  const scrollBottomPadding = resolveBottomSheetScrollBottomPadding({
    insetBottom: insets.bottom,
    hasFooter: Boolean(footer),
  });
  const closeLabel = t("mobile.common.close");

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <GestureHandlerRootView style={styles.gestureRoot}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={[styles.root, keyboardInset > 0 ? { paddingBottom: keyboardInset } : undefined]}
        >
          <BottomSheetBackdrop
            coupledBackdropOpacity={coupledBackdropOpacity}
            dismissOnBackdropPress={dismissOnBackdropPress}
            closeLabel={closeLabel}
            onClose={onClose}
          />

          <Animated.View
            testID={testID}
            style={[
              styles.sheet,
              {
                maxHeight: maxSheetHeight,
                backgroundColor: sheetBg,
                shadowColor: theme.colors.shadowColor,
                borderTopColor: theme.colors.sheetTopRim,
                borderTopWidth: theme.isDark ? 1 : 0,
                borderTopLeftRadius: theme.radii.sheet,
                borderTopRightRadius: theme.radii.sheet,
                paddingBottom: outerBottomPadding,
                transform: [{ translateY }],
              },
            ]}
          >
            <View {...panResponder.panHandlers} style={styles.dragZone}>
              <View
                style={[
                  styles.grabber,
                  {
                    backgroundColor: theme.colors.sheetGrabber,
                    borderRadius: theme.radii.pill,
                  },
                ]}
              />
              {title || headerRight ? (
                <BottomSheetHeader
                  title={title}
                  subtitle={subtitle}
                  headerRight={headerRight}
                  theme={theme}
                  closeLabel={closeLabel}
                  onClose={onClose}
                />
              ) : null}
            </View>

            <BottomSheetBody
              scrollable={scrollable}
              screenX={theme.spacing.screenX}
              scrollBottomPadding={scrollBottomPadding}
            >
              {children}
            </BottomSheetBody>

            {footer ? (
              <BottomSheetFooter
                footer={footer}
                scrollable={scrollable}
                sheetBg={sheetBg}
                bottomSafePadding={bottomSafePadding}
                theme={theme}
                onFooterLayout={setFooterHeight}
              />
            ) : null}
          </Animated.View>
          <ToastHost
            insideModal
            active={topModalId === modalId}
            hasFooter={Boolean(footer)}
            footerHeight={footerHeight}
          />
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  gestureRoot: { flex: 1 },
  root: { flex: 1, justifyContent: "flex-end" },
  sheet: {
    width: "100%",
    overflow: "hidden",
    shadowOpacity: 0.24,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: -4 },
    elevation: 16,
  },
  dragZone: { width: "100%" },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 4.5,
    marginTop: 10,
    marginBottom: 6,
  },
  scrollBody: { paddingTop: 14, paddingBottom: 8 },
  staticBody: { paddingTop: 14, paddingBottom: 8, flexShrink: 1 },
});
