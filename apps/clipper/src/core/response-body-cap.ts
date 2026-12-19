/**
 * Streams a fetch response body while enforcing a hard byte cap, so a page-controlled URL can
 * never make the service worker buffer an unbounded response before it is rejected.
 *
 * When `signal` is provided, abort cancels the locked reader directly (instead of calling
 * `body.cancel()` on an already-locked stream) and races pending `read()` calls so stalled
 * streams settle promptly. Returns `null` when the byte cap is exceeded or `signal` aborts.
 * Empty/missing body resolves to an empty array unless `signal` is already aborted.
 */
export async function readResponseBytesCapped(
  body: ReadableStream<Uint8Array> | null | undefined,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  if (!body) return signal?.aborted ? null : new Uint8Array(0);

  const reader = body.getReader();
  let cancelPromise: Promise<void> | null = null;
  const cancelReader = (): Promise<void> => {
    cancelPromise ??= reader.cancel(signal?.reason).catch(() => {
      /* best-effort stream abort after cap overflow, abort signal, or read failure */
    });
    return cancelPromise;
  };

  let abortListener: (() => void) | undefined;
  let abortRace: Promise<{ readonly aborted: true }> | undefined;
  if (signal) {
    abortRace = new Promise<{ readonly aborted: true }>((resolve) => {
      abortListener = () => {
        void cancelReader();
        resolve({ aborted: true });
      };
      if (signal.aborted) {
        abortListener();
        return;
      }
      signal.addEventListener("abort", abortListener, { once: true });
    });
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    if (signal?.aborted) {
      await cancelReader();
      return null;
    }
    for (;;) {
      let result: Awaited<ReturnType<typeof reader.read>>;
      if (abortRace) {
        const readPromise = reader.read().then((chunk) => ({
          aborted: false as const,
          result: chunk,
        }));
        readPromise.catch(() => {
          /* avoid unhandled rejection when abort wins the race before read() settles */
        });
        const outcome = await Promise.race([readPromise, abortRace]);
        if (outcome.aborted) {
          await cancelReader();
          return null;
        }
        result = outcome.result;
      } else {
        result = await reader.read();
      }
      if (signal?.aborted) {
        await cancelReader();
        return null;
      }
      if (result.done) break;
      if (!result.value) continue;
      total += result.value.byteLength;
      if (total > maxBytes) {
        await cancelReader();
        return null;
      }
      chunks.push(result.value);
    }
  } catch (err) {
    await cancelReader();
    if (signal?.aborted) return null;
    throw err;
  } finally {
    if (signal && abortListener) {
      signal.removeEventListener("abort", abortListener);
    }
    reader.releaseLock();
  }

  if (signal?.aborted) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
