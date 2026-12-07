import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

/**
 * Tracks the active Android software keyboard height for screens running under
 * Android 15 enforced edge-to-edge, where `KeyboardAvoidingView` alone does not
 * reliably inset ScrollViews above the IME. Returns `0` on iOS where
 * `KeyboardAvoidingView behavior="padding"` handles avoidance natively.
 */
export function useKeyboardInset(): number {
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    if (Platform.OS !== "android") return;

    const showSub = Keyboard.addListener("keyboardDidShow", (event) => {
      const nextHeight = Math.max(0, Math.round(event.endCoordinates?.height ?? 0));
      setKeyboardHeight(nextHeight);
    });
    const hideSub = Keyboard.addListener("keyboardDidHide", () => {
      setKeyboardHeight(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  return keyboardHeight;
}
