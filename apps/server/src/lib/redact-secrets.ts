/**
 * Canonical redaction for third-party error text before it is surfaced to users, persisted, or
 * written to logs. Provider error bodies may echo request credentials verbatim (e.g. an upstream
 * 401 that reflects `Authorization: Bearer <workspace key>`), so never trust their wording.
 */

const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /Bearer\s+[^\s"'`,;}\]]+/gi,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bink_[A-Za-z0-9_-]{8,}/g,
  /\bapi[_-]?key\s*[:=]\s*["']?[^\s"'`,;}\]]+/gi,
  /\bx-api-key\s*[:=]\s*["']?[^\s"'`,;}\]]+/gi,
  /\bX-Amz-(?:Signature|Credential|Security-Token)=[^\s&"'`,;}\]]+/gi,
  /\bSignature=[0-9a-f]{16,}\b/gi,
  /\bAWS4-HMAC-SHA256\b(?:\s+[^\r\n"']+)?/gi,
];

function secretVariants(secret: string): readonly string[] {
  const encoded = encodeURIComponent(secret);
  const variants = new Set<string>([secret, encoded, encoded.replace(/%20/g, "+")]);
  return [...variants].sort((left, right) => right.length - left.length);
}

/** Removes known secrets and common credential shapes from arbitrary text. */
export function redactSensitiveSecrets(
  text: string,
  knownSecrets: readonly string[] = [],
): string {
  let redacted = text;
  for (const secret of knownSecrets) {
    if (!secret || !secret.trim()) continue;
    for (const variant of secretVariants(secret)) {
      redacted = redacted.split(variant).join("[REDACTED]");
    }
  }
  for (const pattern of CREDENTIAL_PATTERNS) {
    redacted = redacted.replace(pattern, "[REDACTED]");
  }
  return redacted;
}

function safeString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Turns an upstream error into a log-safe plain object. Pino's `err` serializer forwards every
 * enumerable property of AI SDK errors (including `responseBody` and `data`), so callers must log
 * the returned object under a different key instead of passing the raw error as `err`.
 */
export function redactErrorForLogging(
  err: unknown,
  knownSecrets: readonly string[] = [],
): Record<string, unknown> {
  if (!(err instanceof Error)) {
    return {
      name: "Error",
      message: redactSensitiveSecrets(typeof err === "string" ? err : String(err), knownSecrets),
    };
  }
  const rec = err as Error & Record<string, unknown>;
  const result: Record<string, unknown> = {
    name: rec.name,
    message: redactSensitiveSecrets(rec.message, knownSecrets),
  };
  const stack = safeString(rec.stack);
  if (stack) result.stack = redactSensitiveSecrets(stack, knownSecrets);
  const statusCode = rec.statusCode;
  if (typeof statusCode === "number") result.statusCode = statusCode;
  const responseBody = safeString(rec.responseBody);
  if (responseBody) result.responseBody = redactSensitiveSecrets(responseBody, knownSecrets);
  return result;
}
