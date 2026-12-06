import { cn, ScrollArea } from "@inkade/ui";
import type React from "react";

export interface InboxDetailShellProps {
  readonly headerLeft: React.ReactNode;
  readonly headerRight: React.ReactNode;
  readonly headerClassName?: string | undefined;
  readonly contentWidthClassName?: string | undefined;
  readonly bodyClassName?: string | undefined;
  readonly children: React.ReactNode;
}

/**
 * Shared two-part layout shell (sticky top bar + scrollable centered body)
 * unified across Inbox document and thread detail views.
 */
export function InboxDetailShell({
  headerLeft,
  headerRight,
  headerClassName,
  contentWidthClassName = "max-w-[72ch]",
  bodyClassName,
  children,
}: InboxDetailShellProps): React.ReactElement {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className={cn(
          "flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background px-4 py-1.5 sm:py-0",
          headerClassName,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">{headerLeft}</div>
        <div className="flex flex-wrap items-center gap-1">{headerRight}</div>
      </div>

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div
          className={cn(
            "mx-auto flex w-full flex-col gap-4 px-4 py-6 lg:px-8",
            contentWidthClassName,
            bodyClassName,
          )}
        >
          {children}
        </div>
      </ScrollArea>
    </div>
  );
}
