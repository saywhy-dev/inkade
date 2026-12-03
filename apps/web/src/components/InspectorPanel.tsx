import type { AttachmentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DocumentInspectorPanel } from "@inkade/views";
import type React from "react";
import { useInspector } from "../hooks/use-inspector.tsx";
import { getInkadeClient, getStoredBearerToken } from "../lib/api.ts";
import { showErrorToast } from "../lib/undo.ts";

export interface InspectorPanelProps {
  readonly isDrawer?: boolean | undefined;
}

/**
 * Host right-rail adapter delegating to `@inkade/views`'s unified 3-tab `DocumentInspectorPanel`.
 */
export function InspectorPanel({
  isDrawer = false,
}: InspectorPanelProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { open, setOpen, activeTab, setActiveTab, focusSubTarget, focusSeq, target } =
    useInspector();

  const handleDownloadAttachment = async (
    event: React.MouseEvent<HTMLAnchorElement>,
    att: AttachmentRecord,
  ): Promise<void> => {
    if (!getStoredBearerToken()) {
      return;
    }
    event.preventDefault();
    try {
      const bytes = await getInkadeClient().attachments.download(att.id);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: att.mimeType || "application/octet-stream" });
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = att.filename;
      anchor.click();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      showErrorToast(t("inspector.downloadAttachmentFailed"), err);
    }
  };

  return (
    <DocumentInspectorPanel
      activeTab={activeTab}
      documentId={target.document?.id ?? null}
      fallbackDoc={target.document}
      focusSeq={focusSeq}
      focusSubTarget={focusSubTarget}
      isDrawer={isDrawer}
      onActiveTabChange={setActiveTab}
      onClose={() => setOpen(false)}
      onDownloadAttachment={(event, att) => void handleDownloadAttachment(event, att)}
      open={open}
      selectedNodeId={target.selectedNodeId ?? null}
    />
  );
}
