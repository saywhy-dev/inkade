import {
  mobileCanvasToHostMessageSchema,
  mobileHostToCanvasMessageSchema,
  type MobileCanvasToHostMessage,
  type MobileCanvasToHostMessageInput,
  type MobileHostToCanvasMessage,
} from "./mobile-bridge.ts";

function unwrapBridgePayload(raw: unknown): unknown {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      // intentional-fallback: malformed bridge JSON is rejected as null
      return null;
    }
  }
  return raw;
}

/**
 * Validates an incoming host-to-WebView canvas message at the bridge boundary.
 */
export function parseMobileHostMessage(raw: unknown): MobileHostToCanvasMessage | null {
  const parsed = mobileHostToCanvasMessageSchema.safeParse(unwrapBridgePayload(raw));
  return parsed.success ? parsed.data : null;
}

/**
 * Validates an incoming WebView-to-host canvas message at the RN bridge boundary.
 */
export function parseMobileCanvasMessage(raw: unknown): MobileCanvasToHostMessage | null {
  const parsed = mobileCanvasToHostMessageSchema.safeParse(unwrapBridgePayload(raw));
  return parsed.success ? parsed.data : null;
}

/**
 * Single trusted transport for canvas-to-host messages.
 */
export interface MobileCanvasMessageSink {
  readonly postMessage: (payload: string) => void;
}

let registeredCanvasSink: MobileCanvasMessageSink | null = null;

/**
 * Installs the one transport every canvas surface (`mobile-editor` HUD, reader stages, embedded
 * `inkade-view` blocks) must post through. Hosts register the native WebView bridge once per
 * canvas page mount and clear it on unmount, so no surface ever reaches into
 * `window.ReactNativeWebView` behind the session-token boundary.
 */
export function registerMobileCanvasMessageSink(sink: MobileCanvasMessageSink | null): void {
  registeredCanvasSink = sink;
}

/**
 * Posts a `MobileCanvasToHostMessage` through the registered sink (or the explicit override used
 * by host adapters and unit tests). Returns `false` when no canvas host is attached, which is the
 * normal case for desktop/web rendering of the same editor blocks.
 */
export function postMobileCanvasBridgeMessage(
  message: MobileCanvasToHostMessageInput,
  sink?: MobileCanvasMessageSink | null,
): boolean {
  const target = sink ?? registeredCanvasSink;
  if (!target) return false;
  try {
    target.postMessage(JSON.stringify(message));
    return true;
  } catch {
    // intentional-fallback: host teardown or a rejected sink must never throw inside a UI event handler
    return false;
  }
}

export const MOBILE_CAPTURE_TARGETS = ["daily", "inbox", "clip"] as const;
export type MobileCaptureTarget = (typeof MOBILE_CAPTURE_TARGETS)[number];
