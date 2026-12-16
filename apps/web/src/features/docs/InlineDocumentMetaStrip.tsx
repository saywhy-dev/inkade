import {
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  type DocumentRecord,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceIcon,
  cn,
} from "@inkade/ui";
import { PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { DocumentHeroAttachmentsPill } from "./DocumentAttachmentsStrip.tsx";
import { DocumentTasksPopover } from "./DocumentTasksPopover.tsx";
import { InlineTagPillEditor } from "./InlineTagPillEditor.tsx";
import { useOverflowFadeX } from "../../lib/use-overflow-fade-x.ts";
import { getMissingRequiredSchemaFields, isSchemaFieldValueMissing } from "./inspector/helpers.ts";

export interface InlineDocumentMetaStripProps {
  readonly doc: DocumentRecord;
  readonly activeSpaces: readonly Space[];
  readonly spaceSchemaFields: readonly PropertyFieldDefinition[];
  readonly attachmentsCount?: number | undefined;
  readonly attachmentsOpen?: boolean | undefined;
  readonly onToggleAttachments?: (() => void) | undefined;
  readonly propsComposerOpen?: boolean | undefined;
  readonly onTogglePropsComposer?: (() => void) | undefined;
  readonly isReadOnly: boolean;
  readonly onChangeSpace: (spaceId: SpaceId) => void;
  readonly onUpdateTags: (nextTags: readonly string[]) => void;
  readonly onNavigateTag?: ((tag: string) => void) | undefined;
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
        className="w-auto max-w-[160px] shrink-0 gap-1 border-transparent bg-muted/45 px-2 text-xs font-medium text-foreground/85 shadow-none hover:border-border/60 hover:bg-muted/75"
        data-testid="doc-meta-space-select"
        size="xs"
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

function MetaPropsToggleButton({
  visiblePropsCount,
  missingRequiredCount,
  propsComposerOpen,
  onToggle,
}: {
  readonly visiblePropsCount: number;
  readonly missingRequiredCount: number;
  readonly propsComposerOpen: boolean;
  readonly onToggle: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Button
      className={cn(
        "h-6 shrink-0 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground",
        propsComposerOpen && "bg-accent text-accent-foreground",
      )}
      data-testid="doc-meta-props-toggle"
      onClick={onToggle}
      size="xs"
      type="button"
      variant="ghost"
    >
      <PlusIcon className="size-3" />
      <span>
        {visiblePropsCount > 0
          ? t("document.metaSchemaBadgeCount", { count: visiblePropsCount })
          : t("document.metaSchemaToggle")}
      </span>
      {missingRequiredCount > 0 ? (
        <Badge size="sm" variant="warning">
          {missingRequiredCount}
        </Badge>
      ) : null}
    </Button>
  );
}

/**
 * Quiet V9 inline metadata bar rendered cleanly under the document hero title
 * (<= 36px high at rest). Hosts Space selector, colorized `TagPill` + Combo Picker,
 * linked-tasks progress pill, dynamic attachments pill, and the `+ 属性` composer trigger.
 * In quiet mode the real controls stay mounted in a low-contrast state so they are always
 * directly clickable; hovering only raises their contrast.
 */
export function InlineDocumentMetaStrip({
  doc,
  activeSpaces,
  spaceSchemaFields,
  attachmentsCount = 0,
  attachmentsOpen = false,
  onToggleAttachments,
  propsComposerOpen = false,
  onTogglePropsComposer,
  isReadOnly,
  onChangeSpace,
  onUpdateTags,
  onNavigateTag,
}: InlineDocumentMetaStripProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [tasksPresentDocId, setTasksPresentDocId] = useState<string | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  useOverflowFadeX(stripRef);
  const hasLinkedTasks = tasksPresentDocId === doc.id;

  const handleTasksPresenceChange = useCallback(
    (hasTasks: boolean) => {
      setTasksPresentDocId((prev) => {
        const next = hasTasks ? doc.id : null;
        return prev === next ? prev : next;
      });
    },
    [doc.id],
  );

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
  const isQuiet =
    doc.tags.length === 0 &&
    !hasAnyPropValue &&
    missingRequiredCount === 0 &&
    attachmentsCount === 0 &&
    !hasLinkedTasks;

  if (isReadOnly && doc.tags.length === 0 && attachmentsCount === 0) {
    return (
      <DocumentTasksPopover
        doc={doc}
        isReadOnly={isReadOnly}
        onTasksPresenceChange={handleTasksPresenceChange}
      />
    );
  }

  return (
    <div className="w-full min-w-0 max-w-full @container/meta-strip">
      <div
        aria-label={t("document.metaStripLabel")}
        className="inkade-scroll-fade-x flex min-h-7 w-full min-w-0 max-w-full flex-wrap items-center gap-1.5 gap-y-1.5 text-xs text-muted-foreground @[720px]/meta-strip:flex-nowrap @[720px]/meta-strip:overflow-x-auto @[720px]/meta-strip:pe-4 @[720px]/meta-strip:scroll-px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-quiet={isQuiet ? "true" : undefined}
        data-testid="inline-document-meta-strip"
        ref={stripRef}
      >
        <div
          className={cn(
            "flex min-w-0 max-w-full flex-wrap items-center gap-1.5 gap-y-1.5 [&_[data-testid='doc-meta-tags']]:max-w-full [&_[data-testid='doc-meta-tags']]:shrink [&_[data-testid='doc-meta-tags']]:flex-wrap @[720px]/meta-strip:w-max @[720px]/meta-strip:min-w-full @[720px]/meta-strip:max-w-none @[720px]/meta-strip:flex-nowrap @[720px]/meta-strip:[&_[data-testid='doc-meta-tags']]:shrink-0 @[720px]/meta-strip:[&_[data-testid='doc-meta-tags']]:flex-nowrap",
          )}
          data-testid="doc-meta-strip-controls"
        >
          {!isReadOnly && activeSpaces.length > 0 ? (
            <InlineMetaSpaceSelect activeSpaces={activeSpaces} currentSpace={currentSpace} onChangeSpace={onChangeSpace} spaceId={doc.spaceId} />
          ) : null}
          <InlineTagPillEditor
            addButtonTestId="doc-meta-add-tag-btn"
            inputTestId="doc-meta-tag-input"
            isReadOnly={isReadOnly}
            listTestId="doc-meta-tags"
            onNavigateTag={onNavigateTag}
            onUpdateTags={isReadOnly ? undefined : onUpdateTags}
            tags={doc.tags}
            variant="strip"
          />
          <DocumentTasksPopover
            doc={doc}
            isReadOnly={isReadOnly}
            onTasksPresenceChange={handleTasksPresenceChange}
          />
          {onToggleAttachments ? (
            <DocumentHeroAttachmentsPill
              count={attachmentsCount}
              onToggle={onToggleAttachments}
              open={attachmentsOpen}
            />
          ) : null}
          {!isReadOnly && onTogglePropsComposer ? (
            <MetaPropsToggleButton
              missingRequiredCount={missingRequiredCount}
              onToggle={onTogglePropsComposer}
              propsComposerOpen={propsComposerOpen}
              visiblePropsCount={visiblePropsCount}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
