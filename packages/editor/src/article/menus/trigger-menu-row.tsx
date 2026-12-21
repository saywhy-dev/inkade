"use client";

import type { DocumentKind } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, DocumentKindIcon, HostBrandIcon, Spinner } from "@inkade/ui";
import { CalendarIcon, HashtagIcon, PlusIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { getAdeStatusLabel } from "../../core/ade-status.ts";
import type { SlashCommandCategory, TriggerCandidate } from "../types.ts";
import { DOCUMENT_KINDS } from "@inkade/core/pure";

const ITEM_BUTTON_BASE =
  "relative z-10 flex cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors";
const SLASH_ITEM_BUTTON_BASE =
  "relative z-10 flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1 text-left text-xs transition-colors";

function itemStateClass(active: boolean): string {
  return active
    ? "bg-accent text-accent-foreground in-data-[glide-visible=true]:bg-transparent"
    : "hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent";
}

export function TriggerMentionActionRow({
  mentionItem,
  idx,
  active,
  creatingMentionDoc,
  onSelectIndex,
  onHoverIndex,
}: {
  readonly mentionItem: Extract<
    TriggerCandidate,
    { readonly triggerKind: "mention-create-doc" | "mention-bind-ade" }
  >;
  readonly idx: number;
  readonly active: boolean;
  readonly creatingMentionDoc: boolean;
  readonly onSelectIndex: (idx: number) => void;
  readonly onHoverIndex: (idx: number) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isBindAde = mentionItem.triggerKind === "mention-bind-ade";
  const actionLabel = isBindAde
    ? t("editor.mentionBindAde")
    : mentionItem.docKind === DOCUMENT_KINDS.byKey.Article
      ? t("editor.mentionCreateArticle")
      : t("editor.mentionCreateOutline");
  const actionDesc = isBindAde
    ? t("editor.mentionBindAdeDesc")
    : mentionItem.docKind === DOCUMENT_KINDS.byKey.Article
      ? t("editor.mentionCreateArticleDesc", { title: mentionItem.title })
      : t("editor.mentionCreateOutlineDesc", { title: mentionItem.title });

  return (
    <button
      className={cn(
        ITEM_BUTTON_BASE,
        "w-full",
        active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
        creatingMentionDoc && "opacity-60",
      )}
      data-active={active ? "true" : undefined}
      data-highlighted={active ? "" : undefined}
      disabled={creatingMentionDoc}
      onClick={() => onSelectIndex(idx)}
      onMouseEnter={() => onHoverIndex(idx)}
      type="button"
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md border bg-background">
        {creatingMentionDoc && !isBindAde ? (
          <Spinner className="size-3.5 text-primary" size="xs" />
        ) : isBindAde ? (
          <SparklesIcon className="size-3.5 text-primary" />
        ) : (
          <PlusIcon className="size-3.5 text-primary" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          {creatingMentionDoc && !isBindAde ? t("editor.mentionCreating") : actionLabel}
        </p>
        <p className="truncate text-[11px] text-muted-foreground">{actionDesc}</p>
      </div>
    </button>
  );
}

function TriggerSlashCandidateRow({
  item,
  idx,
  listPos,
  prevCategory,
  active,
  categoryLabels,
  onSelectIndex,
  onHoverIndex,
}: {
  readonly item: Extract<TriggerCandidate, { readonly triggerKind: "slash" }>;
  readonly idx: number;
  readonly listPos: number;
  readonly prevCategory: SlashCommandCategory | null;
  readonly active: boolean;
  readonly categoryLabels: Readonly<Record<SlashCommandCategory, string>>;
  readonly onSelectIndex: (idx: number) => void;
  readonly onHoverIndex: (idx: number) => void;
}): React.ReactElement {
  const showCategory = prevCategory !== item.category;
  return (
    <div className="flex flex-col" key={item.id}>
      {showCategory ? (
        <div
          className={cn(
            "px-2 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/75",
            listPos > 0 && "mt-1 border-t border-border/45 pt-1.5",
          )}
        >
          {categoryLabels[item.category]}
        </div>
      ) : null}
      <button
        className={cn(SLASH_ITEM_BUTTON_BASE, itemStateClass(active))}
        data-active={active ? "true" : undefined}
        data-highlighted={active ? "" : undefined}
        onClick={() => onSelectIndex(idx)}
        onMouseEnter={() => onHoverIndex(idx)}
        type="button"
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
          {item.icon}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {item.label}
        </span>
        {item.shortcut ? (
          <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground/55">
            {item.shortcut}
          </span>
        ) : null}
      </button>
    </div>
  );
}

export function TriggerScrollableRow({
  item,
  idx,
  listPos,
  prevCategory,
  active,
  categoryLabels,
  resolveKindLabel,
  onSelectIndex,
  onHoverIndex,
}: {
  readonly item: TriggerCandidate;
  readonly idx: number;
  readonly listPos: number;
  readonly prevCategory: SlashCommandCategory | null;
  readonly active: boolean;
  readonly categoryLabels: Readonly<Record<SlashCommandCategory, string>>;
  readonly resolveKindLabel: (kind: DocumentKind) => string;
  readonly onSelectIndex: (idx: number) => void;
  readonly onHoverIndex: (idx: number) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  switch (item.triggerKind) {
    case "slash":
      return (
        <TriggerSlashCandidateRow
          active={active}
          categoryLabels={categoryLabels}
          idx={idx}
          item={item}
          listPos={listPos}
          onHoverIndex={onHoverIndex}
          onSelectIndex={onSelectIndex}
          prevCategory={prevCategory}
        />
      );

    case "wikilink":
      return (
        <button
          className={cn(ITEM_BUTTON_BASE, "justify-between", itemStateClass(active))}
          data-active={active ? "true" : undefined}
          data-highlighted={active ? "" : undefined}
          key={item.id}
          onClick={() => onSelectIndex(idx)}
          onMouseEnter={() => onHoverIndex(idx)}
          type="button"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <DocumentKindIcon kind={item.kind} size="xs" />
            <span className="truncate">{item.title}</span>
          </span>
          <Badge size="sm" variant="outline">
            {resolveKindLabel(item.kind)}
          </Badge>
        </button>
      );

    case "mention-agent":
      return (
        <button
          className={cn(ITEM_BUTTON_BASE, "justify-between", itemStateClass(active))}
          data-active={active ? "true" : undefined}
          data-highlighted={active ? "" : undefined}
          key={item.id}
          onClick={() => onSelectIndex(idx)}
          onMouseEnter={() => onHoverIndex(idx)}
          type="button"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <HostBrandIcon className="size-3.5 shrink-0" kind={item.adeKind} variant="mono" />
            <span className="truncate font-medium">@{item.label}</span>
          </span>
          <Badge size="sm" variant="outline">
            {getAdeStatusLabel(item.status, t)}
          </Badge>
        </button>
      );

    case "mention-date":
      return (
        <button
          className={cn(ITEM_BUTTON_BASE, "justify-between", itemStateClass(active))}
          data-active={active ? "true" : undefined}
          data-highlighted={active ? "" : undefined}
          key={`mention-date-${item.id}`}
          onClick={() => onSelectIndex(idx)}
          onMouseEnter={() => onHoverIndex(idx)}
          type="button"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <CalendarIcon className="size-3.5 shrink-0 text-primary" />
            <span className="truncate font-medium">{item.label}</span>
          </span>
          <Badge className="shrink-0 font-mono text-[10px]" size="sm" variant="outline">
            {item.isoDate}
          </Badge>
        </button>
      );

    case "mention-doc":
      return (
        <button
          className={cn(ITEM_BUTTON_BASE, "justify-between", itemStateClass(active))}
          data-active={active ? "true" : undefined}
          data-highlighted={active ? "" : undefined}
          key={`mention-doc-${item.id}`}
          onClick={() => onSelectIndex(idx)}
          onMouseEnter={() => onHoverIndex(idx)}
          type="button"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <DocumentKindIcon kind={item.docKind} size="xs" />
            <span className="truncate">{item.title}</span>
          </span>
          <Badge size="sm" variant="outline">
            {resolveKindLabel(item.docKind)}
          </Badge>
        </button>
      );

    case "blockref":
      return (
        <button
          className={cn(ITEM_BUTTON_BASE, itemStateClass(active))}
          data-active={active ? "true" : undefined}
          data-highlighted={active ? "" : undefined}
          key={item.id}
          onClick={() => onSelectIndex(idx)}
          onMouseEnter={() => onHoverIndex(idx)}
          type="button"
        >
          <HashtagIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{item.display}</span>
        </button>
      );

    case "mention-create-doc":
    case "mention-bind-ade":
      return null;
  }
}
