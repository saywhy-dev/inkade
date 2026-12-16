import { createContext, useContext } from "react";

const SpaceHubEmbedContext = createContext(false);

export const SpaceHubEmbedProvider = SpaceHubEmbedContext.Provider;

export function useIsEmbeddedInSpaceHub(): boolean {
  return useContext(SpaceHubEmbedContext);
}
