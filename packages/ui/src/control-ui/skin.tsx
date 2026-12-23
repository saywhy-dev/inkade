"use client";

import type {
  ControlUiSkin,
  SkinIconComponent,
  SkinIconProps,
  SkinIcons,
} from "@ctrl-ui/react/skin";
import { SkinProvider } from "@ctrl-ui/react/skin-provider";
import React, { useEffect, useMemo } from "react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  BlendIcon,
  CheckCircleIcon,
  CheckIcon,
  ChecklistIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  ChevronUpIcon,
  CircleGraphIcon,
  ClockIcon,
  CloseCircleIcon,
  CloseIcon,
  CodeSquareIcon,
  CopyIcon,
  CornerDownLeftIcon,
  CornerRadiusIcon,
  DocumentIcon,
  EyeClosedIcon,
  EyeIcon,
  FolderIcon,
  GlobalIcon,
  GripHorizontalIcon,
  GripVerticalIcon,
  HandIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ImageIcon,
  InfoCircleIcon,
  LayersIcon,
  Link2Icon,
  LinkIcon,
  ListOrderedCheckIcon,
  ListUnorderedIcon,
  MaximizeIcon,
  MaximizeSquareIcon,
  MenuIcon,
  MicrophoneIcon,
  MinusCircleIcon,
  MonitorIcon,
  MoonIcon,
  MoreHorizontalIcon,
  MoveIcon,
  PanelLeftIcon,
  ParagraphIcon,
  PenIcon,
  PipetteIcon,
  PipIcon,
  PlusCircleIcon,
  QuoteIcon,
  RefreshIcon,
  ReplyIcon,
  SearchIcon,
  ShieldKeyholeIcon,
  SidebarRightIcon,
  StopIcon,
  SunIcon,
  TableIcon,
  TextSquareIcon,
  UploadMinimalIcon,
  useIconPack,
  UserIcon,
  UsersIcon,
  VolumeIcon,
  WidgetIcon,
} from "../icons/index.ts";
import {
  InkadeSkinScopeContext,
  registerInkadeFixedLightSkinResolver,
} from "../lib/overlay-scope-core.tsx";
import { SketchStrokeRuntime } from "../vendor/skins/sketch/sketch-stroke-runtime.tsx";
import {
  DEFAULT_INKADE_SKIN_ID,
  isFixedLightInkadeSkin,
  isInkadeSkinId,
  type InkadeSkinId,
} from "./skin-ids.ts";
import { isControlUiSkinLoaded, loadControlUiSkinCss } from "./skin-loader.ts";

registerInkadeFixedLightSkinResolver(
  (skinId) => isInkadeSkinId(skinId) && isFixedLightInkadeSkin(skinId),
);

export { DEFAULT_INKADE_SKIN_ID, INKADE_SKIN_IDS, isInkadeSkinId, type InkadeSkinId } from "./skin-ids.ts";

/**
 * Inkade skin contract. `colorScheme` and `motion` are intentionally excluded:
 * setting either makes Control UI lock `.dark` on <html> or strip Inkade's
 * persisted `data-motion` attribute.
 */
export type InkadeSkin = Omit<ControlUiSkin, "colorScheme" | "motion"> & {
  readonly id: InkadeSkinId;
};

/** Placeholder category glyph for CU's emoji picker, which Inkade never renders. */
function EmojiCategoryIcon(props: React.ComponentProps<"svg">): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.5}
      viewBox="0 0 24 24"
      {...props}
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5c.9 1.2 2.1 1.8 3.5 1.8s2.6-.6 3.5-1.8" />
      <path d="M9 9.5h.01M15 9.5h.01" />
    </svg>
  );
}

type SkinIconSourceProps = Pick<
  React.SVGProps<SVGSVGElement>,
  "className" | "style" | "aria-hidden" | "aria-label"
>;

/** Adapts semantic Inkade icon components to Control UI's `SkinIconComponent`. */
function wrapSkinIcon<P extends SkinIconSourceProps>(
  Icon: React.ComponentType<P> & (Record<never, never> extends P ? object : never),
): SkinIconComponent {
  return function InkadeSkinIcon(props: SkinIconProps): React.ReactElement {
    return React.createElement(Icon as React.ComponentType<SkinIconProps>, props);
  };
}

/** Every icon key Control UI reads from `skin.icons` across its UI modules. */
export const INKADE_SKIN_ICONS: SkinIcons = {
  check: wrapSkinIcon(CheckIcon),
  chevronDown: wrapSkinIcon(ChevronDownIcon),
  chevronLeft: wrapSkinIcon(ChevronLeftIcon),
  chevronRight: wrapSkinIcon(ChevronRightIcon),
  chevronUp: wrapSkinIcon(ChevronUpIcon),
  chevronsDownUp: wrapSkinIcon(ChevronsDownUpIcon),
  chevronsUpDown: wrapSkinIcon(ChevronsUpDownIcon),
  close: wrapSkinIcon(CloseIcon),
  copy: wrapSkinIcon(CopyIcon),
  emojiActivities: wrapSkinIcon(EmojiCategoryIcon),
  emojiFlags: wrapSkinIcon(EmojiCategoryIcon),
  emojiFood: wrapSkinIcon(EmojiCategoryIcon),
  emojiNature: wrapSkinIcon(EmojiCategoryIcon),
  emojiObjects: wrapSkinIcon(EmojiCategoryIcon),
  emojiOther: wrapSkinIcon(EmojiCategoryIcon),
  emojiPeople: wrapSkinIcon(EmojiCategoryIcon),
  emojiSmileys: wrapSkinIcon(EmojiCategoryIcon),
  emojiSymbols: wrapSkinIcon(EmojiCategoryIcon),
  emojiTravel: wrapSkinIcon(EmojiCategoryIcon),
  error: wrapSkinIcon(AlertCircleIcon),
  eyeDropper: wrapSkinIcon(PipetteIcon),
  file: wrapSkinIcon(DocumentIcon),
  globe: wrapSkinIcon(GlobalIcon),
  gripVertical: wrapSkinIcon(GripVerticalIcon),
  info: wrapSkinIcon(InfoCircleIcon),
  maximize: wrapSkinIcon(MaximizeIcon),
  menu: wrapSkinIcon(MenuIcon),
  minus: wrapSkinIcon(MinusCircleIcon),
  more: wrapSkinIcon(MoreHorizontalIcon),
  noNewline: wrapSkinIcon(CornerDownLeftIcon),
  panelLeft: wrapSkinIcon(PanelLeftIcon),
  panelRight: wrapSkinIcon(SidebarRightIcon),
  plus: wrapSkinIcon(PlusCircleIcon),
  search: wrapSkinIcon(SearchIcon),
  spinner: wrapSkinIcon(RefreshIcon),
  success: wrapSkinIcon(CheckCircleIcon),
  upload: wrapSkinIcon(UploadMinimalIcon),
  warning: wrapSkinIcon(AlertTriangleIcon),
  clock: wrapSkinIcon(ClockIcon),
  pending: wrapSkinIcon(ClockIcon),
  permission: wrapSkinIcon(ShieldKeyholeIcon),
  waiting: wrapSkinIcon(ClockIcon),
  agent: wrapSkinIcon(UsersIcon),
  arrowDown: wrapSkinIcon(ArrowDownIcon),
  arrowLeft: wrapSkinIcon(ArrowLeftIcon),
  arrowRight: wrapSkinIcon(ArrowRightIcon),
  arrowUp: wrapSkinIcon(ArrowUpIcon),
  blend: wrapSkinIcon(BlendIcon),
  bulletList: wrapSkinIcon(ListUnorderedIcon),
  cancelled: wrapSkinIcon(CloseCircleIcon),
  codeBlock: wrapSkinIcon(CodeSquareIcon),
  cornerRadius: wrapSkinIcon(CornerRadiusIcon),
  divider: wrapSkinIcon(MinusCircleIcon),
  edit: wrapSkinIcon(PenIcon),
  externalLink: wrapSkinIcon(ArrowUpRightIcon),
  folder: wrapSkinIcon(FolderIcon),
  gripHorizontal: wrapSkinIcon(GripHorizontalIcon),
  heading1: wrapSkinIcon(Heading1Icon),
  heading2: wrapSkinIcon(Heading2Icon),
  heading3: wrapSkinIcon(Heading3Icon),
  hidden: wrapSkinIcon(EyeClosedIcon),
  image: wrapSkinIcon(ImageIcon),
  layers: wrapSkinIcon(LayersIcon),
  link: wrapSkinIcon(LinkIcon),
  microphone: wrapSkinIcon(MicrophoneIcon),
  neutral: wrapSkinIcon(MinusCircleIcon),
  orderedList: wrapSkinIcon(ListOrderedCheckIcon),
  paragraph: wrapSkinIcon(ParagraphIcon),
  pictureInPicture: wrapSkinIcon(PipIcon),
  properties: wrapSkinIcon(WidgetIcon),
  quote: wrapSkinIcon(QuoteIcon),
  reply: wrapSkinIcon(ReplyIcon),
  rotate: wrapSkinIcon(RefreshIcon),
  speaker: wrapSkinIcon(VolumeIcon),
  stop: wrapSkinIcon(StopIcon),
  table: wrapSkinIcon(TableIcon),
  taskList: wrapSkinIcon(ChecklistIcon),
  themeDark: wrapSkinIcon(MoonIcon),
  themeLight: wrapSkinIcon(SunIcon),
  themeSystem: wrapSkinIcon(MonitorIcon),
  toolEllipse: wrapSkinIcon(CircleGraphIcon),
  toolFrame: wrapSkinIcon(MaximizeIcon),
  toolHand: wrapSkinIcon(HandIcon),
  toolMove: wrapSkinIcon(MoveIcon),
  toolRectangle: wrapSkinIcon(MaximizeSquareIcon),
  toolText: wrapSkinIcon(TextSquareIcon),
  unlink: wrapSkinIcon(Link2Icon),
  user: wrapSkinIcon(UserIcon),
  visible: wrapSkinIcon(EyeIcon),
};

export function createInkadeSkin(overrides: Partial<InkadeSkin> = {}): InkadeSkin {
  return {
    id: DEFAULT_INKADE_SKIN_ID,
    sidebarLayout: "sidebar",
    scrollAreaScrollbarVisibility: "hover",
    indicators: {
      sidebar: "slide",
      tree: "slide",
      "button-group": "hover",
    },
    icons: INKADE_SKIN_ICONS,
    ...overrides,
  };
}

export const inkadeSkin: InkadeSkin = createInkadeSkin();

/**
 * Keeps `data-skin` on the last skin whose stylesheet actually exists.
 *
 * `data-skin` used to be applied on the very first render while the lazy CSS chunk was still in
 * flight, so a persisted `xp`/`sketch`/`windows-98` workspace painted the unbranded @ctrl-ui base
 * palette and then visibly flipped to the real skin (two colour flashes on every cold load).
 * The previous loaded skin stays active until the target chunk resolves.
 */
function useLoadedSkinId(skinId: InkadeSkinId): InkadeSkinId {
  const [loadedSkinId, setLoadedSkinId] = React.useState<InkadeSkinId>(() =>
    isControlUiSkinLoaded(skinId) ? skinId : DEFAULT_INKADE_SKIN_ID,
  );

  useEffect(() => {
    if (isControlUiSkinLoaded(skinId)) {
      setLoadedSkinId(skinId);
      return undefined;
    }
    let cancelled = false;
    void loadControlUiSkinCss(skinId)
      .then(() => {
        if (!cancelled) setLoadedSkinId(skinId);
      })
      .catch(() => {
        /* Keep the previous loaded skin styling if the lazy stylesheet fails to load. */
      });
    return () => {
      cancelled = true;
    };
  }, [skinId]);

  return loadedSkinId;
}

/**
 * Scopes Control UI tokens to the app content subtree. `data-skin` must never be
 * placed on <html> — that would activate Control UI's root skin scope.
 */
export function InkadeSkinBoundary({
  children,
  skin = inkadeSkin,
}: {
  children: React.ReactNode;
  skin?: InkadeSkin | undefined;
}): React.ReactElement {
  const { packId } = useIconPack();
  const activeSkinId = useLoadedSkinId(skin.id);
  const fixedLight = isFixedLightInkadeSkin(activeSkinId);
  const scopeContextValue = useMemo(
    () => ({
      skinId: activeSkinId,
      fixedLight,
      iconPackId: packId,
    }),
    [activeSkinId, fixedLight, packId],
  );
  return (
    <SkinProvider skin={skin}>
      <InkadeSkinScopeContext value={scopeContextValue}>
        <div
          className="contents"
          data-fixed-light={fixedLight ? "true" : undefined}
          data-icon-pack={packId}
          data-inkade-skin-boundary="true"
          data-skin={activeSkinId}
        >
          {activeSkinId === "sketch" ? <SketchStrokeRuntime /> : null}
          {children}
        </div>
      </InkadeSkinScopeContext>
    </SkinProvider>
  );
}
