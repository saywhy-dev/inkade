import type React from "react";
import type { InkadeIconName } from "./catalog.ts";

export type InkadeIconPackId =
  | "solar-linear"
  | "solar-duotone"
  | "lucide"
  | "phosphor"
  | "pixel";

export type InkadeIconPackPreference = "auto" | InkadeIconPackId;

export interface InkadeIconProps
  extends Omit<React.SVGProps<SVGSVGElement>, "color" | "title"> {
  readonly size?: string | number | undefined;
  readonly color?: string | undefined;
  readonly strokeWidth?: string | number | undefined;
  /** Optional emphasis hint (e.g. active navigation slot). Packs supporting duotone render their duotone glyph. */
  readonly duotone?: boolean | undefined;
  readonly alt?: string | undefined;
  readonly title?: string | undefined;
}

export type InkadeIconComponent = React.FunctionComponent<InkadeIconProps>;

export interface InkadeIconPack {
  readonly id: InkadeIconPackId;
  readonly icons: Readonly<Record<InkadeIconName, InkadeIconComponent>>;
  readonly duotoneIcons?: Readonly<Partial<Record<InkadeIconName, InkadeIconComponent>>> | undefined;
}

export interface InkadeIconContextValue {
  readonly packId: InkadeIconPackId;
  readonly pack: InkadeIconPack;
  readonly isLoading: boolean;
}
