import type { ClipperBackgroundMessage } from "../../shared/runtime-protocol.ts";
import { submitClipViaBackground, type BackgroundAck } from "./submitClipViaBackground.ts";

/**
 * Dispatches an action through the background service worker when available,
 * seamlessly falling back to the direct SDK path in isolated environments.
 */
export async function runClipperBgOrDirect<BgRes extends BackgroundAck, DirectRes>(options: {
  readonly message: ClipperBackgroundMessage;
  readonly fallbackError: string;
  readonly onBgSuccess: (res: BgRes) => void | Promise<void>;
  readonly runDirect: () => Promise<DirectRes>;
  readonly onDirectSuccess: (res: DirectRes) => void | Promise<void>;
}): Promise<void> {
  const bgRes = await submitClipViaBackground<BgRes>(options.message, options.fallbackError);
  if (bgRes) {
    await options.onBgSuccess(bgRes);
    return;
  }
  const directRes = await options.runDirect();
  await options.onDirectSuccess(directRes);
}
