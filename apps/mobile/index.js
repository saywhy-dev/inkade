// Install Hermes CSPRNG & UTF-8 TextEncoder/TextDecoder polyfills before expo-router scans routes.
import "./src/storage/runtime-polyfills";
import "expo-router/entry";
