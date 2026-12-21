import {
  MOBILE_BRIDGE_SESSION_TOKEN_FIELD,
  mobileBridgeSessionTokenSchema,
  mobileCanvasToHostMessageSchema,
  type MobileCanvasToHostMessage,
} from "./mobile-bridge.ts";
import {
  MOBILE_CAPTURE_TARGETS,
  parseMobileHostMessage,
  postMobileCanvasBridgeMessage,
  registerMobileCanvasMessageSink,
  unwrapBridgePayload,
  type MobileCanvasMessageSink,
  type MobileCaptureTarget,
} from "./mobile-bridge-pure.ts";

export {
  MOBILE_CAPTURE_TARGETS,
  parseMobileHostMessage,
  postMobileCanvasBridgeMessage,
  registerMobileCanvasMessageSink,
  type MobileCanvasMessageSink,
  type MobileCaptureTarget,
};

export interface ParsedMobileCanvasEnvelope {
  readonly message: MobileCanvasToHostMessage;
  readonly sessionToken?: string | undefined;
}

function readEnvelopeRecord(raw: unknown): Record<string, unknown> | null {
  const unwrapped = unwrapBridgePayload(raw);
  if (typeof unwrapped !== "object" || unwrapped === null || Array.isArray(unwrapped)) {
    return null;
  }
  return unwrapped as Record<string, unknown>;
}

/**
 * Validates an incoming WebView-to-host canvas message (including optional signed token envelopes)
 * and extracts the validated message plus its presented bridge session token.
 */
export function parseMobileCanvasMessageEnvelope(
  raw: unknown,
): ParsedMobileCanvasEnvelope | null {
  const record = readEnvelopeRecord(raw);
  if (!record) return null;

  if (MOBILE_BRIDGE_SESSION_TOKEN_FIELD in record && "message" in record) {
    const tokenParsed = mobileBridgeSessionTokenSchema.safeParse(
      record[MOBILE_BRIDGE_SESSION_TOKEN_FIELD],
    );
    if (!tokenParsed.success) return null;
    const messageParsed = mobileCanvasToHostMessageSchema.safeParse(record.message);
    if (!messageParsed.success) return null;
    if (messageParsed.data.kind === "bridge_auth_mismatch") return null;
    return {
      message: messageParsed.data,
      sessionToken: tokenParsed.data,
    };
  }

  const parsed = mobileCanvasToHostMessageSchema.safeParse(record);
  if (!parsed.success) return null;
  const inlineToken =
    "sessionToken" in parsed.data && typeof parsed.data.sessionToken === "string"
      ? parsed.data.sessionToken
      : undefined;
  return {
    message: parsed.data,
    ...(inlineToken ? { sessionToken: inlineToken } : {}),
  };
}

/**
 * Validates an incoming WebView-to-host canvas message at the RN bridge boundary.
 */
export function parseMobileCanvasMessage(raw: unknown): MobileCanvasToHostMessage | null {
  return parseMobileCanvasMessageEnvelope(raw)?.message ?? null;
}
