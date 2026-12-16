import { useEffect, useState } from "react";
import { Dimensions, Keyboard, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { resolveAndroidKeyboardInset } from "../shell/keyboard-inset.ts";

/**
 * Tracks active software keyboard height across both iOS (`keyboardWillShow`/`keyboardDidShow`)
 * and Android 15 edge-to-edge (`resolveAndroidKeyboardInset`) so full-screen editors and
 * scroll views resize cleanly above the keyboard and sticky toolbars.
 */
export interface UseActiveKeyboardHeightOptions {
  /**
   * When `false`, the hook unsubscribes from the process-wide `Keyboard` events and reports `0`.
   * Mounted-but-backgrounded tabs pass their focus state here so another screen's keyboard can
   * never drive layout (or mount hidden inputs) behind it.
   */
  readonly enabled?: boolean | undefined;
}

export function useActiveKeyboardHeight(
  options: UseActiveKeyboardHeightOptions = {},
): number {
  const enabled = options.enabled ?? true;
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const insets = useSafeAreaInsets();
  const bottomSafeAreaInset = insets.bottom;

  useEffect(() => {
    if (!enabled) {
      setKeyboardHeight(0);
      return;
    }
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    const showSub = Keyboard.addListener(showEvent, (event) => {
      if (Platform.OS === "android") {
        const nextHeight = resolveAndroidKeyboardInset({
          endCoordinatesHeight: event.endCoordinates?.height,
          endCoordinatesScreenY: event.endCoordinates?.screenY,
          screenHeight: Dimensions.get("screen").height,
          bottomSafeAreaInset,
        });
        setKeyboardHeight(nextHeight);
        return;
      }
      setKeyboardHeight(Math.max(0, Math.round(event.endCoordinates?.height ?? 0)));
    });

    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [bottomSafeAreaInset, enabled]);

  return enabled ? keyboardHeight : 0;
}
