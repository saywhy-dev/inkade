import { useEffect, useState } from "react";
import { Dimensions, Keyboard, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { resolveAndroidKeyboardInset } from "./keyboard-inset.ts";

export { resolveAndroidKeyboardInset };

/**
 * Tracks the active Android software keyboard height for screens running under
 * Android 15 enforced edge-to-edge, where `KeyboardAvoidingView` alone does not
 * reliably inset ScrollViews above the IME. Returns `0` on iOS where
 * `KeyboardAvoidingView behavior="padding"` handles avoidance natively.
 */
export function useKeyboardInset(): number {
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const insets = useSafeAreaInsets();
  const bottomSafeAreaInset = insets.bottom;

  useEffect(() => {
    if (Platform.OS !== "android") return;

    const showSub = Keyboard.addListener("keyboardDidShow", (event) => {
      const nextHeight = resolveAndroidKeyboardInset({
        endCoordinatesHeight: event.endCoordinates?.height,
        endCoordinatesScreenY: event.endCoordinates?.screenY,
        screenHeight: Dimensions.get("screen").height,
        bottomSafeAreaInset,
      });
      setKeyboardHeight(nextHeight);
    });
    const hideSub = Keyboard.addListener("keyboardDidHide", () => {
      setKeyboardHeight(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [bottomSafeAreaInset]);

  return keyboardHeight;
}
