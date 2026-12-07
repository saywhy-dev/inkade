import "../src/storage/runtime-polyfills.ts";
import { formatCaptureRoutePath } from "../src/lib/capture-intent.ts";
import { mapDeepLinkToShellAction } from "../src/shell/web-shell-bridge.ts";
import { useAppStore } from "../src/store/app-store.ts";

/**
 * Normalizes incoming `inkade://` deep links and Android `ACTION_SEND` share intents at the
 * Expo Router boundary before Expo Router attempts URL-to-route matching.
 */
export function redirectSystemPath({
  path,
}: {
  readonly path: string;
  readonly initial: boolean;
}): string {
  const action = mapDeepLinkToShellAction(path);
  if (!action) {
    if (path.trim().toLowerCase().startsWith("inkade://")) {
      return "/web";
    }
    return path;
  }

  switch (action.kind) {
    case "capture":
      return formatCaptureRoutePath(action.params);
    case "shell":
      return "/shell";
    case "connect":
      return "/connect";
    case "web_path":
      useAppStore.getState().requestWebNavigation(action.path);
      return "/web";
  }
}
