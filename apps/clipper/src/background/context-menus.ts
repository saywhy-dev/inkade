import { t } from "@inkade/i18n/clipper";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import {
  getWebExt,
  type WebExtContextMenuInfo,
  type WebExtTab,
} from "../shared/webext.ts";
import {
  handleClipLinkAction,
  handleClipPageAction,
  handleSaveImageAction,
} from "./handlers/clip-actions.ts";
import {
  handleClipSelectionOnlyAction,
  handleSaveHighlightAction,
} from "./handlers/highlight-actions.ts";
import { dispatchUiTriggerToTab } from "./handlers/page-and-pairing.ts";
import {
  MENU_CLIP_LINK,
  MENU_CLIP_PAGE,
  MENU_CLIP_SELECTION,
  MENU_REGION_PICKER,
  MENU_SAVE_HIGHLIGHT,
  MENU_SAVE_IMAGE,
} from "./types.ts";
import { loadSettingsWithI18n } from "./utils.ts";

interface ContextMenuSpec {
  readonly id: string;
  readonly titleKey:
    | "clipper.contextMenuClipPage"
    | "clipper.contextMenuClipLink"
    | "clipper.contextMenuSaveHighlight"
    | "clipper.contextMenuClipSelection"
    | "clipper.contextMenuSaveImage"
    | "clipper.contextMenuRegionPicker";
  readonly contexts: readonly string[];
  readonly onClicked: (info: WebExtContextMenuInfo, tab?: WebExtTab) => Promise<void> | void;
}

const CONTEXT_MENU_SPECS: readonly ContextMenuSpec[] = [
  {
    id: MENU_CLIP_PAGE,
    titleKey: "clipper.contextMenuClipPage",
    contexts: ["page"],
    onClicked: (_info, tab) => handleClipPageAction(tab, true),
  },
  {
    id: MENU_CLIP_LINK,
    titleKey: "clipper.contextMenuClipLink",
    contexts: ["link"],
    onClicked: (info, tab) => (info.linkUrl ? handleClipLinkAction(info.linkUrl, tab) : undefined),
  },
  {
    id: MENU_SAVE_HIGHLIGHT,
    titleKey: "clipper.contextMenuSaveHighlight",
    contexts: ["selection"],
    onClicked: (info, tab) => handleSaveHighlightAction(tab, info.selectionText),
  },
  {
    id: MENU_CLIP_SELECTION,
    titleKey: "clipper.contextMenuClipSelection",
    contexts: ["selection"],
    onClicked: (info, tab) => handleClipSelectionOnlyAction(tab, info.selectionText),
  },
  {
    id: MENU_SAVE_IMAGE,
    titleKey: "clipper.contextMenuSaveImage",
    contexts: ["image"],
    onClicked: (info, tab) => (info.srcUrl ? handleSaveImageAction(info.srcUrl, tab) : undefined),
  },
  {
    id: MENU_REGION_PICKER,
    titleKey: "clipper.contextMenuRegionPicker",
    contexts: ["page"],
    onClicked: (_info, tab) =>
      dispatchUiTriggerToTab(tab?.id, CLIPPER_MESSAGES.startRegionPicker),
  },
];

const CONTEXT_MENU_BY_ID = new Map(CONTEXT_MENU_SPECS.map((spec) => [spec.id, spec]));

export async function registerContextMenus(): Promise<void> {
  const ext = getWebExt();
  if (!ext?.contextMenus) return;
  await loadSettingsWithI18n();

  try {
    await ext.contextMenus.removeAll?.();
  } catch {
    // ignore
  }

  for (const spec of CONTEXT_MENU_SPECS) {
    ext.contextMenus.create({
      id: spec.id,
      title: t(spec.titleKey),
      contexts: spec.contexts,
    });
  }
}

export function registerContextMenuClickListener(): void {
  const ext = getWebExt();
  ext?.contextMenus?.onClicked?.addListener((info, tab) => {
    const spec = CONTEXT_MENU_BY_ID.get(String(info.menuItemId));
    if (spec) {
      void spec.onClicked(info, tab);
    }
  });
}
