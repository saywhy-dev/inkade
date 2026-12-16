"use client";

import {
  Tabs as CuTabs,
  TabsList as CuTabsList,
  TabsPanel as CuTabsPanel,
  TabsTab as CuTabsTab,
  type TabsListProps as CuTabsListProps,
  type TabsProps as CuTabsProps,
  type TabsTabProps as CuTabsTabProps,
} from "@ctrl-ui/react/ui/tabs";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export type TabsVariant = "default" | "underline" | "browser" | "strip";
export type TabsSize = "default" | "sm";

export function Tabs({ className, ...props }: CuTabsProps): React.ReactElement {
  return (
    <CuTabs
      {...props}
      className={cn("flex flex-col gap-2 data-[orientation=vertical]:flex-row", className)}
    />
  );
}

export function TabsList({
  className,
  size = "default",
  variant = "default",
  ...props
}: Omit<CuTabsListProps, "size" | "variant"> & {
  size?: TabsSize | undefined;
  variant?: TabsVariant | undefined;
}): React.ReactElement {
  const isInkadeVariant = variant === "underline" || variant === "strip";
  const resolvedVariant =
    variant === "browser" || variant === "strip" ? "browser" : "default";

  return (
    <CuTabsList
      {...props}
      className={cn(
        "[--inkade-touch-expand-block-pad:6px] [--inkade-touch-expand-inline-pad:0px]",
        className,
      )}
      data-inkade-tabs-variant={isInkadeVariant ? variant : undefined}
      size={size === "sm" ? "sm" : "md"}
      variant={resolvedVariant}
    />
  );
}

export function TabsTab(props: CuTabsTabProps): React.ReactElement {
  return <CuTabsTab data-touch-expand="true" {...props} />;
}
export const TabsPanel = CuTabsPanel;
export const TabsTrigger = TabsTab;
export const TabsContent = CuTabsPanel;
export type { CuTabsTabProps as TabsTabProps };
