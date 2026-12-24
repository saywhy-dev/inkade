import type { ConfigContext, ExpoConfig } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "Inkade",
  slug: "inkade",
  version: "0.1.0",
  scheme: "inkade",
  orientation: "default",
  userInterfaceStyle: "automatic",
  icon: "./assets/icon.png",
  ios: {
    bundleIdentifier: "app.inkade.mobile",
    buildNumber: "1",
    supportsTablet: true,
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      NSLocalNetworkUsageDescription:
        "Inkade connects to your self-hosted Inkade server on your local network.",
      NSPhotoLibraryUsageDescription:
        "Inkade accesses your photo library so you can attach images to notes.",
      NSMicrophoneUsageDescription:
        "Inkade accesses your microphone to record voice notes for transcription.",
      NSAppTransportSecurity: {
        NSAllowsLocalNetworking: true,
      },
    },
  },
  android: {
    package: "app.inkade.mobile",
    versionCode: 1,
    softwareKeyboardLayoutMode: "resize",
    adaptiveIcon: {
      foregroundImage: "./assets/adaptive-icon.png",
      backgroundImage: "./assets/adaptive-background.png",
      backgroundColor: "#4f46e5",
    },
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: false,
        data: [{ scheme: "inkade" }],
        category: ["BROWSABLE", "DEFAULT"],
      },
      {
        action: "SEND",
        data: [
          { mimeType: "text/plain" },
          { mimeType: "image/*" },
          { mimeType: "application/pdf" },
        ],
        category: ["DEFAULT"],
      },
    ],
  },
  plugins: [
    "expo-router",
    "expo-secure-store",
    "expo-sqlite",
    [
      "expo-image-picker",
      {
        photosPermission:
          "Inkade accesses your photo library so you can attach images to notes.",
        cameraPermission: false,
        microphonePermission:
          "Inkade accesses your microphone to record voice notes for transcription.",
      },
    ],
    [
      "expo-audio",
      {
        microphonePermission:
          "Inkade accesses your microphone to record voice notes for transcription.",
        enableBackgroundPlayback: false,
        enableBackgroundRecording: false,
      },
    ],
    "./plugins/with-android-share-intent.js",
    "./plugins/with-android-app-widget.js",
    "./plugins/with-ios-share-and-widgets.js",
    // Plain HTTP is HTTPS-only by default; only loopback/emulator aliases (and any explicit
    // `INKADE_ANDROID_CLEARTEXT_DOMAINS` / `cleartextDomains` self-hosted LAN hosts) stay cleartext.
    ["./plugins/with-android-offline-webview.js", { cleartextDomains: [] }],
    // Fail-closed release signing: refuses to sign a release build without a real upload keystore.
    "./plugins/with-android-release-signing.js",
    "./plugins/with-android-monochrome-accent.js",
    // Release-manifest permission hygiene: no SYSTEM_ALERT_WINDOW (Inkade never draws OS overlays).
    "./plugins/with-android-permission-hygiene.js",
    "./plugins/with-ios-web-dist.js",
    [
      "expo-splash-screen",
      {
        backgroundColor: "#f6f5f1",
        image: "./assets/splash-icon.png",
        imageWidth: 160,
        dark: {
          backgroundColor: "#0e1015",
          image: "./assets/splash-icon.png",
        },
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
});
