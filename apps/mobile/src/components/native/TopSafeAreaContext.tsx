import React, { createContext, useContext } from "react";

const TopSafeAreaConsumedContext = createContext<boolean>(false);

export interface TopSafeAreaConsumedProviderProps {
  readonly consumed: boolean;
  readonly children: React.ReactNode;
}

/**
 * Signals to nested headers (such as `MobileHeader`) that a parent status banner
 * has already absorbed the top safe-area inset so headers do not double `insets.top`.
 */
export function TopSafeAreaConsumedProvider({
  consumed,
  children,
}: TopSafeAreaConsumedProviderProps): React.ReactElement {
  return (
    <TopSafeAreaConsumedContext.Provider value={consumed}>
      {children}
    </TopSafeAreaConsumedContext.Provider>
  );
}

export function useTopSafeAreaConsumed(): boolean {
  return useContext(TopSafeAreaConsumedContext);
}
