import React from "react";

export interface KeyboardHostProps {
  readonly enabled?: boolean | undefined;
  readonly preload?: boolean | undefined;
  readonly statusBarTranslucent?: boolean | undefined;
  readonly navigationBarTranslucent?: boolean | undefined;
  readonly preserveEdgeToEdge?: boolean | undefined;
  readonly children: React.ReactNode;
}

export type NativeKeyboardProviderComponent = React.ComponentType<KeyboardHostProps>;

let cachedNativeProvider: NativeKeyboardProviderComponent | null | undefined;

export function resolveNativeKeyboardProvider(): NativeKeyboardProviderComponent | null {
  if (cachedNativeProvider !== undefined) {
    return cachedNativeProvider;
  }
  try {
    // Metro requires a literal synchronous require() so non-RN Bun unit tests degrade cleanly
    // when react-native Flow syntax or native modules are unavailable.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("react-native-keyboard-controller") as {
      readonly KeyboardProvider?: NativeKeyboardProviderComponent;
    };
    if (typeof mod?.KeyboardProvider === "function") {
      cachedNativeProvider = mod.KeyboardProvider;
      return cachedNativeProvider;
    }
  } catch {
    // Non-RN test environment fallback: render children transparently without crashing.
  }
  cachedNativeProvider = null;
  return null;
}

/**
 * Root wrapper around `react-native-keyboard-controller`'s `<KeyboardProvider>` that safely
 * degrades to a pass-through fragment in non-RN Bun unit test environments.
 */
export function KeyboardHost({
  children,
  enabled = true,
  preload = true,
  statusBarTranslucent,
  navigationBarTranslucent,
  preserveEdgeToEdge,
  providerComponent,
}: KeyboardHostProps & {
  readonly providerComponent?: NativeKeyboardProviderComponent | null | undefined;
}): React.ReactElement {
  const Provider =
    providerComponent !== undefined ? providerComponent : resolveNativeKeyboardProvider();

  if (!Provider) {
    return <>{children}</>;
  }

  return (
    <Provider
      enabled={enabled}
      preload={preload}
      {...(statusBarTranslucent !== undefined ? { statusBarTranslucent } : {})}
      {...(navigationBarTranslucent !== undefined ? { navigationBarTranslucent } : {})}
      {...(preserveEdgeToEdge !== undefined ? { preserveEdgeToEdge } : {})}
    >
      {children}
    </Provider>
  );
}
