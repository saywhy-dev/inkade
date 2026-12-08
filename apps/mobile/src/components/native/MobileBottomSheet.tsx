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
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  resolveBottomSheetOuterBottomPadding,
  resolveBottomSheetScrollBottomPadding,
  resolveBottomSheetSurfaceColor,
} from "./native-primitive-helpers.ts";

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

  const maxSheetHeight = Math.max(240, Math.round(windowHeight * resolveDetentRatio(detent)));
  const offscreenY = Math.min(maxSheetHeight, 360);

  const [mounted, setMounted] = useState(visible);
  const backdropOpacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(360)).current;
  const isOpenAnimatedRef = useRef(false);
  const activeAnimationRef = useRef<Animated.CompositeAnimation | null>(null);
  const onCloseRef = useRef(onClose);
  const hapticsRef = useRef(hapticsEnabled);
  const reducedMotionRef = useRef(theme.effectiveReducedMotion);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    hapticsRef.current = hapticsEnabled;
    reducedMotionRef.current = theme.effectiveReducedMotion;
  });

  useEffect(() => {
    if (visible) {
      if (!mounted) {
        activeAnimationRef.current?.stop();
        activeAnimationRef.current = null;
        isOpenAnimatedRef.current = false;
        backdropOpacity.setValue(theme.effectiveReducedMotion ? 1 : 0);
        translateY.setValue(theme.effectiveReducedMotion ? 0 : offscreenY);
        setMounted(true);
        return;
      }

      if (isOpenAnimatedRef.current) {
        return;
      }
      isOpenAnimatedRef.current = true;

      activeAnimationRef.current?.stop();
      if (theme.effectiveReducedMotion) {
        backdropOpacity.setValue(1);
        translateY.setValue(0);
        activeAnimationRef.current = null;
        return;
      }

      backdropOpacity.setValue(0);
      translateY.setValue(offscreenY);
      const anim = Animated.parallel([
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
      ]);
      activeAnimationRef.current = anim;
      anim.start(() => {
        if (activeAnimationRef.current === anim) {
          activeAnimationRef.current = null;
        }
      });
      return;
    }

    isOpenAnimatedRef.current = false;
    if (!mounted) return;
    activeAnimationRef.current?.stop();
    if (theme.effectiveReducedMotion) {
      backdropOpacity.setValue(0);
      translateY.setValue(offscreenY);
      activeAnimationRef.current = null;
      setMounted(false);
      return;
    }

    const anim = Animated.parallel([
      Animated.timing(backdropOpacity, {
        toValue: 0,
        duration: theme.motion.quick,
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: offscreenY,
        duration: theme.motion.quick,
        useNativeDriver: true,
      }),
    ]);
    activeAnimationRef.current = anim;
    anim.start(({ finished }) => {
      if (activeAnimationRef.current === anim) {
        activeAnimationRef.current = null;
      }
      if (finished) {
        setMounted(false);
      }
    });
  }, [
    backdropOpacity,
    mounted,
    offscreenY,
    theme.effectiveReducedMotion,
    theme.motion.fast,
    theme.motion.quick,
    translateY,
    visible,
  ]);

  useEffect(() => {
    return () => {
      activeAnimationRef.current?.stop();
      activeAnimationRef.current = null;
    };
  }, []);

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

  const coupledBackdropOpacity = useMemo(() => {
    const dragFactor = translateY.interpolate({
      inputRange: [0, offscreenY],
      outputRange: [1, 0],
      extrapolate: "clamp",
    });
    const baseOpacity = backdropOpacity.interpolate({
      inputRange: [0, 1],
      outputRange: [0, 0.46],
    });
    return Animated.multiply(baseOpacity, dragFactor);
  }, [backdropOpacity, offscreenY, translateY]);

  if (!mounted) return null;

  const sheetBg = resolveBottomSheetSurfaceColor(theme);
  const bottomSafePadding = Math.max(insets.bottom, 16);
  const outerBottomPadding = resolveBottomSheetOuterBottomPadding({
    insetBottom: insets.bottom,
    hasFooter: Boolean(footer),
    scrollable,
  });
  const closeButtonSize = Math.max(44, theme.spacing.touchTarget);
  const scrollBottomPadding = resolveBottomSheetScrollBottomPadding({
    insetBottom: insets.bottom,
    hasFooter: Boolean(footer),
  });
  const closePressScale = theme.effectiveReducedMotion ? 1 : 0.92;
  const closeWellBg = theme.isDark ? "rgba(255, 255, 255, 0.09)" : "#EFEFF3";
  const closeWellRadius = theme.radii.pill === 0 ? 0 : 15;
  const grabberColor = theme.isDark ? "rgba(255, 255, 255, 0.22)" : "rgba(15, 23, 42, 0.16)";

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
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={styles.root}
        >
          <Animated.View
            style={[
              styles.backdrop,
              {
                opacity: coupledBackdropOpacity,
              },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.common.close")}
              disabled={!dismissOnBackdropPress}
              onPress={dismissOnBackdropPress ? onClose : undefined}
              style={styles.backdropFill}
            />
          </Animated.View>

          <Animated.View
            testID={testID}
            style={[
              styles.sheet,
              {
                maxHeight: maxSheetHeight,
                backgroundColor: sheetBg,
                borderTopColor: theme.colors.surfaceRim,
                borderTopWidth: theme.isDark ? StyleSheet.hairlineWidth : 0,
                borderTopLeftRadius: theme.radii.sheet,
                borderTopRightRadius: theme.radii.sheet,
                paddingBottom: outerBottomPadding,
                transform: [{ translateY }],
              },
            ]}
          >
            <View {...panResponder.panHandlers} style={styles.dragZone}>
              <View style={[styles.grabber, { backgroundColor: grabberColor }]} />
              {title || headerRight ? (
                <View
                  style={[
                    styles.header,
                    {
                      paddingHorizontal: theme.spacing.screenX,
                    },
                  ]}
                >
                  <View style={styles.headerText}>
                    {title ? (
                      <Text
                        numberOfLines={2}
                        maxFontSizeMultiplier={theme.typography.sectionTitle.maxFontSizeMultiplier}
                        style={[
                          styles.title,
                          {
                            fontSize: theme.typography.sectionTitle.fontSize,
                            lineHeight: Math.max(theme.typography.sectionTitle.lineHeight, 26),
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
                      style={[
                        styles.closeBtn,
                        {
                          minWidth: closeButtonSize,
                          minHeight: closeButtonSize,
                          borderRadius: closeButtonSize / 2,
                        },
                      ]}
                    >
                      {({ pressed }) => (
                        <View
                          style={[
                            styles.closeWell,
                            {
                              backgroundColor: closeWellBg,
                              borderRadius: closeWellRadius,
                            },
                            pressed
                              ? {
                                  opacity: 0.78,
                                  transform: [{ scale: closePressScale }],
                                }
                              : undefined,
                          ]}
                        >
                          <CloseIcon size={15} color={theme.colors.statusIconForeground} />
                        </View>
                      )}
                    </Pressable>
                  </View>
                </View>
              ) : null}
            </View>

            {scrollable ? (
              <ScrollView
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={true}
                contentContainerStyle={[
                  styles.scrollBody,
                  {
                    paddingHorizontal: theme.spacing.screenX,
                    paddingBottom: scrollBottomPadding,
                  },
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
              <View style={styles.footerWrap}>
                {scrollable ? (
                  <View pointerEvents="none" style={styles.footerTopFade}>
                    <Svg width="100%" height="100%">
                      <Defs>
                        <LinearGradient id="inkade-sheet-footer-fade" x1="0" y1="0" x2="0" y2="1">
                          <Stop offset="0%" stopColor={sheetBg} stopOpacity="0" />
                          <Stop offset="100%" stopColor={sheetBg} stopOpacity="1" />
                        </LinearGradient>
                      </Defs>
                      <Rect x="0" y="0" width="100%" height="100%" fill="url(#inkade-sheet-footer-fade)" />
                    </Svg>
                  </View>
                ) : null}
                <View
                  style={[
                    styles.footer,
                    {
                      backgroundColor: sheetBg,
                      paddingHorizontal: theme.spacing.screenX,
                      paddingBottom: bottomSafePadding,
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: theme.colors.hairline,
                    },
                  ]}
                >
                  {footer}
                </View>
              </View>
            ) : null}
          </Animated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  gestureRoot: {
    flex: 1,
  },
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
  backdropFill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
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
    width: 36,
    height: 4.5,
    borderRadius: 2.25,
    marginTop: 10,
    marginBottom: 6,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingBottom: 10,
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
    marginTop: -6,
    marginRight: -10,
  },
  closeWell: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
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
  footerWrap: {
    position: "relative",
  },
  footerTopFade: {
    position: "absolute",
    left: 0,
    right: 0,
    top: -16,
    height: 16,
    zIndex: 4,
  },
  footer: {
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
