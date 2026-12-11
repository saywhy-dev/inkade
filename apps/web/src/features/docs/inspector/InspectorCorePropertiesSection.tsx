import type { DocumentRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  DocumentKindIcon,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceIcon,
} from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import type { DocumentReadingStats } from "../../shell/daily-studio.ts";
import { getDocumentKindLabel } from "../../shell/document-kind-ui-registry.ts";
import { InlineTagPillEditor } from "../InlineTagPillEditor.tsx";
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

  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const docSpace = useMemo(
    () => spaces.find((s) => s.id === doc.spaceId) ?? null,
    [doc.spaceId, spaces],
  );
  const kindLabel = getDocumentKindLabel(doc.kind, t);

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
        <InlineTagPillEditor
          emptyFallback={<span className="text-muted-foreground">{t("common.none")}</span>}
          isReadOnly={isReadOnly}
          onUpdateTags={onUpdateTags}
          tags={doc.tags}
          variant="inspector"
        />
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
        <span className="text-muted-foreground">{t("inspector.kindLabel")}</span>
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <DocumentKindIcon kind={doc.kind} size="xs" />
          <span>{getDocumentKindLabel(doc.kind, t)}</span>
        </span>
      </div>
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
