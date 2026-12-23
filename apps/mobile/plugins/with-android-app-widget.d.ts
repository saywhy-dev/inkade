export interface AndroidWidgetReceiverEntry {
  readonly $?: Readonly<Record<string, string>>;
  readonly "intent-filter"?: readonly unknown[];
  readonly "meta-data"?: readonly unknown[];
}

export interface AndroidWidgetManifestShape {
  readonly manifest?: {
    readonly $?: Readonly<Record<string, string>>;
    readonly application?: Array<{
      readonly $?: Readonly<Record<string, string>>;
      receiver?: AndroidWidgetReceiverEntry[];
    }>;
  };
}

export const WIDGET_PROVIDER_NAME: string;
export const WIDGET_ACTION_RECEIVER_NAME: string;
export const WIDGET_PREFS_NAME: string;
export const WIDGET_ACTION_TOGGLE: string;

export function buildWidgetInfoXml(): string;
export function buildWidgetLayoutXml(): string;
export function buildWidgetProviderKotlin(packageName?: string): string;
export function buildWidgetActionReceiverKotlin(packageName?: string): string;
export function applyAndroidWidgetManifest(
  androidManifest: AndroidWidgetManifestShape,
): AndroidWidgetManifestShape;

export default function withAndroidAppWidget<T>(config: T): T;
