import type { ExtractedArticle, PageExtractionBundle } from "@inkade/clipper-core/utils";
import { clipperTemplateSchema, type ClipperTemplate } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { saveBlob } from "@inkade/ui/primitives";
import type React from "react";
import { useCallback, useState } from "react";
import {
  previewPullTemplatesFromInkade,
  previewPushTemplatesToInkade,
  pullTemplatesFromInkade,
  pushTemplatesToInkade,
} from "../../core/templates/cloud-sync.ts";
import {
  computeTemplateDiff,
  mergeTemplateLists,
  type TemplateDiffSummary,
} from "../../core/templates/diff.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import {
  isRestrictedTabUrl,
  resolveTargetTab,
  sendMessageEnsuringScript,
} from "../../shared/webext.ts";
import { statusError, statusSuccess, type ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";

export interface PendingCloudSyncPreview {
  readonly action: "push" | "pull";
  readonly diff: TemplateDiffSummary;
  readonly merged?: ClipperTemplate[] | undefined;
}

function downloadJsonBlob(payload: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  saveBlob(blob, filename);
}

export function useTemplateCloudAndImport(options: {
  readonly client: InkadeClient | null;
  readonly templates: ClipperTemplate[];
  readonly persistList: (next: ClipperTemplate[]) => Promise<void>;
  readonly setSelectedId: (id: string) => void;
  readonly setNotice: (notice: ClipperUiStatus | null) => void;
  readonly setTestUrl: (url: string) => void;
  readonly setTestArticle: (article: ExtractedArticle | null) => void;
  readonly setTesterOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly testUrl: string;
  readonly shouldDeferImport?: (() => boolean) | undefined;
  readonly onDeferImport?: ((validated: ClipperTemplate[]) => void) | undefined;
}) {
  const {
    client,
    templates,
    persistList,
    setSelectedId,
    setNotice,
    setTestUrl,
    setTestArticle,
    setTesterOpen,
    testUrl,
    shouldDeferImport,
    onDeferImport,
  } = options;
  const { t } = useInkadeTranslation();
  const [syncing, setSyncing] = useState(false);
  const [pendingImport, setPendingImport] = useState<ClipperTemplate[] | null>(null);
  const [importStrategy, setImportStrategy] = useState<"merge" | "replace">("merge");
  const [pendingCloudSync, setPendingCloudSync] = useState<PendingCloudSyncPreview | null>(null);

  const handleExportJson = () => {
    downloadJsonBlob(templates, "inkade-clipper-templates.json");
  };

  const openImportPreview = (validated: ClipperTemplate[]) => {
    setImportStrategy("merge");
    setPendingImport(validated);
    setNotice(null);
  };

  const handleImportJson = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text()) as unknown;
      if (!Array.isArray(raw)) throw new Error("Invalid template JSON array");
      const validated = raw.map((item) => clipperTemplateSchema.parse(item));
      if (validated.length === 0) return;
      if (shouldDeferImport?.() && onDeferImport) {
        onDeferImport(validated);
        return;
      }
      openImportPreview(validated);
    } catch (err) {
      setNotice(
        statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
      );
    } finally {
      event.target.value = "";
    }
  };

  const pendingImportDiff: TemplateDiffSummary | null = pendingImport
    ? computeTemplateDiff(
        templates,
        importStrategy === "replace"
          ? pendingImport
          : mergeTemplateLists(templates, pendingImport),
      )
    : null;

  const confirmImport = async (strategy: "merge" | "replace" = importStrategy) => {
    if (!pendingImport || pendingImport.length === 0) return;
    try {
      const nextList =
        strategy === "replace"
          ? pendingImport
          : mergeTemplateLists(templates, pendingImport);
      await persistList(nextList);
      setSelectedId(pendingImport[0]?.id ?? nextList[0]?.id ?? "");
      setNotice(statusSuccess(t("clipper.templateImportedToast", { count: pendingImport.length })));
    } catch (err) {
      setNotice(
        statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
      );
    } finally {
      setPendingImport(null);
    }
  };

  const cancelImport = () => {
    setPendingImport(null);
  };

  const runCloudSync = async (action: "push" | "pull") => {
    if (!client) return;
    setSyncing(true);
    setNotice(null);
    try {
      const preview =
        action === "push"
          ? await previewPushTemplatesToInkade(client, templates)
          : await previewPullTemplatesFromInkade(client, templates);
      setPendingCloudSync({
        action,
        diff: preview.diff,
        merged: preview.merged,
      });
    } catch (err) {
      setNotice(
        statusError(
          formatLocalizedClipperError(err, {
            fallback: t("common.unknownError"),
            isWriteOperation: false,
            t,
          }),
        ),
      );
    } finally {
      setSyncing(false);
    }
  };

  const cancelCloudSync = () => {
    if (syncing) return;
    setPendingCloudSync(null);
  };

  const confirmCloudSync = async () => {
    if (!client || !pendingCloudSync) return;
    const { action, merged } = pendingCloudSync;
    setSyncing(true);
    setNotice(null);
    try {
      if (action === "push") {
        const count = await pushTemplatesToInkade(client, templates);
        setNotice(statusSuccess(t("clipper.templateCloudSynced", { count })));
      } else {
        const nextList = merged ?? (await pullTemplatesFromInkade(client, templates));
        await persistList(nextList);
        setSelectedId(nextList[0]?.id ?? "");
        setNotice(statusSuccess(t("clipper.templateCloudSynced", { count: nextList.length })));
      }
      setPendingCloudSync(null);
    } catch (err) {
      setNotice(
        statusError(
          formatLocalizedClipperError(err, {
            fallback: t("common.unknownError"),
            isWriteOperation: action === "push",
            t,
          }),
        ),
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleLoadActiveTabIntoTester = useCallback(async () => {
    try {
      const tab = await resolveTargetTab();
      if (!tab?.id || isRestrictedTabUrl(tab.url)) {
        setNotice(statusError(t("clipper.noActiveTab")));
        return;
      }
      setTestUrl(tab.url ?? testUrl);
      const bundle = await sendMessageEnsuringScript<PageExtractionBundle>(
        tab.id,
        "content-extractor.js",
        { type: CLIPPER_MESSAGES.extractBundle },
      );
      if (bundle) {
        setTestArticle(bundle.article);
        setTesterOpen(true);
      }
    } catch (err) {
      setNotice(
        statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
      );
    }
  }, [setNotice, setTestArticle, setTestUrl, setTesterOpen, t, testUrl]);

  return {
    syncing,
    pendingImport,
    importStrategy,
    setImportStrategy,
    pendingImportDiff,
    pendingCloudSync,
    handleExportJson,
    handleImportJson,
    openImportPreview,
    confirmImport,
    cancelImport,
    runCloudSync,
    confirmCloudSync,
    cancelCloudSync,
    handleLoadActiveTabIntoTester,
  };
}
