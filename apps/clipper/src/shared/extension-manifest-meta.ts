export const INKADE_DNR_RULE_BASE_ID = 91001;

export interface AntiHotlinkCdnSpec {
  readonly idOffset: number;
  readonly hostPermissions: readonly string[];
  readonly requestDomains: readonly string[];
  readonly referer: string;
}

/** Shared anti-hotlink CDN specifications consumed by both MV3 manifests and runtime DNR rules. */
export const ANTI_HOTLINK_CDN_SPECS: readonly AntiHotlinkCdnSpec[] = [
  {
    idOffset: 0,
    hostPermissions: ["https://mmbiz.qpic.cn/*"],
    requestDomains: ["qpic.cn", "qlogo.cn"],
    referer: "https://mp.weixin.qq.com/",
  },
  {
    idOffset: 1,
    hostPermissions: ["https://*.doubanio.com/*"],
    requestDomains: ["doubanio.com"],
    referer: "https://www.douban.com/",
  },
  {
    idOffset: 2,
    hostPermissions: ["https://cdnfile.sspai.com/*"],
    requestDomains: ["cdnfile.sspai.com"],
    referer: "https://sspai.com/",
  },
  {
    idOffset: 3,
    hostPermissions: ["https://*.zhimg.com/*"],
    requestDomains: ["zhimg.com"],
    referer: "https://www.zhihu.com/",
  },
  {
    idOffset: 4,
    hostPermissions: ["https://*.xhscdn.com/*"],
    requestDomains: ["xhscdn.com"],
    referer: "https://www.xiaohongshu.com/",
  },
  {
    idOffset: 5,
    hostPermissions: ["https://*.hdslb.com/*"],
    requestDomains: ["hdslb.com"],
    referer: "https://www.bilibili.com/",
  },
] as const;

export const ANTI_HOTLINK_HOST_PERMISSIONS: readonly string[] = [
  "http://127.0.0.1/*",
  "http://localhost/*",
  ...ANTI_HOTLINK_CDN_SPECS.flatMap((spec) => spec.hostPermissions),
  "https://pbs.twimg.com/*",
];

export const EXTENSION_COMMANDS = {
  executeAction: "_execute_action",
  quickClip: "quick-clip",
  clipSelection: "clip-selection",
  regionPicker: "toggle-region-picker",
  toggleReader: "toggle-reader",
} as const;

export type ClipperShortcutLabelKey =
  | "clipper.shortcutOpenPopup"
  | "clipper.shortcutQuickClip"
  | "clipper.shortcutClipSelection"
  | "clipper.shortcutRegionPicker"
  | "clipper.shortcutToggleReader";

export type ClipperShortcutDescriptionKey =
  | "clipper.shortcutOpenPopupDesc"
  | "clipper.shortcutQuickClipDesc"
  | "clipper.shortcutClipSelectionDesc"
  | "clipper.shortcutRegionPickerDesc"
  | "clipper.shortcutToggleReaderDesc";

export interface ExtensionCommandSpec {
  readonly name: string;
  readonly labelKey: ClipperShortcutLabelKey;
  /** `@inkade/i18n/clipper` key for the command description (extension tooltip & store listing). */
  readonly descriptionKey: ClipperShortcutDescriptionKey;
  readonly fallbackShortcut: string;
  readonly suggestedKey?: {
    readonly default: string;
    readonly mac: string;
  };
}

/** Shared command catalog consumed by build-time MV3 manifests, background command listener, and ShortcutsPanel UI. */
export const EXTENSION_COMMAND_SPECS: readonly ExtensionCommandSpec[] = [
  {
    name: EXTENSION_COMMANDS.executeAction,
    labelKey: "clipper.shortcutOpenPopup",
    descriptionKey: "clipper.shortcutOpenPopupDesc",
    suggestedKey: { default: "Ctrl+Shift+K", mac: "Command+Shift+K" },
    fallbackShortcut: "⌘⇧K / Ctrl+Shift+K",
  },
  {
    name: EXTENSION_COMMANDS.quickClip,
    labelKey: "clipper.shortcutQuickClip",
    descriptionKey: "clipper.shortcutQuickClipDesc",
    suggestedKey: { default: "Alt+Shift+C", mac: "Alt+Shift+C" },
    fallbackShortcut: "⌥⇧C / Alt+Shift+C",
  },
  {
    name: EXTENSION_COMMANDS.clipSelection,
    labelKey: "clipper.shortcutClipSelection",
    descriptionKey: "clipper.shortcutClipSelectionDesc",
    suggestedKey: { default: "Alt+Shift+H", mac: "Alt+Shift+H" },
    fallbackShortcut: "⌥⇧H / Alt+Shift+H",
  },
  {
    name: EXTENSION_COMMANDS.regionPicker,
    labelKey: "clipper.shortcutRegionPicker",
    descriptionKey: "clipper.shortcutRegionPickerDesc",
    suggestedKey: { default: "Alt+Shift+S", mac: "Alt+Shift+S" },
    fallbackShortcut: "⌥⇧S / Alt+Shift+S",
  },
  {
    name: EXTENSION_COMMANDS.toggleReader,
    labelKey: "clipper.shortcutToggleReader",
    descriptionKey: "clipper.shortcutToggleReaderDesc",
    fallbackShortcut: "",
  },
] as const;

export function buildManifestCommands(
  translate: (key: ClipperShortcutDescriptionKey) => string,
): Record<
  string,
  { readonly description: string; readonly suggested_key?: { readonly default: string; readonly mac: string } }
> {
  const out: Record<
    string,
    { readonly description: string; readonly suggested_key?: { readonly default: string; readonly mac: string } }
  > = {};
  for (const spec of EXTENSION_COMMAND_SPECS) {
    out[spec.name] = {
      ...(spec.suggestedKey ? { suggested_key: spec.suggestedKey } : {}),
      description: translate(spec.descriptionKey),
    };
  }
  return out;
}
