/**
 * Type surface for the CommonJS Expo config plugin `with-android-offline-webview.js`
 * (Android config plugins must stay CommonJS for `expo prebuild`).
 */

export interface NetworkSecurityConfigOptions {
  readonly cleartextDomains?: readonly string[] | undefined;
}

export interface AndroidManifestApplicationNode {
  $?: Record<string, string> | undefined;
}

export declare const DEFAULT_CLEARTEXT_DOMAINS: readonly string[];
export declare const NETWORK_SECURITY_CONFIG_REF: string;
export declare const ALLOW_BACKUP_ATTR: string;
export declare const TOOLS_REPLACE_ATTR: string;
export declare function normalizeCleartextDomains(
  domains?: readonly string[] | null,
): string[];
export declare function buildNetworkSecurityConfigXml(
  options?: NetworkSecurityConfigOptions,
): string;
export declare function applyAndroidNetworkSecurityManifest<
  T extends AndroidManifestApplicationNode | undefined,
>(application: T): T;
export declare function buildOfflineWebViewPackageKotlin(packageName: string): string;
/**
 * Generates the Android `InkadeSystemBarsModule` source (system bar appearance sync plus
 * Android 12+ Modal dialog window-level backdrop blur with a Reduce Transparency toggle).
 */
export declare function buildSystemBarsModuleKotlin(packageName: string): string;
export declare function applyOfflineWebViewMainApplication(
  contents: string,
  packageName: string,
): string;
