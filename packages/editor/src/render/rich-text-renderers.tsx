"use client";

import {
  isSafeExternalUrl,
  parseInternalDocumentHref,
  safeDecodeUriComponent,
  type DocumentId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Checkbox, cn, TagPill } from "@inkade/ui";
import { DangerCircleIcon } from "@solar-icons/react/linear/danger-circle";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { InfoCircleIcon } from "@solar-icons/react/linear/info-circle";
import { LightbulbIcon } from "@solar-icons/react/linear/lightbulb";
import { ShieldWarningIcon } from "@solar-icons/react/linear/shield-warning";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import React, { createContext, Fragment, useContext } from "react";
import type { Components, ExtraProps } from "react-markdown";
import {
  GFM_CALLOUT_SPEC_MAP,
  type CalloutIconId,
  type GfmCalloutKind,
} from "../markdown/block-specs.ts";

export interface RichTextContextValue {
  readonly compact: boolean;
  readonly hideTags: boolean;
  readonly calloutTitles: Readonly<Record<GfmCalloutKind, string>>;
  readonly callbacksRef: React.RefObject<{
    readonly renderCitation?: ((index: number) => React.ReactNode) | undefined;
    readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
    readonly onOpenDocument?: ((docId: DocumentId, event?: React.MouseEvent) => void) | undefined;
    readonly onOpenAdeThread?: ((bindingId: string, event?: React.MouseEvent) => void) | undefined;
    readonly onOpenLink?: ((url: string, event?: React.MouseEvent) => void) | undefined;
    readonly onClickTag?: ((tag: string) => void) | undefined;
  }>;
}

export const RichTextContext = createContext<RichTextContextValue | null>(null);

const CALLOUT_ICON_COMPONENTS: Readonly<
  Record<CalloutIconId, React.ComponentType<{ className?: string }>>
> = {
  info: InfoCircleIcon,
  lightbulb: LightbulbIcon,
  "danger-circle": DangerCircleIcon,
  "danger-triangle": DangerTriangleIcon,
  "shield-warning": ShieldWarningIcon,
};

function RichBlockquote({
  node: _node,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"blockquote"> & ExtraProps): React.ReactElement {
  const ctx = useContext(RichTextContext);
  const attrs = rest as Record<string, unknown>;
  const rawCallout = attrs["data-callout"];
  const calloutKind =
    typeof rawCallout === "string" && rawCallout in GFM_CALLOUT_SPEC_MAP
      ? (rawCallout as GfmCalloutKind)
      : undefined;
  const customTitle =
    typeof attrs["data-callout-title"] === "string" ? attrs["data-callout-title"] : undefined;

  if (calloutKind && ctx) {
    const spec = GFM_CALLOUT_SPEC_MAP[calloutKind];
    const Icon = CALLOUT_ICON_COMPONENTS[spec.iconId];
    return (
      <div
        className="inkade-callout my-2 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs"
        data-callout={calloutKind}
      >
        <div className={cn("mb-1 flex items-center gap-1.5 font-semibold", spec.titleClass)}>
          <Icon className="size-3.5 shrink-0" />
          <span>{customTitle || ctx.calloutTitles[calloutKind]}</span>
        </div>
        <div className="[&>p:first-child]:mt-0 [&>p:last-child]:mb-0">{children}</div>
      </div>
    );
  }
  return (
    <blockquote
      className="my-2 border-l-2 border-border pl-3 text-muted-foreground italic"
      {...rest}
    >
      {children}
    </blockquote>
  );
}

function RichAnchor({
  node: _node,
  href,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"a"> & ExtraProps): React.ReactElement {
  const ctx = useContext(RichTextContext);

  if (href?.startsWith("ade-thread:")) {
    const [idPart] = href.slice("ade-thread:".length).split("?");
    const bindingId = safeDecodeUriComponent(idPart ?? "");
    return (
      <button
        className="mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded-full border border-primary/25 bg-brand-subtle px-2 py-0.5 text-xs font-medium text-brand-subtle-foreground hover:bg-brand-subtle/80"
        data-ade-binding-id={bindingId}
        onClick={(e) => {
          e.stopPropagation();
          ctx?.callbacksRef.current.onOpenAdeThread?.(bindingId, e);
        }}
        type="button"
      >
        <SparklesIcon className="size-3" />
        <span>{children}</span>
      </button>
    );
  }

  if (href?.startsWith("wikilink:")) {
    const fullTarget = safeDecodeUriComponent(href.slice("wikilink:".length));
    return (
      <button
        className="inline cursor-pointer rounded bg-brand-subtle/70 px-1 py-[1px] font-medium text-brand-subtle-foreground underline decoration-primary/40 underline-offset-2 [box-decoration-break:clone] hover:bg-brand-subtle hover:decoration-primary"
        data-wikilink={fullTarget}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          ctx?.callbacksRef.current.onOpenWikilink?.(fullTarget, e);
        }}
        type="button"
      >
        {children}
      </button>
    );
  }

  const matchedDocId = href ? parseInternalDocumentHref(href) : null;
  const isExternal = Boolean(href && isSafeExternalUrl(href));
  const isInternal = Boolean(href && (href.startsWith("/") || href.startsWith("inkade://")));
  return (
    <a
      className="text-primary underline decoration-primary/45 underline-offset-2 hover:decoration-primary"
      href={href}
      onClick={(e) => {
        if (!href) return;
        const cb = ctx?.callbacksRef.current;
        if (matchedDocId && cb?.onOpenDocument) {
          e.preventDefault();
          e.stopPropagation();
          cb.onOpenDocument(matchedDocId, e);
          return;
        }
        if (isInternal && cb?.onOpenLink) {
          e.preventDefault();
          e.stopPropagation();
          cb.onOpenLink(href, e);
        }
      }}
      rel={isExternal ? "noopener noreferrer" : undefined}
      target={isExternal ? "_blank" : undefined}
      {...rest}
    >
      {children}
    </a>
  );
}

type RichCitationProps = React.ComponentPropsWithoutRef<"span"> &
  ExtraProps & {
    readonly "data-cite-index"?: string | undefined;
  };

function RichCitation({
  node: _node,
  children,
  ...rest
}: RichCitationProps): React.ReactElement {
  const ctx = useContext(RichTextContext);
  const rawIdx = rest["data-cite-index"];
  const index = rawIdx ? Number.parseInt(rawIdx, 10) : 0;
  const rendered =
    index > 0 ? ctx?.callbacksRef.current.renderCitation?.(index) : undefined;
  return rendered ? <Fragment>{rendered}</Fragment> : <Fragment>{children}</Fragment>;
}

function RichTagSpan({
  node: _node,
  children,
  className,
  ...rest
}: React.ComponentPropsWithoutRef<"span"> &
  ExtraProps & { readonly "data-tag"?: string | undefined }): React.ReactElement | null {
  const ctx = useContext(RichTextContext);
  const tag = rest["data-tag"];
  if (tag) {
    if (ctx?.hideTags) return null;
    return (
      <TagPill
        onClick={
          ctx?.callbacksRef.current.onClickTag
            ? () => ctx.callbacksRef.current.onClickTag?.(tag)
            : undefined
        }
        size="sm"
        tag={tag}
      />
    );
  }
  return (
    <span className={className} {...rest}>
      {children}
    </span>
  );
}

function RichTable({
  node: _node,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"table"> & ExtraProps): React.ReactElement {
  return (
    <div className="inkade-table-wrap my-2 overflow-x-auto rounded-md border border-border/70" tabIndex={0}>
      <table className="w-full border-collapse text-left text-xs" {...rest}>
        {children}
      </table>
    </div>
  );
}

function RichPre({
  node: _node,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"pre"> & ExtraProps): React.ReactElement {
  return (
    <pre
      className="my-2 overflow-x-auto rounded-md border border-border/70 bg-muted/60 p-2.5 font-mono text-[11.5px] leading-relaxed text-foreground"
      tabIndex={0}
      {...rest}
    >
      {children}
    </pre>
  );
}

function RichInput({
  node: _node,
  ...props
}: React.ComponentPropsWithoutRef<"input"> & ExtraProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (props.type === "checkbox") {
    const label =
      props["aria-label"] ??
      (props.checked
        ? t("reader.taskCheckboxCheckedAria")
        : t("reader.taskCheckboxUncheckedAria"));
    return (
      <Checkbox
        aria-label={label}
        checked={Boolean(props.checked)}
        className="mr-1.5 inline-flex align-middle"
        disabled
      />
    );
  }
  return null;
}

export type RichTextComponentMap = Components & {
  readonly "inkade-citation"?: React.ComponentType<RichCitationProps>;
};

export const RICH_TEXT_COMPONENTS: RichTextComponentMap = {
  a: RichAnchor,
  blockquote: RichBlockquote,
  input: RichInput,
  pre: RichPre,
  table: RichTable,
  span: RichTagSpan,
  "inkade-citation": RichCitation,
};
