/**
 * Type surface for the CommonJS manifest helper `android-manifest-permissions.js`
 * (Expo config plugins must stay CommonJS for `expo prebuild`).
 */

export declare const OVERLAY_PERMISSION: string;

export declare interface AndroidManifestEntry {
  readonly $?: { readonly [attribute: string]: string | undefined } | undefined;
}

export declare interface AndroidManifestDocument {
  readonly manifest?: {
    readonly "uses-permission"?: readonly AndroidManifestEntry[] | undefined;
    readonly [key: string]: unknown;
  };
}

export declare function stripOverlayPermission<T extends AndroidManifestDocument | undefined>(
  androidManifest: T,
): T;
