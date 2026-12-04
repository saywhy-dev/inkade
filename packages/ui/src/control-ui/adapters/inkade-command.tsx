"use client";

import { ProgressiveBlur } from "@ctrl-ui/react/ui/progressive-blur";
import {
  Command as CuCommand,
  CommandDialog as CuCommandDialog,
  CommandEmpty as CuCommandEmpty,
  CommandGroup as CuCommandGroup,
  CommandInput as CuCommandInput,
  CommandItem as CuCommandItem,
  CommandList as CuCommandList,
  CommandSeparator as CuCommandSeparator,
  CommandShortcut as CuCommandShortcut,
} from "@ctrl-ui/react/ui/command";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export const Command = CuCommand;
export const CommandDialog = CuCommandDialog;
export const CommandInput = CuCommandInput;
/** Control UI command list plus its built-in progressive bottom blur. */
export function CommandList(
  props: React.ComponentProps<typeof CuCommandList>,
): React.ReactElement {
  return (
    <div className="relative min-h-0">
      <CuCommandList {...props} />
      <ProgressiveBlur
        side="bottom"
        style={{ "--cui-progressive-blur-fade-size": "0px" }}
      />
    </div>
  );
}
export const CommandEmpty = CuCommandEmpty;
export const CommandGroup = CuCommandGroup;
export const CommandItem = CuCommandItem;
export const CommandSeparator = CuCommandSeparator;
export const CommandShortcut = CuCommandShortcut;

/** Control UI has no standalone group label; cmdk groups use `heading`. */
export function CommandGroupLabel({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn("px-2 py-1.5 font-medium text-muted-foreground text-xs", className)}
      data-slot="command-group-label"
      {...props}
    />
  );
}

export function CommandPanel({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", className)}
      data-slot="command-panel"
      {...props}
    />
  );
}

export function CommandFooter({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(
        "flex h-8 shrink-0 items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-4 text-[11px] text-muted-foreground",
        className,
      )}
      data-slot="command-footer"
      {...props}
    />
  );
}
