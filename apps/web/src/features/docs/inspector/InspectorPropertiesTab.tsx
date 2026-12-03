import type {
  AttachmentRecord,
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  PropertyFieldDefinition,
  ShareLink,
  ShareLinkId,
  Space,
  SpaceId,
} from "@inkade/core";
import { TabsPanel } from "@inkade/ui";
import type React from "react";
import type { DocumentReadingStats } from "../../shell/daily-studio.ts";
import type { ShareExpiryPreset } from "./helpers.ts";
import { InspectorAttachmentsAndShareSection } from "./InspectorAttachmentsAndShareSection.tsx";
import {
  InspectorCoreMetadataSection,
  InspectorDocumentInfoSection,
} from "./InspectorCorePropertiesSection.tsx";
import { InspectorSchemaPropertiesSection } from "./InspectorSchemaPropertiesSection.tsx";

export interface InspectorPropertiesTabProps {
  readonly doc: DocumentRecord;
  readonly spaces: readonly Space[];
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly readingStats: DocumentReadingStats;
  readonly isReadOnly?: boolean | undefined;
  readonly onChangeSpace?: ((spaceId: SpaceId) => void) | undefined;
  readonly onUpdateTags?: ((tags: readonly string[]) => void) | undefined;
  readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly shareOpen: boolean;
  readonly onShareOpenChange: (open: boolean) => void;
  readonly shareExpiry: ShareExpiryPreset;
  readonly onShareExpiryChange: (preset: ShareExpiryPreset) => void;
  readonly creatingShare: boolean;
  readonly onCreateShare: () => void;
  readonly activeShareLinks: readonly ShareLink[];
  readonly onRevokeShare: (shareLinkId: ShareLinkId) => void;
  readonly buildShareUrl: (token: string) => string;
  readonly attachmentsOpen: boolean;
  readonly onAttachmentsOpenChange: (open: boolean) => void;
  readonly attachmentsPending: boolean;
  readonly attachments: readonly AttachmentRecord[];
  readonly attachmentBaseUrl: string;
  readonly onDownloadAttachment: (
    event: React.MouseEvent<HTMLAnchorElement>,
    att: AttachmentRecord,
  ) => void;
}

/** Tab 1 of the Document Inspector: editable Properties/Space/Tags, Info summary, Share Links & Attachments. */
export function InspectorPropertiesTab({
  doc,
  spaces,
  schemaFields,
  workspaceDocs,
  readingStats,
  isReadOnly = false,
  onChangeSpace,
  onUpdateTags,
  onUpdateProps,
  onOpenDocument,
  shareOpen,
  onShareOpenChange,
  shareExpiry,
  onShareExpiryChange,
  creatingShare,
  onCreateShare,
  activeShareLinks,
  onRevokeShare,
  buildShareUrl,
  attachmentsOpen,
  onAttachmentsOpenChange,
  attachmentsPending,
  attachments,
  attachmentBaseUrl,
  onDownloadAttachment,
}: InspectorPropertiesTabProps): React.ReactElement {
  return (
    <TabsPanel className="flex flex-col gap-3.5" value="properties">
      <section className="flex flex-col gap-2" data-inspector-section="properties">
        <InspectorCoreMetadataSection
          doc={doc}
          isReadOnly={isReadOnly}
          onChangeSpace={onChangeSpace}
          onUpdateTags={onUpdateTags}
          spaces={spaces}
        />

        <InspectorSchemaPropertiesSection
          doc={doc}
          isReadOnly={isReadOnly}
          onOpenDocument={onOpenDocument}
          onUpdateProps={onUpdateProps}
          schemaFields={schemaFields}
          workspaceDocs={workspaceDocs}
        />
      </section>

      <InspectorDocumentInfoSection doc={doc} readingStats={readingStats} />

      <InspectorAttachmentsAndShareSection
        activeShareLinks={activeShareLinks}
        attachmentBaseUrl={attachmentBaseUrl}
        attachments={attachments}
        attachmentsOpen={attachmentsOpen}
        attachmentsPending={attachmentsPending}
        buildShareUrl={buildShareUrl}
        creatingShare={creatingShare}
        isReadOnly={isReadOnly}
        onAttachmentsOpenChange={onAttachmentsOpenChange}
        onCreateShare={onCreateShare}
        onDownloadAttachment={onDownloadAttachment}
        onRevokeShare={onRevokeShare}
        onShareExpiryChange={onShareExpiryChange}
        onShareOpenChange={onShareOpenChange}
        shareExpiry={shareExpiry}
        shareOpen={shareOpen}
      />
    </TabsPanel>
  );
}
