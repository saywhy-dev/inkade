import { EXTENSION_COMMANDS } from "../shared/extension-manifest-meta.ts";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { getWebExt, type WebExtTab } from "../shared/webext.ts";
import { handleClipPageAction } from "./handlers/clip-actions.ts";
import { handleSaveHighlightAction } from "./handlers/highlight-actions.ts";
import { dispatchUiTriggerToTab } from "./handlers/page-and-pairing.ts";

const COMMAND_HANDLERS: Readonly<Record<string, (tab: WebExtTab | undefined) => Promise<void>>> = {
  [EXTENSION_COMMANDS.quickClip]: (tab) => handleClipPageAction(tab, false),
  [EXTENSION_COMMANDS.clipSelection]: (tab) => handleSaveHighlightAction(tab),
  [EXTENSION_COMMANDS.regionPicker]: (tab) =>
    dispatchUiTriggerToTab(tab?.id, CLIPPER_MESSAGES.startRegionPicker),
  [EXTENSION_COMMANDS.toggleReader]: (tab) =>
    dispatchUiTriggerToTab(tab?.id, CLIPPER_MESSAGES.toggleReader),
};

export function registerCommandListener(): void {
  const ext = getWebExt();
  ext?.commands?.onCommand?.addListener((command) => {
    const handler = Object.hasOwn(COMMAND_HANDLERS, command) ? COMMAND_HANDLERS[command] : undefined;
    if (!handler) return;
    void (async () => {
      const tabs = (await ext.tabs?.query({ active: true, currentWindow: true })) ?? [];
      await handler(tabs[0]);
    })();
  });
}
