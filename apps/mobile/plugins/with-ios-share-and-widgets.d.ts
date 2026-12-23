export const IOS_APP_GROUP_ID: string;
export const IOS_SHARE_STAGING_DIR: string;
export const IOS_WIDGET_SNAPSHOT_KEY: string;
export const IOS_SHARE_EXTENSION_NAME: string;
export const IOS_WIDGET_EXTENSION_NAME: string;
export const IOS_EMBED_EXTENSIONS_PHASE_NAME: string;

export interface IosEntitlementsMap {
  "com.apple.security.application-groups"?: string[];
  [key: string]: unknown;
}

export interface IosInfoPlistMap {
  InkadeAppGroupIdentifier?: string;
  InkadeShareExtensionEnabled?: boolean;
  InkadeWidgetKitEnabled?: boolean;
  [key: string]: unknown;
}

export interface ApplyIosExtensionTargetsOptions {
  readonly appGroupId?: string | undefined;
  readonly bundleIdentifier?: string | undefined;
}

export function applyIosMainEntitlements(
  entitlements: IosEntitlementsMap,
  appGroupId?: string,
): IosEntitlementsMap;

export function applyIosMainInfoPlist(
  infoPlist: IosInfoPlistMap,
  appGroupId?: string,
): IosInfoPlistMap;

export function applyIosExtensionTargetsToXcodeProject<T>(
  project: T,
  options?: ApplyIosExtensionTargetsOptions,
): T;

export function buildIosShareExtensionSwift(appGroupId?: string): string;
export function buildIosShareExtensionInfoPlist(): string;
export function buildIosWidgetSwift(appGroupId?: string): string;
export function buildIosWidgetInfoPlist(): string;
export function buildExtensionEntitlementsPlist(appGroupId?: string): string;

export default function withIosShareAndWidgets<T>(
  config: T,
  options?: ApplyIosExtensionTargetsOptions,
): T;
