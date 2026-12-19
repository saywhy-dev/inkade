import type { RichMarkdownComposerProps } from "@inkade/editor/composer";
import type { InkadeRichTextProps } from "@inkade/editor/render";
import { cn, Textarea } from "@inkade/ui/primitives";
import React, { Suspense, lazy } from "react";

const AsyncRichMarkdownComposer = lazy(() =>
  import("@inkade/editor/composer").then((mod) => ({
    default: mod.RichMarkdownComposer,
  })),
);

const AsyncInkadeRichText = lazy(() =>
  import("@inkade/editor/render").then((mod) => ({
    default: mod.InkadeRichText,
  })),
);

/** Lazy wrapper keeping TipTap/ProseMirror off popup & sidepanel initial load critical paths. */
export function LazyRichMarkdownComposer(props: RichMarkdownComposerProps): React.ReactElement {
  return (
    <Suspense
      fallback={
        <Textarea
          aria-label={props.ariaLabel}
          autoFocus={props.autoFocus}
          className={cn("w-full text-xs", props.maxHeightClassName, props.className)}
          data-testid={props.testId}
          id={props.id}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.placeholder}
          readOnly={props.readOnly}
          rows={props.minRows ?? 2}
          size="sm"
          value={props.value}
        />
      }
    >
      <AsyncRichMarkdownComposer {...props} />
    </Suspense>
  );
}

/** Lazy wrapper keeping react-markdown/KaTeX renderers off popup & sidepanel initial load critical paths. */
export function LazyInkadeRichText(props: InkadeRichTextProps): React.ReactElement {
  return (
    <Suspense
      fallback={
        <pre
          className={cn(
            "m-0 whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-foreground",
            props.className,
          )}
        >
          {props.markdown}
        </pre>
      }
    >
      <AsyncInkadeRichText {...props} />
    </Suspense>
  );
}
