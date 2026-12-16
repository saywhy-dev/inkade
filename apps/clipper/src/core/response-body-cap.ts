/**
 * Streams a fetch response body while enforcing a hard byte cap, so a page-controlled URL can
 * never make the service worker buffer an unbounded response before it is rejected.
 *
 * Returns `null` as soon as the cap is exceeded (the reader is cancelled, which aborts the
 * transfer). `""`/empty input resolves to an empty array.
 */
export async function readResponseBytesCapped(
  body: ReadableStream<Uint8Array> | null | undefined,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {
          /* best-effort stream abort after the byte cap was exceeded */
        });
        return null;
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {
      /* best-effort stream abort on read failure */
    });
    throw err;
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
