/**
 * Clipboard write that reports failure instead of silently dropping the copy. Requires a real
 * `navigator.clipboard.writeText` (secure context); callers surface the boolean honestly.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard?.writeText) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
