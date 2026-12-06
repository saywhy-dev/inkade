import { cn } from "../lib/utils.ts";

/**
 * Shared centered / mobile-bottom-sheet popup surface classes for Dialog and AlertDialog.
 */
export function popupSurfaceClassName({
  bottomStickOnMobile = true,
  className,
}: {
  readonly bottomStickOnMobile?: boolean | undefined;
  readonly className?: string | undefined;
}): string {
  return cn(
    "top-1/2 -translate-y-1/2 max-h-[calc(100dvh-3rem)]",
    bottomStickOnMobile &&
      "max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0 max-sm:w-full max-sm:max-w-none max-sm:max-h-[92dvh] max-sm:rounded-b-none",
    className,
  );
}
