import { useEffect, useState } from "react";
import { Dimensions, Keyboard, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { resolveAndroidKeyboardInset } from "../shell/keyboard-inset.ts";

/**
 * Tracks active software keyboard height across both iOS (`keyboardWillShow`/`keyboardDidShow`)
 * and Android 15 edge-to-edge (`resolveAndroidKeyboardInset`) so full-screen editors and
 * scroll views resize cleanly above the keyboard and sticky toolbars.
 */
export function useActiveKeyboardHeight(): number {
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const insets = useSafeAreaInsets();
  const bottomSafeAreaInset = insets.bottom;

  useEffect(() => {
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
  }, [bottomSafeAreaInset]);

  return keyboardHeight;
}
