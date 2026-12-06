"use client";

import React, { createContext, useContext } from "react";
import type { InkadeIconName } from "./catalog.ts";
import type {
  InkadeIconComponent,
  InkadeIconContextValue,
  InkadeIconProps,
} from "./icon-types.ts";
import { solarLinearPack } from "./packs/solar-linear.ts";

const DEFAULT_ICON_CONTEXT_VALUE: InkadeIconContextValue = {
  packId: "solar-linear",
  pack: solarLinearPack,
  isLoading: false,
};

export const IconPackContext = createContext<InkadeIconContextValue>(DEFAULT_ICON_CONTEXT_VALUE);

export function useIconPack(): InkadeIconContextValue {
  return useContext(IconPackContext);
}

export interface InkadeDynamicIconProps extends InkadeIconProps {
  readonly name: InkadeIconName;
}

export function InkadeIcon({
  name,
  duotone,
  ...rest
}: InkadeDynamicIconProps): React.ReactElement {
  const { pack } = useContext(IconPackContext);
  const ResolvedIcon =
    (duotone ? pack.duotoneIcons?.[name] : undefined) ?? pack.icons[name];
  return <ResolvedIcon {...rest} duotone={duotone} />;
}

export function createIcon(name: InkadeIconName, displayName: string): InkadeIconComponent {
  function InkadeSemanticIcon(props: InkadeIconProps): React.ReactElement {
    const { pack } = useContext(IconPackContext);
    const ResolvedIcon =
      (props.duotone ? pack.duotoneIcons?.[name] : undefined) ?? pack.icons[name];
    return <ResolvedIcon {...props} />;
  }
  InkadeSemanticIcon.displayName = displayName;
  return InkadeSemanticIcon;
}
