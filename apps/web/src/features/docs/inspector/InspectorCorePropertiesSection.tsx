import type { DocumentRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  DocumentKindIcon,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { TagIcon } from "@solar-icons/react/linear/tag";
import type React from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DocumentReadingStats } from "../../shell/daily-studio.ts";
import { formatInspectorTimestamp } from "./helpers.ts";

export interface InspectorCoreMetadataSectionProps {
  readonly doc: DocumentRecord;
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  readonly onChangeSpace?: ((spaceId: SpaceId) => void) | undefined;
  readonly onUpdateTags?: ((tags: readonly string[]) => void) | undefined;
}

export function InspectorCoreMetadataSection({
  doc,
  spaces,
  isReadOnly,
  onChangeSpace,
  onUpdateTags,
}: InspectorCoreMetadataSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagCommittedRef = useRef(false);
  const tagComposingRef = useRef(false);

  useLayoutEffect(() => {
    if (!tagInputOpen) return;
    tagCommittedRef.current = false;
    tagInputRef.current?.focus();
  }, [tagInputOpen]);

  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const docSpace = useMemo(
    () => spaces.find((s) => s.id === doc.spaceId) ?? null,
    [doc.spaceId, spaces],
  );
  const kindLabel =
    doc.kind === "outline"
      ? t("common.kindOutline")
      : doc.kind === "clip"
        ? t("common.kindClip")
        : t("common.kindArticle");

  const commitInlineTag = (): void => {
    const clean = tagInput.trim().replace(/^#+/, "");
    if (clean && !doc.tags.includes(clean)) {
      onUpdateTags?.([...doc.tags, clean]);
    }
    setTagInput("");
    setTagInputOpen(false);
  };

  return (
    <>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="w-24 shrink-0 text-muted-foreground">{t("inspector.spaceLabel")}</span>
        {!isReadOnly && onChangeSpace && activeSpaces.length > 0 ? (
          <Select<string>
            onValueChange={(nextSpaceId) => {
              if (nextSpaceId && nextSpaceId !== doc.spaceId) {
                onChangeSpace(nextSpaceId as SpaceId);
              }
            }}
            value={doc.spaceId}
          >
            <SelectTrigger className="h-7 min-w-0 flex-1 text-xs" size="sm">
              <SelectValue>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  {docSpace ? (
                    <SpaceIcon color={docSpace.color} icon={docSpace.icon} size="xs" />
                  ) : null}
                  <span className="truncate">{docSpace?.name ?? doc.spaceId}</span>
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {activeSpaces.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  <span className="inline-flex items-center gap-1.5">
                    <SpaceIcon color={s.color} icon={s.icon} size="xs" />
                    <span>{s.name}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <span className="inline-flex min-w-0 flex-1 items-center justify-end gap-1.5 text-foreground">
            {docSpace ? (
              <SpaceIcon color={docSpace.color} icon={docSpace.icon} size="xs" />
            ) : null}
            <span className="truncate">{docSpace?.name ?? doc.spaceId}</span>
          </span>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="w-24 shrink-0 text-muted-foreground">{t("inspector.kindLabel")}</span>
        <span className="inline-flex min-w-0 flex-1 items-center justify-end gap-1.5 font-medium text-foreground">
          <DocumentKindIcon kind={doc.kind} size="xs" />
          <span>{kindLabel}</span>
        </span>
      </div>

      <div className="flex items-start justify-between gap-2 text-xs">
        <span className="w-24 shrink-0 pt-1 text-muted-foreground">
          {t("inspector.tagsLabel")}
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1">
          {doc.tags.map((tag) => (
            <span
              className="group/tag inline-flex items-center rounded-sm bg-muted/70 pr-0.5"
              key={tag}
            >
              <TagPill className="bg-transparent" size="sm" tag={tag} />
              {!isReadOnly && onUpdateTags && (
                <button
                  aria-label={t("document.removeTagAria", { tag })}
                  className="relative inline-flex size-4 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-65 transition-opacity after:absolute after:-inset-1 after:content-[''] hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
                  onClick={() => onUpdateTags(doc.tags.filter((item) => item !== tag))}
                  type="button"
                >
                  <CloseIcon className="size-2.5" />
                </button>
              )}
            </span>
          ))}

          {!isReadOnly &&
            onUpdateTags &&
            (tagInputOpen ? (
              <Input
                autoFocus
                className="h-6 w-24 text-xs"
                onBlur={() => {
                  if (tagCommittedRef.current || tagComposingRef.current) return;
                  tagCommittedRef.current = true;
                  commitInlineTag();
                }}
                onChange={(e) => setTagInput(e.target.value)}
                onCompositionEnd={() => {
                  tagComposingRef.current = false;
                }}
                onCompositionStart={() => {
                  tagComposingRef.current = true;
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (tagComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
                    return;
                  }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    tagCommittedRef.current = true;
                    commitInlineTag();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    tagCommittedRef.current = true;
                    setTagInput("");
                    setTagInputOpen(false);
                  }
                }}
                placeholder={t("document.addTagPlaceholder")}
                ref={tagInputRef}
                size="xs"
                value={tagInput}
              />
            ) : (
              <Button
                onClick={() => setTagInputOpen(true)}
                size="xs"
                type="button"
                variant="ghost"
              >
                <TagIcon className="size-3" />
                {t("document.addTagBtn")}
              </Button>
            ))}
          {isReadOnly && doc.tags.length === 0 && (
            <span className="text-muted-foreground">{t("common.none")}</span>
          )}
        </div>
      </div>
    </>
  );
}

export interface InspectorDocumentInfoSectionProps {
  readonly doc: DocumentRecord;
  readonly readingStats: DocumentReadingStats;
}

export function InspectorDocumentInfoSection({
  doc,
  readingStats,
}: InspectorDocumentInfoSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <section
      className="flex flex-col gap-1.5 border-t border-border/60 pt-3 text-xs"
      data-inspector-section="info"
    >
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {t("inspector.infoTitle")}
      </p>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">{t("inspector.infoUpdated")}</span>
        <span className="font-mono text-[11px] tabular-nums text-foreground">
          {formatInspectorTimestamp(doc.updatedAt)}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">{t("inspector.infoCreated")}</span>
        <span className="font-mono text-[11px] tabular-nums text-foreground">
          {formatInspectorTimestamp(doc.createdAt)}
        </span>
      </div>
      {doc.kind !== "outline" && (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{t("inspector.infoWords")}</span>
            <span className="font-mono text-[11px] tabular-nums text-foreground">
              {t("document.statusWordCharCount", {
                words: readingStats.wordCount,
                chars: readingStats.charCount,
              })}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{t("inspector.infoReadingTime")}</span>
            <span className="tabular-nums text-foreground">
              {t("reader.readingTime", { minutes: readingStats.minutes })}
            </span>
          </div>
        </>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">{t("inspector.infoVersion")}</span>
        <span className="font-mono text-[11px] tabular-nums text-foreground">
          {t("common.version", { version: doc.version })}
        </span>
      </div>
    </section>
  );
}
