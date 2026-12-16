/**
 * Type surface for the CommonJS Expo config plugin `with-android-release-signing.js`
 * (Android config plugins must stay CommonJS for `expo prebuild`).
 */

export declare const RELEASE_SIGNING_MARKER: string;
export declare const DEBUG_RELEASE_SIGNING_OPT_IN: string;
export declare function applyReleaseSigningGradle(contents: string): string;
