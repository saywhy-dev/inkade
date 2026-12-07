import { useInkadeTranslation } from "@inkade/i18n";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export type MobileBottomSheetDetent = "compact" | "half" | "tall";

export interface MobileBottomSheetProps {
  readonly visible: boolean;
  readonly onClose: () => void;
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

function resolveDetentRatio(detent: MobileBottomSheetDetent): number {
  if (detent === "compact") return 0.42;
  if (detent === "tall") return 0.9;
  return 0.62;
}

export function MobileBottomSheet({
  visible,
  onClose,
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
  const { height: windowHeight } = useWindowDimensions();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const [mounted, setMounted] = useState(visible);
  const backdropOpacity = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const translateY = useRef(new Animated.Value(visible ? 0 : 320)).current;
  const onCloseRef = useRef(onClose);
  const hapticsRef = useRef(hapticsEnabled);
  const reducedMotionRef = useRef(theme.effectiveReducedMotion);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    hapticsRef.current = hapticsEnabled;
    reducedMotionRef.current = theme.effectiveReducedMotion;
  });

  const maxSheetHeight = Math.max(240, Math.round(windowHeight * resolveDetentRatio(detent)));

  useEffect(() => {
    if (visible) {
      setMounted(true);
      if (theme.effectiveReducedMotion) {
        backdropOpacity.setValue(1);
        translateY.setValue(0);
        return;
      }
      backdropOpacity.setValue(0);
      translateY.setValue(Math.min(maxSheetHeight, 360));
      Animated.parallel([
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: theme.motion.fast,
          useNativeDriver: true,
        }),
        Animated.spring(translateY, {
          toValue: 0,
          damping: 26,
          stiffness: 280,
          mass: 0.9,
          useNativeDriver: true,
        }),
      ]).start();
      return;
    }

    if (!mounted) return;
    if (theme.effectiveReducedMotion) {
      backdropOpacity.setValue(0);
      translateY.setValue(320);
      setMounted(false);
      return;
    }

    Animated.parallel([
      Animated.timing(backdropOpacity, {
        toValue: 0,
        duration: theme.motion.quick,
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: Math.min(maxSheetHeight, 360),
        duration: theme.motion.quick,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) {
        setMounted(false);
      }
    });
  }, [
    backdropOpacity,
    maxSheetHeight,
    mounted,
    theme.effectiveReducedMotion,
    theme.motion.fast,
    theme.motion.quick,
    translateY,
    visible,
  ]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) =>
          gesture.dy > 8 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderMove: (_, gesture) => {
          if (gesture.dy > 0) {
            translateY.setValue(gesture.dy);
          }
        },
        onPanResponderRelease: (_, gesture) => {
          if (gesture.dy > 80 || gesture.vy > 0.65) {
            void triggerSelectionHaptic(hapticsRef.current);
            onCloseRef.current();
            return;
          }
          if (reducedMotionRef.current) {
            translateY.setValue(0);
            return;
          }
          Animated.spring(translateY, {
            toValue: 0,
            damping: 24,
            stiffness: 260,
            useNativeDriver: true,
          }).start();
        },
        onPanResponderTerminate: () => {
          translateY.setValue(0);
        },
      }),
    [translateY],
  );

  if (!mounted) return null;

  const sheetBg = theme.colors.popover || theme.colors.card;
  const bottomPadding = Math.max(insets.bottom, 16);

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.root}
      >
        <Animated.View
          style={[
            styles.backdrop,
            {
              opacity: backdropOpacity.interpolate({
                inputRange: [0, 1],
                outputRange: [0, 0.46],
              }),
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.close")}
            disabled={!dismissOnBackdropPress}
            onPress={dismissOnBackdropPress ? onClose : undefined}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>

        <Animated.View
          testID={testID}
          style={[
            styles.sheet,
            {
              maxHeight: maxSheetHeight,
              backgroundColor: sheetBg,
              borderColor: theme.colors.borderOverlay,
              borderTopWidth: theme.borderWidth,
              borderLeftWidth: theme.borderWidth,
              borderRightWidth: theme.borderWidth,
              borderTopLeftRadius: theme.radii.sheet,
              borderTopRightRadius: theme.radii.sheet,
              paddingBottom: bottomPadding,
              transform: [{ translateY }],
            },
          ]}
        >
          <View {...panResponder.panHandlers} style={styles.dragZone}>
            <View
              style={[
                styles.grabber,
                { backgroundColor: theme.colors.mutedForeground },
              ]}
            />
            {title || headerRight ? (
              <View
                style={[
                  styles.header,
                  {
                    paddingHorizontal: theme.spacing.screenX,
                    borderBottomColor: theme.colors.border,
                  },
                ]}
              >
                <View style={styles.headerText}>
                  {title ? (
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={theme.typography.sectionTitle.maxFontSizeMultiplier}
                      style={[
                        styles.title,
                        {
                          fontSize: theme.typography.sectionTitle.fontSize,
                          lineHeight: theme.typography.sectionTitle.lineHeight,
                          fontWeight: theme.typography.sectionTitle.fontWeight,
                          color: theme.colors.foreground,
                        },
                      ]}
                    >
                      {title}
                    </Text>
                  ) : null}
                  {subtitle ? (
                    <Text
                      numberOfLines={2}
                      maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                      style={[
                        styles.subtitle,
                        {
                          fontSize: theme.typography.caption.fontSize,
                          lineHeight: theme.typography.caption.lineHeight,
                          color: theme.colors.mutedForeground,
                        },
                      ]}
                    >
                      {subtitle}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.headerActions}>
                  {headerRight}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("mobile.common.close")}
                    onPress={onClose}
                    style={({ pressed }) => [
                      styles.closeBtn,
                      pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
                    ]}
                  >
                    <CloseIcon size={20} color={theme.colors.foreground} />
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>

          {scrollable ? (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[
                styles.scrollBody,
                { paddingHorizontal: theme.spacing.screenX },
              ]}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={[styles.staticBody, { paddingHorizontal: theme.spacing.screenX }]}>
              {children}
            </View>
          )}

          {footer ? (
            <View
              style={[
                styles.footer,
                {
                  paddingHorizontal: theme.spacing.screenX,
                  borderTopColor: theme.colors.border,
                },
              ]}
            >
              {footer}
            </View>
          ) : null}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "#000000",
  },
  sheet: {
    width: "100%",
    overflow: "hidden",
    shadowColor: "#000000",
    shadowOpacity: 0.24,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: -4 },
    elevation: 16,
  },
  dragZone: {
    width: "100%",
  },
  grabber: {
    alignSelf: "center",
    width: 38,
    height: 4,
    borderRadius: 2,
    opacity: 0.35,
    marginTop: 10,
    marginBottom: 6,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  title: {
    letterSpacing: -0.2,
  },
  subtitle: {},
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  closeBtn: {
    minWidth: 48,
    minHeight: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    marginRight: -10,
  },
  scrollBody: {
    paddingTop: 14,
    paddingBottom: 8,
  },
  staticBody: {
    paddingTop: 14,
    paddingBottom: 8,
    flexShrink: 1,
  },
  footer: {
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
