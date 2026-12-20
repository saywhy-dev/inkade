import { zodResolver } from "@hookform/resolvers/zod";
import { renderClipTemplate } from "@inkade/clipper-core/templates";
import { matchTemplateForPage } from "@inkade/clipper-core/templates/matcher";
import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import { parseArticleSnapshotDocument, type ExtractedArticle } from "@inkade/clipper-core/utils";
import { clipperTemplateSchema, type ClipperTemplate } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { inkadeNotifier } from "@inkade/ui/composites";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import {
  loadStoredClipperTemplates,
  saveStoredClipperTemplates,
} from "../../shared/storage/templates.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { statusError, statusSuccess, type ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";
import type { TemplateDryRunPreview } from "./TemplateDryRunTester.tsx";
import {
  instantiateBlueprintTemplate,
  type TemplateStarterBlueprint,
} from "./template-blueprints.ts";
import {
  buildDraftTemplateFromValues,
  buildSampleArticleForUrl,
  createTemplateEditorSchema,
  templateToFormValues,
  type TemplateEditorFormValues,
} from "./template-utils.ts";
import { useTemplateCloudAndImport } from "./useTemplateCloudAndImport.ts";

export interface UseTemplateManagerOptions {
  readonly client: InkadeClient | null;
  readonly initialTemplateId?: string | null | undefined;
  readonly onConsumeInitialTemplateId?: (() => void) | undefined;
}

export function useTemplateManagerState({
  client,
  initialTemplateId,
  onConsumeInitialTemplateId,
}: UseTemplateManagerOptions) {
  const { t } = useInkadeTranslation();
  const [templates, setTemplates] = useState<ClipperTemplate[]>([...BUILTIN_CLIPPER_TEMPLATES]);
  const [selectedId, setSelectedId] = useState<string>(BUILTIN_CLIPPER_TEMPLATES[0]?.id ?? "");
  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);
  const setNotice = useCallback((next: ClipperUiStatus | null) => {
    if (!next) return;
    if (next.kind === "error") {
      inkadeNotifier.error(next.text);
    } else {
      inkadeNotifier.success(next.text);
    }
  }, []);
  const [testerOpen, setTesterOpen] = useState(false);
  const [testUrl, setTestUrl] = useState("https://github.com/saywhy-dev/inkade");
  const [testArticle, setTestArticle] = useState<ExtractedArticle | null>(null);

  const selected = templates.find((tpl) => tpl.id === selectedId) ?? templates[0] ?? null;
  const schema = useMemo(() => createTemplateEditorSchema(t), [t]);

  const form = useForm<TemplateEditorFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      description: "",
      enabled: true,
      priority: 0,
      triggers: [],
      behavior: "create",
      targetSpaceId: "",
      mirrorImages: true,
      saveHtmlSnapshot: true,
      titleTemplate: "{{title}}",
      tagsTemplate: "",
      contentTemplate: "{{content}}",
      propertiesJson: "[]",
      appendToDaily: false,
      dailyLineTemplate: "",
    },
  });
  const { reset: resetForm, getValues: getFormValues } = form;
  const watchedValues = useWatch({ control: form.control });

  useEffect(() => {
    void loadStoredClipperTemplates()
      .then((stored) => {
        if (stored && stored.length > 0) {
          setTemplates(stored);
          setSelectedId((prev) =>
            stored.some((item) => item.id === prev) ? prev : stored[0]!.id,
          );
        }
      })
      .catch((err) => {
        console.warn("[Inkade Clipper] Failed to load stored templates:", err);
        setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
      });
  }, [setNotice, t]);

  useEffect(() => {
    if (!initialTemplateId) return;
    if (templates.some((item) => item.id === initialTemplateId)) {
      setSelectedId(initialTemplateId);
      setPendingSwitchId(null);
      onConsumeInitialTemplateId?.();
    }
  }, [initialTemplateId, onConsumeInitialTemplateId, templates]);

  useEffect(() => {
    if (!selected) return;
    resetForm(templateToFormValues(selected));
    setPendingSwitchId(null);
  }, [selected, resetForm]);

  const persistList = async (next: ClipperTemplate[]) => {
    setTemplates(next);
    await saveStoredClipperTemplates(next);
  };

  const handleSaveSelected = async (): Promise<boolean> => {
    if (!selected) return false;
    try {
      if (!(await form.trigger())) return false;
      const updated = buildDraftTemplateFromValues(selected, getFormValues());
      if (!updated) return false;
      await persistList(templates.map((item) => (item.id === updated.id ? updated : item)));
      resetForm(templateToFormValues(updated));
      setNotice(statusSuccess(t("clipper.settingsSavedToast")));
      return true;
    } catch (err) {
      setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
      return false;
    }
  };

  const handleSelectTemplateTab = (nextId: string) => {
    if (nextId === selected?.id) return;
    if (form.formState.isDirty) {
      setPendingSwitchId(nextId);
      return;
    }
    setSelectedId(nextId);
  };

  const handleConfirmSaveAndSwitch = () => {
    void handleSaveSelected()
      .then((ok) => {
        if (ok && pendingSwitchId) {
          setSelectedId(pendingSwitchId);
          setPendingSwitchId(null);
        }
      })
      .catch((err) => {
        setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
      });
  };

  const handleCreateTemplate = async () => {
    try {
      const newTpl = clipperTemplateSchema.parse({
        id: `tpl_custom_${Date.now().toString(36)}`,
        name: t("clipper.templateNewBtn"),
        description: "",
        enabled: true,
        priority: 10,
        triggers: [],
        behavior: "create",
        titleTemplate: "{{title}}",
        contentTemplate: "{{content}}",
        tagsTemplate: "clip",
        properties: [],
        appendToDaily: false,
        dailyLineTemplate: "- [[{{title}}]] ({{url}})",
      });
      await persistList([...templates, newTpl]);
      setSelectedId(newTpl.id);
    } catch (err) {
      setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
    }
  };

  const handleCreateFromBlueprint = async (blueprint: TemplateStarterBlueprint) => {
    try {
      const name = t(blueprint.nameKey);
      const description = t(blueprint.descKey);
      const created = instantiateBlueprintTemplate(blueprint, name, description);
      await persistList([...templates, created]);
      setSelectedId(created.id);
      setNotice(statusSuccess(t("clipper.templateBlueprintCreatedToast", { name })));
    } catch (err) {
      setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
    }
  };

  const handleDeleteSelected = async () => {
    if (!selected || templates.length <= 1) return;
    try {
      const next = templates.filter((tpl) => tpl.id !== selected.id);
      await persistList(next);
      setSelectedId(next[0]?.id ?? "");
    } catch (err) {
      setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
    }
  };

  const handleResetBuiltins = async () => {
    try {
      const defaults = BUILTIN_CLIPPER_TEMPLATES.map((tpl) => ({ ...tpl }));
      await persistList(defaults);
      setSelectedId(defaults[0]?.id ?? "");
      setNotice(statusSuccess(t("clipper.templateResetSuccess")));
    } catch (err) {
      setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
    }
  };

  const cloudAndImport = useTemplateCloudAndImport({
    client,
    templates,
    persistList,
    setSelectedId,
    setNotice,
    setTestUrl,
    setTestArticle,
    setTesterOpen,
    testUrl,
  });

  const dryRunPreview: TemplateDryRunPreview | null = useMemo(() => {
    if (!testerOpen || !selected) return null;
    try {
      const draftTpl = buildDraftTemplateFromValues(selected, watchedValues);
      if (!draftTpl) return null;
      const article =
        testArticle && testArticle.url === testUrl
          ? testArticle
          : buildSampleArticleForUrl(testUrl.trim() || "https://example.com/article");
      const matched = matchTemplateForPage(
        templates.map((item) => (item.id === draftTpl.id ? draftTpl : item)),
        { url: article.url, schemaTypes: article.meta.schemaTypes },
      );
      return {
        matched,
        plan: renderClipTemplate(draftTpl, {
          article,
          doc: parseArticleSnapshotDocument(article.htmlSnapshot),
        }),
        error: null,
      };
    } catch (err) {
      // intentional-fallback: best-effort operation failed; return structured fallback result
      return {
        matched: null,
        plan: null,
        error: formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t }),
      };
    }
  }, [testerOpen, selected, watchedValues, testArticle, testUrl, templates, t]);

  const sampleValues = useMemo<Readonly<Record<string, string>>>(() => {
    const art = testArticle ?? buildSampleArticleForUrl(testUrl || "https://example.com");
    return {
      title: art.title,
      url: art.url,
      domain: art.meta.domain ?? "",
      site: art.meta.site ?? art.meta.domain ?? "",
      author: art.meta.author ?? "",
      published: art.meta.published ?? "",
      wordCount: String(art.meta.wordCount ?? 0),
      excerpt: art.excerpt,
    };
  }, [testArticle, testUrl]);

  const sampleSchemaTypes = testArticle?.meta.schemaTypes ?? [];

  return {
    form,
    templates,
    selected,
    pendingSwitchId,
    setPendingSwitchId,
    setSelectedId,
    isDirty: form.formState.isDirty,
    testerOpen,
    setTesterOpen,
    testUrl,
    setTestUrl,
    sampleValues,
    sampleSchemaTypes,
    dryRunPreview,
    handleSaveSelected,
    handleSelectTemplateTab,
    handleConfirmSaveAndSwitch,
    handleCreateTemplate,
    handleCreateFromBlueprint,
    handleDeleteSelected,
    handleResetBuiltins,
    ...cloudAndImport,
  };
}
