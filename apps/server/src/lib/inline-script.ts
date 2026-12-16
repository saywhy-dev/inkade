/**
 * Safely serializes arbitrary JSON values for embedding inside an inline HTML `<script>` tag,
 * escaping HTML delimiters (`<`, `>`, `&`) and JS line separators (`\u2028`, `\u2029`).
 */
export function safeJsonForInlineScript(value: unknown): string {
  return (JSON.stringify(value) ?? "null")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
