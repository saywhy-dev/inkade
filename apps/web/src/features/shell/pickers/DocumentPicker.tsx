import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DocumentKindIcon, SpaceIcon } from "@inkade/ui";
import { FileTextIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { EntityPickerPopover, type EntityPickerOption } from "../EntityPickerPopover.tsx";
import {
  PICKER_NONE_VALUE,
  PickerSelectTrigger,
  type DomainPickerBaseProps,
} from "./picker-shared.tsx";

export interface DocumentPickerProps extends DomainPickerBaseProps {
  readonly documents: readonly DocumentSummary[];
  readonly spaces?: readonly Space[] | undefined;
  readonly value: DocumentId | null;
  readonly onChange: (value: DocumentId | null) => void;
  readonly includeTrashed?: boolean | undefined;
  readonly excludeDocIds?: readonly DocumentId[] | undefined;
  readonly allowClear?: boolean | undefined;
  readonly clearLabel?: string | undefined;
}

/**
 * Domain Document picker built on `EntityPickerPopover`: renders `DocumentKindIcon` and
 * the document's owning `Space` indicator, filtering out trashed docs by default.
 */
export function DocumentPicker({
  documents,
  spaces = [],
  value,
  onChange,
  includeTrashed = false,
  excludeDocIds,
  allowClear = true,
  clearLabel,
  trigger,
  placeholder,
  ariaLabel,
  testId,
  size = "xs",
  variant = "outline",
  className,
  popupClassName = "w-72",
  disabled = false,
  align = "start",
  side = "bottom",
  searchMode = "auto",
  open,
  onOpenChange,
}: DocumentPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedClearLabel = clearLabel ?? t("common.clear");
  const untitledLabel = t("common.untitled");

  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const excludedSet = useMemo(() => new Set(excludeDocIds ?? []), [excludeDocIds]);

  const filteredDocs = useMemo(
    () =>
      documents.filter(
        (doc) => (includeTrashed || doc.trashedAt === null) && !excludedSet.has(doc.id),
      ),
    [documents, excludedSet, includeTrashed],
  );

  const selectedDoc = useMemo(
    () => (value ? (documents.find((d) => d.id === value) ?? null) : null),
    [documents, value],
  );

  const options = useMemo<readonly EntityPickerOption<string>[]>(() => {
    const items: EntityPickerOption<string>[] = filteredDocs.map((doc) => {
      const space = spaceById.get(doc.spaceId);
      return {
        value: doc.id,
        label: resolveDocumentDisplayTitle(doc, untitledLabel),
        keywords: space?.name,
        icon: <DocumentKindIcon kind={doc.kind} size="xs" />,
        trailing: space ? (
          <span className="inline-flex max-w-24 shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
            <SpaceIcon color={space.color} icon={space.icon} size="xs" />
            <span className="truncate">{space.name}</span>
          </span>
        ) : undefined,
      };
    });
    if (allowClear) {
      items.unshift({
        value: PICKER_NONE_VALUE,
        label: resolvedClearLabel,
        skipValueMatch: true,
      });
    }
    return items;
  }, [allowClear, filteredDocs, resolvedClearLabel, spaceById, untitledLabel]);

  const resolvedTrigger = trigger ?? (
    <PickerSelectTrigger
      ariaLabel={ariaLabel ?? t("tasks.linksAddDocPlaceholder")}
      className={className}
      disabled={disabled}
      isPlaceholder={!selectedDoc}
      label={
        selectedDoc
          ? resolveDocumentDisplayTitle(selectedDoc, untitledLabel)
          : (placeholder ?? t("tasks.linksAddDocPlaceholder"))
      }
      leading={
        selectedDoc ? (
          <DocumentKindIcon kind={selectedDoc.kind} size="xs" />
        ) : (
          <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )
      }
      size={size}
      testId={testId}
      variant={variant}
    />
  );

  return (
    <EntityPickerPopover<string>
      align={align}
      disabled={disabled}
      emptyLabel={t("common.pickerEmpty")}
      onChange={(next) => onChange(next === PICKER_NONE_VALUE ? null : (next as DocumentId))}
      onOpenChange={onOpenChange}
      open={open}
      options={options}
      popupClassName={popupClassName}
      searchableCount={filteredDocs.length}
      searchMode={searchMode}
      searchPlaceholder={t("common.pickerSearchPlaceholder")}
      side={side}
      testId={testId ? `${testId}-popover` : undefined}
      trigger={resolvedTrigger}
      value={allowClear ? (value ?? PICKER_NONE_VALUE) : value}
    />
  );
}
