"use client";

import {
  Command as CuCommand,
  CommandEmpty as CuCommandEmpty,
  CommandGroup as CuCommandGroup,
  CommandInput as CuCommandInput,
  CommandItem as CuCommandItem,
  CommandList as CuCommandList,
  CommandSeparator as CuCommandSeparator,
  CommandShortcut as CuCommandShortcut,
} from "@ctrl-ui/react/ui/command";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { cn } from "../../lib/utils.ts";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "./inkade-dialog.tsx";

export const Command = CuCommand;

export type CommandDialogProps = React.ComponentProps<typeof Dialog> & {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly className?: string | undefined;
  readonly commandProps?: React.ComponentProps<typeof CuCommand> | undefined;
};

export function CommandDialog({
  title,
  description,
  children,
  className,
  commandProps,
  ...props
}: CommandDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedTitle = title ?? t("common.commandPaletteTitle");
  const resolvedDescription = description ?? t("common.commandPaletteDescription");

  return (
    <Dialog {...props}>
      <DialogPopup className={cn("p-0", className)} showCloseButton={false}>
        <DialogTitle className="sr-only">{resolvedTitle}</DialogTitle>
        <DialogDescription className="sr-only">{resolvedDescription}</DialogDescription>
        <CuCommand
          chrome="embedded"
          label={resolvedTitle}
          {...commandProps}
          className={cn("grid grid-rows-[auto_1fr]", commandProps?.className)}
          data-control-family="popup"
          data-control-ui="command"
          data-popup-kind="command"
          data-slot="dialog-root"
        >
          {children}
        </CuCommand>
      </DialogPopup>
    </Dialog>
  );
}
export const CommandInput = CuCommandInput;
/** CommandList uses Control UI's scroll-driven CSS fade mask instead of a static blur overlay. */
export const CommandList = CuCommandList;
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
