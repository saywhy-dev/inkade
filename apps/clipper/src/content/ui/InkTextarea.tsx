import type React from "react";

export interface InkTextareaProps
  extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "className"> {
  readonly className?: string | undefined;
  readonly onSubmit?: (() => void) | undefined;
  readonly onCancel?: (() => void) | undefined;
}

/**
 * Shadow DOM textarea primitive shared by highlight and selection popovers.
 * Keeps the local `.ink-popover-textarea` styling and IME-safe Escape / Mod+Enter handling
 * without importing any external UI runtime.
 */
export function InkTextarea({
  className,
  onKeyDown,
  onSubmit,
  onCancel,
  ...props
}: InkTextareaProps): React.ReactElement {
  return (
    <textarea
      {...props}
      className={className ? `ink-popover-textarea ${className}` : "ink-popover-textarea"}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCancel?.();
          return;
        }
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          onSubmit?.();
        }
      }}
    />
  );
}
