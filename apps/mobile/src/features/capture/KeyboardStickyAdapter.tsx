import React from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { useKeyboardInset } from "../../shell/useKeyboardInset.ts";
import {
  resolveKeyboardStickyView,
  type KeyboardStickyOffset,
  type NativeKeyboardStickyViewComponent,
} from "./keyboard-sticky-resolver.ts";

export { resolveKeyboardStickyView, type KeyboardStickyOffset, type NativeKeyboardStickyViewComponent };

export interface KeyboardStickyAdapterProps {
  readonly offset?: KeyboardStickyOffset | undefined;
  readonly enabled?: boolean | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly children: React.ReactNode;
  readonly testID?: string | undefined;
}

/**
 * Cross-platform sticky keyboard accessory container backed by `KeyboardStickyView`
 * when available and falling back seamlessly to `useKeyboardInset()`.
 */
export function KeyboardStickyAdapter({
  offset,
  enabled = true,
  style,
  children,
  testID,
  stickyComponent,
}: KeyboardStickyAdapterProps & {
  readonly stickyComponent?: NativeKeyboardStickyViewComponent | null | undefined;
}): React.ReactElement {
  const keyboardInset = useKeyboardInset();
  const NativeSticky =
    stickyComponent !== undefined ? stickyComponent : resolveKeyboardStickyView();

  if (NativeSticky && enabled) {
    const resolvedOffset =
      offset !== undefined
        ? {
            ...(offset.closed !== undefined ? { closed: offset.closed } : {}),
            ...(offset.opened !== undefined ? { opened: offset.opened } : {}),
          }
        : undefined;
    return (
      <NativeSticky
        enabled={enabled}
        {...(resolvedOffset ? { offset: resolvedOffset } : {})}
        style={style}
        testID={testID}
      >
        {children}
      </NativeSticky>
    );
  }

  const fallbackBottom =
    enabled && keyboardInset > 0
      ? Math.max(0, keyboardInset + (offset?.opened ?? 0))
      : Math.max(0, offset?.closed ?? 0);

  return (
    <View
      testID={testID}
      style={[style, fallbackBottom > 0 ? { marginBottom: fallbackBottom } : undefined]}
    >
      {children}
    </View>
  );
}
