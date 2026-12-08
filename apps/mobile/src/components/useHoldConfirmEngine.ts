import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, AppState, Easing } from "react-native";
import {
  triggerImpactHaptic,
  triggerOutcomeHaptic,
  triggerSelectionHaptic,
} from "../lib/haptics.ts";
import { ALMOST_READY_THRESHOLD, advanceMobileHoldProgress } from "../lib/v35-primitives.ts";

export interface UseHoldConfirmEngineInput {
  readonly holdDurationMs: number;
  readonly disabled: boolean;
  readonly hapticsEnabled: boolean;
  readonly reducedMotion: boolean;
  readonly onConfirm: () => void;
  readonly onCancel?: (() => void) | undefined;
}

export interface UseHoldConfirmEngineResult {
  readonly holding: boolean;
  readonly fillWidth: Animated.AnimatedInterpolation<string | number>;
  readonly shakeX: Animated.Value;
  readonly startHold: () => void;
  readonly releaseHold: () => void;
}

function useHoldShakeAnimation(almostReady: boolean, reducedMotion: boolean): Animated.Value {
  const shakeX = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!almostReady || reducedMotion) {
      shakeX.stopAnimation();
      shakeX.setValue(0);
      return;
    }
    const linear = Easing.linear.bind(Easing);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(shakeX, { toValue: -1.5, duration: 30, easing: linear, useNativeDriver: true }),
        Animated.timing(shakeX, { toValue: 1.5, duration: 60, easing: linear, useNativeDriver: true }),
        Animated.timing(shakeX, { toValue: 0, duration: 30, easing: linear, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      shakeX.setValue(0);
    };
  }, [almostReady, reducedMotion, shakeX]);

  return shakeX;
}

interface HoldFrameStepContext {
  readonly deltaMs: number;
  readonly holdDurationMs: number;
  readonly hapticsEnabled: boolean;
  readonly progressRef: { current: number };
  readonly modeRef: { current: "idle" | "fill" | "drain" };
  readonly confirmedRef: { current: boolean };
  readonly almostHapticFiredRef: { current: boolean };
  readonly updateProgress: (next: number) => void;
  readonly syncAlmostReady: (next: boolean) => void;
  readonly setHolding: (next: boolean) => void;
  readonly stopRaf: () => void;
  readonly onConfirm: () => void;
}

function advanceHoldFrameStep(ctx: HoldFrameStepContext): boolean {
  const mode = ctx.modeRef.current;
  if (mode === "fill") {
    const next = advanceMobileHoldProgress(ctx.progressRef.current, ctx.deltaMs, ctx.holdDurationMs, "fill");
    ctx.updateProgress(next);
    if (next >= ALMOST_READY_THRESHOLD) {
      ctx.syncAlmostReady(true);
      if (!ctx.almostHapticFiredRef.current) {
        ctx.almostHapticFiredRef.current = true;
        void triggerImpactHaptic(ctx.hapticsEnabled, "medium");
      }
    }
    if (next >= 1) {
      ctx.stopRaf();
      ctx.modeRef.current = "idle";
      ctx.setHolding(false);
      ctx.syncAlmostReady(false);
      if (!ctx.confirmedRef.current) {
        ctx.confirmedRef.current = true;
        void triggerOutcomeHaptic(ctx.hapticsEnabled, "warning");
        ctx.onConfirm();
      }
      ctx.updateProgress(0);
      return false;
    }
    return true;
  }

  if (mode === "drain") {
    const next = advanceMobileHoldProgress(ctx.progressRef.current, ctx.deltaMs, ctx.holdDurationMs, "drain");
    ctx.updateProgress(next);
    if (next <= 0) {
      ctx.stopRaf();
      ctx.modeRef.current = "idle";
      ctx.syncAlmostReady(false);
      return false;
    }
    return true;
  }

  return false;
}

function useHoldLifecycleEffects(
  disabled: boolean,
  modeRef: { current: "idle" | "fill" | "drain" },
  stopRaf: () => void,
  releaseHold: () => void,
): void {
  useEffect(() => () => stopRaf(), [stopRaf]);
  useEffect(() => {
    if (disabled && modeRef.current === "fill") releaseHold();
  }, [disabled, modeRef, releaseHold]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active" && modeRef.current === "fill") releaseHold();
    });
    return () => sub.remove();
  }, [modeRef, releaseHold]);
}

export function useHoldConfirmEngine({
  holdDurationMs,
  disabled,
  hapticsEnabled,
  reducedMotion,
  onConfirm,
  onCancel,
}: UseHoldConfirmEngineInput): UseHoldConfirmEngineResult {
  const [holding, setHolding] = useState(false);
  const [almostReady, setAlmostReady] = useState(false);

  const progressRef = useRef(0);
  const modeRef = useRef<"idle" | "fill" | "drain">("idle");
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const confirmedRef = useRef(false);
  const almostHapticFiredRef = useRef(false);
  const almostReadyRef = useRef(false);
  const progressAnim = useRef(new Animated.Value(0)).current;

  const stopRaf = useCallback(() => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafRef.current);
    }
    rafRef.current = null;
    lastFrameRef.current = null;
  }, []);

  const syncAlmostReady = useCallback((nextValue: boolean) => {
    if (almostReadyRef.current !== nextValue) {
      almostReadyRef.current = nextValue;
      setAlmostReady(nextValue);
    }
  }, []);

  const updateProgress = useCallback(
    (next: number) => {
      progressRef.current = next;
      progressAnim.setValue(next);
    },
    [progressAnim],
  );

  const stepFrame = useCallback(
    (now: number) => {
      const prevTime = lastFrameRef.current ?? now;
      lastFrameRef.current = now;
      const shouldContinue = advanceHoldFrameStep({
        deltaMs: Math.min(Math.max(0, now - prevTime), 100),
        holdDurationMs,
        hapticsEnabled,
        progressRef,
        modeRef,
        confirmedRef,
        almostHapticFiredRef,
        updateProgress,
        syncAlmostReady,
        setHolding,
        stopRaf,
        onConfirm,
      });
      if (shouldContinue) rafRef.current = requestAnimationFrame(stepFrame);
    },
    [hapticsEnabled, holdDurationMs, onConfirm, stopRaf, syncAlmostReady, updateProgress],
  );

  const startHold = useCallback(() => {
    if (disabled || modeRef.current === "fill") return;
    confirmedRef.current = false;
    almostHapticFiredRef.current = false;
    modeRef.current = "fill";
    setHolding(true);
    syncAlmostReady(progressRef.current >= ALMOST_READY_THRESHOLD);
    void triggerSelectionHaptic(hapticsEnabled);
    stopRaf();
    if (typeof requestAnimationFrame === "function") rafRef.current = requestAnimationFrame(stepFrame);
  }, [disabled, hapticsEnabled, stepFrame, stopRaf, syncAlmostReady]);

  const releaseHold = useCallback(() => {
    if (modeRef.current !== "fill") return;
    setHolding(false);
    syncAlmostReady(false);
    if (progressRef.current > 0 && !confirmedRef.current) onCancel?.();
    if (progressRef.current <= 0) {
      stopRaf();
      modeRef.current = "idle";
      return;
    }
    modeRef.current = "drain";
    stopRaf();
    if (typeof requestAnimationFrame === "function") {
      rafRef.current = requestAnimationFrame(stepFrame);
    } else {
      modeRef.current = "idle";
      updateProgress(0);
    }
  }, [onCancel, stepFrame, stopRaf, syncAlmostReady, updateProgress]);

  useHoldLifecycleEffects(disabled, modeRef, stopRaf, releaseHold);

  const shakeX = useHoldShakeAnimation(almostReady, reducedMotion);
  const fillWidth = useMemo(
    () =>
      progressAnim.interpolate({
        inputRange: [0, 1],
        outputRange: ["0%", "100%"],
        extrapolate: "clamp",
      }),
    [progressAnim],
  );

  return { holding, fillWidth, shakeX, startHold, releaseHold };
}
