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
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceIcon,
} from "@inkade/ui";
import { ChevronDownIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { InlineTagPillEditor } from "./InlineTagPillEditor.tsx";
import { getMissingRequiredSchemaFields, isSchemaFieldValueMissing } from "./inspector/helpers.ts";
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

function InlineMetaSpaceSelect({
  spaceId,
  currentSpace,
  activeSpaces,
  onChangeSpace,
}: {
  readonly spaceId: SpaceId;
  readonly currentSpace: Space | null;
  readonly activeSpaces: readonly Space[];
  readonly onChangeSpace: (spaceId: SpaceId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Select<string>
      onValueChange={(nextSpaceId) => {
        if (nextSpaceId && nextSpaceId !== spaceId) onChangeSpace(nextSpaceId as SpaceId);
      }}
      value={spaceId}
    >
      <SelectTrigger
        aria-label={t("document.metaChangeSpaceAria")}
        className="h-6 w-auto max-w-[160px] shrink-0 gap-1 border-transparent bg-muted/45 px-2 text-xs font-medium text-foreground/85 shadow-none hover:border-border/60 hover:bg-muted/75"
        data-testid="doc-meta-space-select"
        size="sm"
      >
        <SelectValue>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {currentSpace ? <SpaceIcon color={currentSpace.color} icon={currentSpace.icon} size="xs" /> : null}
            <span className="truncate">{currentSpace?.name ?? spaceId}</span>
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
  );
}

/**
 * Quiet V9 inline metadata bar rendered cleanly under the document hero title.
 * Empty documents keep the strip as a near-invisible hint (opacity, never `display: none`)
 * that reveals the Space selector, "+ tag" and "+ props" affordances on hover/focus, while
 * populated or incomplete documents show the same borderless chips at full strength.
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
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [revealedDocId, setRevealedDocId] = useState<string | null>(null);
  const quietRevealed = revealedDocId === doc.id;

  const currentSpace = useMemo(() => activeSpaces.find((s) => s.id === doc.spaceId) ?? null, [activeSpaces, doc.spaceId]);
  const visiblePropsCount = useMemo(() => {
    const customCount = Object.keys(doc.properties ?? {}).filter((key) => !INTERNAL_HIDDEN_PROPERTY_KEYS.has(key)).length;
    return Math.max(spaceSchemaFields.length, customCount);
  }, [doc.properties, spaceSchemaFields.length]);
  const hasAnyPropValue = useMemo(() => {
    const customCount = Object.keys(doc.properties ?? {}).filter((key) => !INTERNAL_HIDDEN_PROPERTY_KEYS.has(key)).length;
    const filledSchemaCount = spaceSchemaFields.filter((field) => !isSchemaFieldValueMissing(field, doc.properties)).length;
    return customCount + filledSchemaCount > 0;
  }, [doc.properties, spaceSchemaFields]);
  const missingRequiredCount = useMemo(() => getMissingRequiredSchemaFields(doc, spaceSchemaFields).length, [doc, spaceSchemaFields]);
  const isQuiet = doc.tags.length === 0 && !hasAnyPropValue && missingRequiredCount === 0;

  if (isReadOnly) return null;

  return (
    <Collapsible className="w-full min-w-0 max-w-full" onOpenChange={setSchemaOpen} open={schemaOpen}>
      <div className="w-full min-w-0 max-w-full @container/meta-strip">
        <div
          aria-label={t("document.metaStripLabel")}
          className="group/meta-strip relative flex min-h-7 w-full min-w-0 max-w-full flex-wrap items-center gap-1.5 gap-y-1.5 text-xs text-muted-foreground @[720px]/meta-strip:flex-nowrap @[720px]/meta-strip:overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-quiet={isQuiet ? "true" : undefined}
          data-testid="inline-document-meta-strip"
        >
          {isQuiet ? (
            <button
              aria-expanded={quietRevealed || schemaOpen}
              className={cn(
                "absolute top-0.5 left-0 z-10 inline-flex h-6 max-w-full shrink-0 cursor-pointer items-center gap-1 truncate rounded-[var(--radius-menu-item)] px-2 text-[11px] text-muted-foreground transition-opacity duration-[var(--duration-normal)] hover:bg-accent/60 hover:text-foreground focus-visible:bg-accent/60 focus-visible:text-foreground focus-visible:outline-none group-hover/meta-strip:opacity-0",
                (quietRevealed || schemaOpen) && "pointer-events-none opacity-0",
              )}
              data-testid="doc-meta-quiet-hint"
              onClick={() => setRevealedDocId(doc.id)}
              type="button"
            >
              <PlusIcon className="size-3 shrink-0" />
              <span className="truncate">{t("document.addTagBtn")} / {t("document.metaSchemaToggle")}</span>
            </button>
          ) : null}
          <div
            className={cn(
              "flex min-w-0 max-w-full flex-wrap items-center gap-1.5 gap-y-1.5 [&_[data-testid='doc-meta-tags']]:max-w-full [&_[data-testid='doc-meta-tags']]:shrink [&_[data-testid='doc-meta-tags']]:flex-wrap @[720px]/meta-strip:w-max @[720px]/meta-strip:min-w-full @[720px]/meta-strip:max-w-none @[720px]/meta-strip:flex-nowrap @[720px]/meta-strip:[&_[data-testid='doc-meta-tags']]:shrink-0 @[720px]/meta-strip:[&_[data-testid='doc-meta-tags']]:flex-nowrap",
              isQuiet &&
                "pointer-events-none bg-background opacity-0 transition-opacity duration-[var(--duration-normal)] group-hover/meta-strip:pointer-events-auto group-hover/meta-strip:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100",
              isQuiet && (quietRevealed || schemaOpen) && "pointer-events-auto opacity-100",
            )}
            data-testid="doc-meta-strip-controls"
          >
            {activeSpaces.length > 0 && (
              <InlineMetaSpaceSelect activeSpaces={activeSpaces} currentSpace={currentSpace} onChangeSpace={onChangeSpace} spaceId={doc.spaceId} />
            )}
            <InlineTagPillEditor addButtonTestId="doc-meta-add-tag-btn" inputTestId="doc-meta-tag-input" listTestId="doc-meta-tags" onUpdateTags={onUpdateTags} tags={doc.tags} variant="strip" />
            <CollapsibleTrigger
              render={
                <Button
                  className={cn("h-6 shrink-0 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground", schemaOpen && "bg-accent text-accent-foreground")}
                  data-testid="doc-meta-props-toggle"
                  size="xs"
                  type="button"
                  variant="ghost"
                />
              }
            >
              {visiblePropsCount === 0 && missingRequiredCount === 0 && <PlusIcon className="size-3" />}
              <span>{visiblePropsCount > 0 ? t("document.metaSchemaBadgeCount", { count: visiblePropsCount }) : t("document.metaSchemaToggle")}</span>
              {missingRequiredCount > 0 && <Badge size="sm" variant="warning">{missingRequiredCount}</Badge>}
              <ChevronDownIcon className={cn("size-3 transition-transform duration-[var(--duration-fast)]", schemaOpen && "rotate-180")} />
            </CollapsibleTrigger>
          </div>
        </div>
      </div>
      <CollapsibleContent>
        <div className="mt-2 rounded-lg border border-border/60 bg-muted/20 p-3" data-testid="doc-meta-schema-panel">
          <InspectorSchemaPropertiesSection doc={doc} isReadOnly={isReadOnly} onOpenDocument={onOpenDocument} onUpdateProps={onUpdateProps} schemaFields={spaceSchemaFields} workspaceDocs={workspaceDocs} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
