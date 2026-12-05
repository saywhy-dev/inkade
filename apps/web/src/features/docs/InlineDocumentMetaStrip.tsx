import {
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  cn,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { TagIcon } from "@solar-icons/react/linear/tag";
import type React from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { InspectorSchemaPropertiesSection } from "./inspector/InspectorSchemaPropertiesSection.tsx";

export interface InlineDocumentMetaStripProps {
  readonly doc: DocumentRecord;
  readonly activeSpaces: readonly Space[];
  readonly spaceSchemaFields: readonly PropertyFieldDefinition[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly isReadOnly: boolean;
  readonly onChangeSpace: (spaceId: SpaceId) => void;
  readonly onUpdateTags: (nextTags: readonly string[]) => void;
  readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

/**
 * Quiet V9 inline metadata bar rendered cleanly under the document hero title.
 * Stays <= 36px at rest and collapses to null in read-only or public surfaces.
 */
export function InlineDocumentMetaStrip({
  doc,
  activeSpaces,
  spaceSchemaFields,
  workspaceDocs,
  isReadOnly,
  onChangeSpace,
  onUpdateTags,
  onUpdateProps,
  onOpenDocument,
}: InlineDocumentMetaStripProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [schemaOpen, setSchemaOpen] = useState(false);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagCommittedRef = useRef(false);
  const tagComposingRef = useRef(false);

  useLayoutEffect(() => {
    if (!tagInputOpen) return;
    tagCommittedRef.current = false;
    tagInputRef.current?.focus();
  }, [tagInputOpen]);

  const currentSpace = useMemo(
    () => activeSpaces.find((s) => s.id === doc.spaceId) ?? null,
    [activeSpaces, doc.spaceId],
  );

  const visiblePropsCount = useMemo(() => {
    const schemaCount = spaceSchemaFields.length;
    const customCount = Object.keys(doc.properties ?? {}).filter(
      (key) => !INTERNAL_HIDDEN_PROPERTY_KEYS.has(key),
    ).length;
    return Math.max(schemaCount, customCount);
  }, [doc.properties, spaceSchemaFields.length]);

  const missingRequiredCount = useMemo(() => {
    let missing = 0;
    for (const field of spaceSchemaFields) {
      if (!field.requiredByAgent) continue;
      const val = doc.properties?.[field.key];
      if (
        val === undefined ||
        val === null ||
        val === "" ||
        (Array.isArray(val) && val.length === 0)
      ) {
        missing += 1;
      }
    }
    return missing;
  }, [doc.properties, spaceSchemaFields]);

  if (isReadOnly) return null;

  const commitTag = (): void => {
    const clean = tagInput.trim().replace(/^#+/, "");
    if (clean && !doc.tags.includes(clean)) {
      onUpdateTags([...doc.tags, clean]);
    }
    setTagInput("");
    setTagInputOpen(false);
  };

  return (
    <Collapsible onOpenChange={setSchemaOpen} open={schemaOpen}>
      <div
        aria-label={t("document.metaStripLabel")}
        className="flex min-h-7 flex-nowrap items-center gap-1.5 overflow-x-auto text-xs text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-testid="inline-document-meta-strip"
      >
        {activeSpaces.length > 0 && (
          <Select<string>
            onValueChange={(nextSpaceId) => {
              if (nextSpaceId && nextSpaceId !== doc.spaceId) {
                onChangeSpace(nextSpaceId as SpaceId);
              }
            }}
            value={doc.spaceId}
          >
            <SelectTrigger
              aria-label={t("document.metaChangeSpaceAria")}
              className="h-6 w-auto max-w-[160px] shrink-0 gap-1 border-transparent bg-muted/45 px-2 text-xs font-medium text-foreground/85 shadow-none hover:border-border/60 hover:bg-muted/75"
              data-testid="doc-meta-space-select"
              size="sm"
            >
              <SelectValue>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  {currentSpace ? (
                    <SpaceIcon color={currentSpace.color} icon={currentSpace.icon} size="xs" />
                  ) : null}
                  <span className="truncate">{currentSpace?.name ?? doc.spaceId}</span>
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {activeSpaces.map((space) => (
                <SelectItem key={space.id} value={space.id}>
                  <span className="inline-flex items-center gap-1.5">
                    <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                    <span>{space.name}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}

        <div className="flex shrink-0 flex-nowrap items-center gap-1" data-testid="doc-meta-tags">
          {doc.tags.map((tag) => (
            <span
              className="inline-flex h-6 items-center gap-0.5 rounded-sm bg-muted/45 pr-1"
              key={tag}
            >
              <TagPill className="h-6 bg-transparent px-1.5 text-[11px] font-medium" tag={tag} />
              <button
                aria-label={t("document.removeTagAria", { tag })}
                className="inline-flex cursor-pointer items-center text-muted-foreground transition-colors hover:text-foreground"
                onClick={() => onUpdateTags(doc.tags.filter((item) => item !== tag))}
                type="button"
              >
                <CloseIcon className="size-2.5" />
              </button>
            </span>
          ))}

          {tagInputOpen ? (
            <Input
              className="h-6 w-28 px-2 text-xs"
              data-testid="doc-meta-tag-input"
              onBlur={() => {
                if (tagCommittedRef.current || tagComposingRef.current) return;
                commitTag();
              }}
              onChange={(e) => setTagInput(e.target.value)}
              onCompositionEnd={() => {
                tagComposingRef.current = false;
              }}
              onCompositionStart={() => {
                tagComposingRef.current = true;
              }}
              onKeyDown={(e) => {
                if (tagComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault();
                  tagCommittedRef.current = true;
                  commitTag();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  tagCommittedRef.current = true;
                  setTagInput("");
                  setTagInputOpen(false);
                }
              }}
              placeholder={t("document.addTagPlaceholder")}
              ref={tagInputRef}
              size="sm"
              value={tagInput}
            />
          ) : (
            <Button
              className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
              data-testid="doc-meta-add-tag-btn"
              onClick={() => setTagInputOpen(true)}
              size="xs"
              type="button"
              variant="ghost"
            >
              <TagIcon className="size-3" />
              <span>{t("document.addTagBtn")}</span>
            </Button>
          )}
        </div>

        {(visiblePropsCount > 0 || missingRequiredCount > 0) && (
          <CollapsibleTrigger
            render={
              <Button
                className={cn(
                  "h-6 shrink-0 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground",
                  schemaOpen && "bg-accent text-foreground",
                )}
                data-testid="doc-meta-props-toggle"
                size="xs"
                type="button"
                variant="ghost"
              />
            }
          >
            <span>
              {visiblePropsCount > 0
                ? t("document.metaSchemaBadgeCount", { count: visiblePropsCount })
                : t("document.metaSchemaToggle")}
            </span>
            {missingRequiredCount > 0 && (
              <Badge size="sm" variant="warning">
                {missingRequiredCount}
              </Badge>
            )}
            <AltArrowDownIcon
              className={cn(
                "size-3 transition-transform duration-[var(--duration-fast)]",
                schemaOpen && "rotate-180",
              )}
            />
          </CollapsibleTrigger>
        )}
      </div>

      <CollapsibleContent>
        <div
          className="mt-2 rounded-lg border border-border/60 bg-muted/20 p-3"
          data-testid="doc-meta-schema-panel"
        >
          <InspectorSchemaPropertiesSection
            doc={doc}
            isReadOnly={isReadOnly}
            onOpenDocument={onOpenDocument}
            onUpdateProps={onUpdateProps}
            schemaFields={spaceSchemaFields}
            workspaceDocs={workspaceDocs}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
