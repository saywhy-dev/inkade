import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, PanResponder, type PanResponderInstance } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";

export interface UseBottomSheetMotionInput {
  readonly visible: boolean;
  readonly offscreenY: number;
  readonly reducedMotion: boolean;
  readonly fastDurationMs: number;
  readonly quickDurationMs: number;
  readonly hapticsEnabled: boolean;
  readonly onClose: () => void;
}

export interface UseBottomSheetMotionResult {
  readonly mounted: boolean;
  readonly translateY: Animated.Value;
  readonly coupledBackdropOpacity: Animated.AnimatedMultiplication;
  readonly panResponder: PanResponderInstance;
}

function startOpenSheetAnimation(args: {
  readonly backdropOpacity: Animated.Value;
  readonly translateY: Animated.Value;
  readonly offscreenY: number;
  readonly fastDurationMs: number;
  readonly activeAnimationRef: { current: Animated.CompositeAnimation | null };
}): void {
  const { backdropOpacity, translateY, offscreenY, fastDurationMs, activeAnimationRef } = args;
  backdropOpacity.setValue(0);
  translateY.setValue(offscreenY);
  const anim = Animated.parallel([
    Animated.timing(backdropOpacity, { toValue: 1, duration: fastDurationMs, useNativeDriver: true }),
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
    if (activeAnimationRef.current === anim) activeAnimationRef.current = null;
  });
}

function startCloseSheetAnimation(args: {
  readonly backdropOpacity: Animated.Value;
  readonly translateY: Animated.Value;
  readonly offscreenY: number;
  readonly quickDurationMs: number;
  readonly activeAnimationRef: { current: Animated.CompositeAnimation | null };
  readonly onFinish: () => void;
}): void {
  const { backdropOpacity, translateY, offscreenY, quickDurationMs, activeAnimationRef, onFinish } = args;
  const anim = Animated.parallel([
    Animated.timing(backdropOpacity, { toValue: 0, duration: quickDurationMs, useNativeDriver: true }),
    Animated.timing(translateY, { toValue: offscreenY, duration: quickDurationMs, useNativeDriver: true }),
  ]);
  activeAnimationRef.current = anim;
  anim.start(({ finished }) => {
    if (activeAnimationRef.current === anim) activeAnimationRef.current = null;
    if (finished) onFinish();
  });
}

function createSheetPanResponder(args: {
  readonly translateY: Animated.Value;
  readonly onCloseRef: { current: () => void };
  readonly hapticsRef: { current: boolean };
  readonly reducedMotionRef: { current: boolean };
}): PanResponderInstance {
  const { translateY, onCloseRef, hapticsRef, reducedMotionRef } = args;
  return PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) =>
      gesture.dy > 8 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
    onPanResponderMove: (_, gesture) => {
      if (gesture.dy > 0) translateY.setValue(gesture.dy);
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
  });
}

export function useBottomSheetMotion({
  visible,
  offscreenY,
  reducedMotion,
  fastDurationMs,
  quickDurationMs,
  hapticsEnabled,
  onClose,
}: UseBottomSheetMotionInput): UseBottomSheetMotionResult {
  const [mounted, setMounted] = useState(visible);
  const backdropOpacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(360)).current;
  const isOpenAnimatedRef = useRef(false);
  const activeAnimationRef = useRef<Animated.CompositeAnimation | null>(null);
  const onCloseRef = useRef(onClose);
  const hapticsRef = useRef(hapticsEnabled);
  const reducedMotionRef = useRef(reducedMotion);

  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    hapticsRef.current = hapticsEnabled;
    reducedMotionRef.current = reducedMotion;
  });

  useEffect(() => {
    if (visible) {
      if (!mounted) {
        activeAnimationRef.current?.stop();
        activeAnimationRef.current = null;
        isOpenAnimatedRef.current = false;
        backdropOpacity.setValue(reducedMotion ? 1 : 0);
        translateY.setValue(reducedMotion ? 0 : offscreenY);
        setMounted(true);
        return;
      }
      if (isOpenAnimatedRef.current) return;
      isOpenAnimatedRef.current = true;
      activeAnimationRef.current?.stop();
      if (reducedMotion) {
        backdropOpacity.setValue(1);
        translateY.setValue(0);
        activeAnimationRef.current = null;
        return;
      }
      startOpenSheetAnimation({ backdropOpacity, translateY, offscreenY, fastDurationMs, activeAnimationRef });
      return;
    }

    isOpenAnimatedRef.current = false;
    if (!mounted) return;
    activeAnimationRef.current?.stop();
    if (reducedMotion) {
      backdropOpacity.setValue(0);
      translateY.setValue(offscreenY);
      activeAnimationRef.current = null;
      setMounted(false);
      return;
    }
    startCloseSheetAnimation({
      backdropOpacity,
      translateY,
      offscreenY,
      quickDurationMs,
      activeAnimationRef,
      onFinish: () => setMounted(false),
    });
  }, [backdropOpacity, fastDurationMs, mounted, offscreenY, quickDurationMs, reducedMotion, translateY, visible]);

  useEffect(() => () => {
    activeAnimationRef.current?.stop();
    activeAnimationRef.current = null;
  }, []);

  const panResponder = useMemo(
    () => createSheetPanResponder({ translateY, onCloseRef, hapticsRef, reducedMotionRef }),
    [translateY],
  );

  const coupledBackdropOpacity = useMemo(() => {
    const dragFactor = translateY.interpolate({
      inputRange: [0, offscreenY],
      outputRange: [1, 0],
      extrapolate: "clamp",
    });
    const baseOpacity = backdropOpacity.interpolate({ inputRange: [0, 1], outputRange: [0, 0.46] });
    return Animated.multiply(baseOpacity, dragFactor);
  }, [backdropOpacity, offscreenY, translateY]);

  return { mounted, translateY, coupledBackdropOpacity, panResponder };
}
