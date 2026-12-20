import type { ExtractedArticle, PageExtractionBundle } from "@inkade/clipper-core/utils";
import { clipperTemplateSchema, type ClipperTemplate } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { saveBlob } from "@inkade/ui/primitives";
import type React from "react";
import { useCallback, useState } from "react";
import { pullTemplatesFromInkade, pushTemplatesToInkade } from "../../core/templates/cloud-sync.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import {
  isRestrictedTabUrl,
  resolveTargetTab,
  sendMessageEnsuringScript,
} from "../../shared/webext.ts";
import { statusError, statusSuccess, type ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";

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
  } = options;
  const { t } = useInkadeTranslation();
  const [syncing, setSyncing] = useState(false);
  const [pendingImport, setPendingImport] = useState<ClipperTemplate[] | null>(null);

  const handleExportJson = () => {
    downloadJsonBlob(templates, "inkade-clipper-templates.json");
  };

  const handleImportJson = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text()) as unknown;
      if (!Array.isArray(raw)) throw new Error("Invalid template JSON array");
      const validated = raw.map((item) => clipperTemplateSchema.parse(item));
      if (validated.length === 0) return;
      setPendingImport(validated);
      setNotice(null);
    } catch (err) {
      setNotice(
        statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
      );
    } finally {
      event.target.value = "";
    }
  };

  const confirmImport = async (strategy: "merge" | "replace") => {
    if (!pendingImport || pendingImport.length === 0) return;
    try {
      let nextList: ClipperTemplate[];
      if (strategy === "replace") {
        nextList = pendingImport;
      } else {
        const byId = new Map(templates.map((tpl) => [tpl.id, tpl]));
        for (const incoming of pendingImport) {
          byId.set(incoming.id, incoming);
        }
        nextList = Array.from(byId.values());
      }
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
      if (action === "push") {
        const count = await pushTemplatesToInkade(client, templates);
        setNotice(statusSuccess(t("clipper.templateCloudSynced", { count })));
      } else {
        const merged = await pullTemplatesFromInkade(client, templates);
        await persistList(merged);
        setSelectedId(merged[0]?.id ?? "");
        setNotice(statusSuccess(t("clipper.templateCloudSynced", { count: merged.length })));
      }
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
    handleExportJson,
    handleImportJson,
    confirmImport,
    cancelImport,
    runCloudSync,
    handleLoadActiveTabIntoTester,
  };
}
