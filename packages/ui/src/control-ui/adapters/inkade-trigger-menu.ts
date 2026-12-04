"use client";

import {
  TriggerMenu as CuTriggerMenu,
  TriggerMenuEmpty as CuTriggerMenuEmpty,
  TriggerMenuGroup as CuTriggerMenuGroup,
  TriggerMenuGroupLabel as CuTriggerMenuGroupLabel,
  TriggerMenuIcon as CuTriggerMenuIcon,
  TriggerMenuItem as CuTriggerMenuItem,
  TriggerMenuList as CuTriggerMenuList,
} from "@ctrl-ui/react/ui/trigger-menu";
import type React from "react";

export type {
  TriggerMenuEmptyProps,
  TriggerMenuGroupLabelProps,
  TriggerMenuGroupProps,
  TriggerMenuIconProps,
  TriggerMenuItemProps,
  TriggerMenuListProps,
  TriggerMenuProps,
} from "@ctrl-ui/react/ui/trigger-menu";

export const TriggerMenu: typeof CuTriggerMenu = CuTriggerMenu;
export const TriggerMenuList: typeof CuTriggerMenuList = CuTriggerMenuList;
export const TriggerMenuItem: typeof CuTriggerMenuItem = CuTriggerMenuItem;
export const TriggerMenuIcon: typeof CuTriggerMenuIcon = CuTriggerMenuIcon;
export const TriggerMenuEmpty: typeof CuTriggerMenuEmpty = CuTriggerMenuEmpty;
export const TriggerMenuGroup: typeof CuTriggerMenuGroup = CuTriggerMenuGroup;
export const TriggerMenuGroupLabel: typeof CuTriggerMenuGroupLabel = CuTriggerMenuGroupLabel;
export type { React };
