import { CORE_ENTITY_TYPES, isCustomEntityType } from "@inkade/core";
import {
  asDocumentId,
  type AttachmentId,
  type AttachmentRecord,
  type EntityAttachmentRecord,
  formatBytes,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@inkade/ui";
import type React from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { useAppNavigation } from "../../../features/shell/navigation.ts";

export interface AttachmentsTableProps {
  readonly attachments: readonly AttachmentRecord[];
  readonly orphanIdSet: ReadonlySet<AttachmentId>;
  readonly bindingByAttachmentId?: ReadonlyMap<AttachmentId, EntityAttachmentRecord> | undefined;
}

export function AttachmentsTable({
  attachments,
  orphanIdSet,
  bindingByAttachmentId,
}: AttachmentsTableProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("settings.attachmentColFile")}</TableHead>
          <TableHead>{t("settings.attachmentColType")}</TableHead>
          <TableHead>{t("settings.attachmentColSize")}</TableHead>
          <TableHead>{t("settings.attachmentColStatus")}</TableHead>
          <TableHead>{t("settings.attachmentColCreated")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {attachments.map((att) => {
          const binding = bindingByAttachmentId?.get(att.id);
          const isOrphan = orphanIdSet.has(att.id);
          return (
            <TableRow key={att.id}>
              <TableCell className="max-w-52 truncate font-medium">{att.filename}</TableCell>
              <TableCell className="font-mono text-xs text-muted-foreground">
                {att.mimeType}
              </TableCell>
              <TableCell className="font-mono text-xs tabular-nums">
                {formatBytes(att.byteSize)}
              </TableCell>
              <TableCell>
                {isOrphan ? (
                  <Badge size="sm" variant="warning">
                    {t("settings.attachmentOrphanBadge")}
                  </Badge>
                ) : binding?.entityType === CORE_ENTITY_TYPES.byKey.Document ? (
                  <button
                    className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring"
                    data-testid={`attachment-linked-doc-${binding.entityId}`}
                    onClick={() => navigation.openSidePeek(asDocumentId(binding.entityId))}
                    type="button"
                  >
                    <Badge size="sm" variant="secondary">
                      {t("settings.attachmentLinkedBadge")}
                    </Badge>
                  </button>
                ) : (
                  <Badge size="sm" variant="secondary">
                    {binding
                      ? `${t(
                        isCustomEntityType(binding.entityType)
                          ? "common.customEntityLabel"
                          : `entities.${binding.entityType}`,
                      )} · ${t("settings.attachmentLinkedBadge")}`
                      : t("settings.attachmentLinkedBadge")}
                  </Badge>
                )}
              </TableCell>
              <TableCell className="font-mono text-xs text-muted-foreground">
                {formatTimestamp(att.createdAt, { variant: "local-date" })}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
