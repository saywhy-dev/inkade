"use client";

import type { ControlUiSkin, SkinIconComponent, SkinIcons } from "@ctrl-ui/react/skin";
import { SkinProvider } from "@ctrl-ui/react/skin-provider";
import { AddCircleIcon } from "@solar-icons/react/linear/add-circle";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { AltArrowLeftIcon } from "@solar-icons/react/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { AltArrowUpIcon } from "@solar-icons/react/linear/alt-arrow-up";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { DangerCircleIcon } from "@solar-icons/react/linear/danger-circle";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { DocumentIcon } from "@solar-icons/react/linear/document";
import { GlobalIcon } from "@solar-icons/react/linear/global";
import { HamburgerMenuIcon } from "@solar-icons/react/linear/hamburger-menu";
import { InfoCircleIcon } from "@solar-icons/react/linear/info-circle";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { MaximizeIcon } from "@solar-icons/react/linear/maximize";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { MinusCircleIcon } from "@solar-icons/react/linear/minus-circle";
import { PipetteIcon } from "@solar-icons/react/linear/pipette";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { ShieldKeyholeIcon } from "@solar-icons/react/linear/shield-keyhole";
import { SidebarIcon } from "@solar-icons/react/linear/sidebar";
import { SidebarMinimalisticIcon } from "@solar-icons/react/linear/sidebar-minimalistic";
import { SortVerticalIcon } from "@solar-icons/react/linear/sort-vertical";
import { UploadMinimalisticIcon } from "@solar-icons/react/linear/upload-minimalistic";
import type React from "react";
import { CornerDownLeftIcon } from "../icons/SolarCustomIcons.tsx";

export const INKADE_SKIN_IDS = [
  "inkade",
  "refined",
  "modern-apple",
  "linear",
] as const;

export type InkadeSkinId = (typeof INKADE_SKIN_IDS)[number];

export function isInkadeSkinId(value: unknown): value is InkadeSkinId {
  return typeof value === "string" && (INKADE_SKIN_IDS as readonly string[]).includes(value);
}

export const DEFAULT_INKADE_SKIN_ID: InkadeSkinId = "inkade";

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

/** Solar icons type `color` as `string`, CU's `SkinIconComponent` as `string | undefined`. */
function asSkinIcon(icon: unknown): SkinIconComponent {
  return icon as SkinIconComponent;
}

/** Every icon key Control UI reads from `skin.icons` across its UI modules. */
export const INKADE_SKIN_ICONS: SkinIcons = {
  check: asSkinIcon(CheckIcon),
  chevronDown: asSkinIcon(AltArrowDownIcon),
  chevronLeft: asSkinIcon(AltArrowLeftIcon),
  chevronRight: asSkinIcon(AltArrowRightIcon),
  chevronUp: asSkinIcon(AltArrowUpIcon),
  chevronsDownUp: asSkinIcon(AltArrowDownIcon),
  chevronsUpDown: asSkinIcon(SortVerticalIcon),
  close: asSkinIcon(CloseIcon),
  copy: asSkinIcon(CopyIcon),
  emojiActivities: asSkinIcon(EmojiCategoryIcon),
  emojiFlags: asSkinIcon(EmojiCategoryIcon),
  emojiFood: asSkinIcon(EmojiCategoryIcon),
  emojiNature: asSkinIcon(EmojiCategoryIcon),
  emojiObjects: asSkinIcon(EmojiCategoryIcon),
  emojiOther: asSkinIcon(EmojiCategoryIcon),
  emojiPeople: asSkinIcon(EmojiCategoryIcon),
  emojiSmileys: asSkinIcon(EmojiCategoryIcon),
  emojiSymbols: asSkinIcon(EmojiCategoryIcon),
  emojiTravel: asSkinIcon(EmojiCategoryIcon),
  error: asSkinIcon(DangerCircleIcon),
  eyeDropper: asSkinIcon(PipetteIcon),
  file: asSkinIcon(DocumentIcon),
  globe: asSkinIcon(GlobalIcon),
  gripVertical: asSkinIcon(MenuDotsIcon),
  info: asSkinIcon(InfoCircleIcon),
  maximize: asSkinIcon(MaximizeIcon),
  menu: asSkinIcon(HamburgerMenuIcon),
  minus: asSkinIcon(MinusCircleIcon),
  more: asSkinIcon(MenuDotsIcon),
  noNewline: asSkinIcon(CornerDownLeftIcon),
  panelLeft: asSkinIcon(SidebarMinimalisticIcon),
  panelRight: asSkinIcon(SidebarIcon),
  plus: asSkinIcon(AddCircleIcon),
  search: asSkinIcon(MagnifierIcon),
  spinner: asSkinIcon(RefreshIcon),
  success: asSkinIcon(CheckCircleIcon),
  upload: asSkinIcon(UploadMinimalisticIcon),
  warning: asSkinIcon(DangerTriangleIcon),
  clock: asSkinIcon(ClockCircleIcon),
  pending: asSkinIcon(ClockCircleIcon),
  permission: asSkinIcon(ShieldKeyholeIcon),
  waiting: asSkinIcon(ClockCircleIcon),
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
  return (
    <SkinProvider skin={skin}>
      <div className="contents" data-skin={skin.id}>
        {children}
      </div>
    </SkinProvider>
  );
}
