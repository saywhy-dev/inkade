import { cn, PaneHeader, ScrollArea } from "@inkade/ui";
import type React from "react";

export interface InboxDetailShellProps {
  readonly headerLeft: React.ReactNode;
  readonly headerRight?: React.ReactNode | undefined;
  readonly headerOverflow?: React.ReactNode | undefined;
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
  headerOverflow,
  headerClassName,
  contentWidthClassName = "max-w-[72ch]",
  bodyClassName,
  children,
}: InboxDetailShellProps): React.ReactElement {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PaneHeader
        actions={headerRight}
        className={headerClassName}
        overflow={headerOverflow}
        seamGroup="inbox"
      >
        {headerLeft}
      </PaneHeader>

      <ScrollArea className="min-h-0 flex-1" lockAxis="x" scrollFade>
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
