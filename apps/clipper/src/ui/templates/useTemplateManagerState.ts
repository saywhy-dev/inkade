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
import { computeTemplateDiff } from "../../core/templates/diff.ts";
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
import { CLIPPER_TEMPLATE_BEHAVIORS } from "@inkade/core/pure";

export type PendingTemplateAction =
  | { readonly kind: "select"; readonly templateId: string }
  | { readonly kind: "create" }
  | { readonly kind: "blueprint"; readonly blueprint: TemplateStarterBlueprint }
  | { readonly kind: "import"; readonly templates: ClipperTemplate[] }
  | { readonly kind: "reset" };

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
  const [pendingAction, setPendingAction] = useState<PendingTemplateAction | null>(null);
  const setNotice = useCallback((next: ClipperUiStatus | null) => {
    if (!next) return;
    if (next.kind === "error") {
      inkadeNotifier.error(next.text);
    } else {
      inkadeNotifier.success(next.text);
    }
  }, []);
  const [testerOpen, setTesterOpen] = useState(true);
  const [resetPreviewOpen, setResetPreviewOpen] = useState(false);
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
      behavior: CLIPPER_TEMPLATE_BEHAVIORS.byKey.Create,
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
      setPendingAction(null);
      onConsumeInitialTemplateId?.();
    }
  }, [initialTemplateId, onConsumeInitialTemplateId, templates]);

  useEffect(() => {
    if (!selected) return;
    resetForm(templateToFormValues(selected));
    setPendingAction(null);
  }, [selected, resetForm]);

  const persistList = async (next: ClipperTemplate[]) => {
    // Commit storage first so failed writes never leave React state out of sync.
    await saveStoredClipperTemplates(next);
    setTemplates(next);
  };

  const handleSaveSelected = async (): Promise<ClipperTemplate[] | null> => {
    if (!selected) return null;
    try {
      if (!(await form.trigger())) return null;
      const updated = buildDraftTemplateFromValues(selected, getFormValues());
      if (!updated) return null;
      const nextList = templates.map((item) => (item.id === updated.id ? updated : item));
      await persistList(nextList);
      resetForm(templateToFormValues(updated));
      setNotice(statusSuccess(t("clipper.settingsSavedToast")));
      return nextList;
    } catch (err) {
      setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
      return null;
    }
  };

  const createTemplateNow = async (baseList: ClipperTemplate[] = templates) => {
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
      await persistList([...baseList, newTpl]);
      setSelectedId(newTpl.id);
    } catch (err) {
      setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
    }
  };

  const createFromBlueprintNow = async (
    blueprint: TemplateStarterBlueprint,
    baseList: ClipperTemplate[] = templates,
  ) => {
    try {
      const name = t(blueprint.nameKey);
      const description = t(blueprint.descKey);
      const created = instantiateBlueprintTemplate(blueprint, name, description);
      await persistList([...baseList, created]);
      setSelectedId(created.id);
      setNotice(statusSuccess(t("clipper.templateBlueprintCreatedToast", { name })));
    } catch (err) {
      setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
    }
  };

  const handleSelectTemplateTab = (nextId: string) => {
    if (nextId === selected?.id) return;
    if (form.formState.isDirty) {
      setPendingAction({ kind: "select", templateId: nextId });
      return;
    }
    setSelectedId(nextId);
  };

  const handleCreateTemplate = async () => {
    if (form.formState.isDirty) {
      setPendingAction({ kind: "create" });
      return;
    }
    await createTemplateNow();
  };

  const handleCreateFromBlueprint = async (blueprint: TemplateStarterBlueprint) => {
    if (form.formState.isDirty) {
      setPendingAction({ kind: "blueprint", blueprint });
      return;
    }
    await createFromBlueprintNow(blueprint);
  };

  const handleRequestResetBuiltins = () => {
    if (form.formState.isDirty) {
      setPendingAction({ kind: "reset" });
      return;
    }
    setResetPreviewOpen(true);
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
      setResetPreviewOpen(false);
      setNotice(statusSuccess(t("clipper.templateResetSuccess")));
    } catch (err) {
      setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
    }
  };

  const resetDiff = useMemo(
    () => (resetPreviewOpen ? computeTemplateDiff(templates, BUILTIN_CLIPPER_TEMPLATES) : null),
    [resetPreviewOpen, templates],
  );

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
    shouldDeferImport: () => form.formState.isDirty,
    onDeferImport: (validated) => setPendingAction({ kind: "import", templates: validated }),
  });

  const executePendingAction = async (
    action: PendingTemplateAction,
    baseList: ClipperTemplate[] = templates,
  ) => {
    setPendingAction(null);
    if (action.kind === "select") {
      setSelectedId(action.templateId);
      return;
    }
    if (action.kind === "create") {
      await createTemplateNow(baseList);
      return;
    }
    if (action.kind === "blueprint") {
      await createFromBlueprintNow(action.blueprint, baseList);
      return;
    }
    if (action.kind === "import") {
      cloudAndImport.openImportPreview(action.templates);
      return;
    }
    setResetPreviewOpen(true);
  };

  const handleConfirmSaveAndSwitch = () => {
    const action = pendingAction;
    if (!action) return;
    void handleSaveSelected()
      .then(async (savedList) => {
        if (!savedList) return;
        await executePendingAction(action, savedList);
      })
      .catch((err) => {
        setNotice(statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })));
      });
  };

  const handleDiscardAndSwitch = () => {
    const action = pendingAction;
    if (!action) return;
    if (selected) {
      resetForm(templateToFormValues(selected));
    }
    void executePendingAction(action, templates);
  };

  const handleCancelPendingAction = () => {
    setPendingAction(null);
  };

  let pendingSwitchId: string | null = null;
  if (pendingAction) {
    pendingSwitchId =
      pendingAction.kind === "select" ? pendingAction.templateId : pendingAction.kind;
  }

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
    setPendingSwitchId: handleCancelPendingAction,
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
    handleDiscardAndSwitch,
    handleCancelPendingAction,
    handleCreateTemplate,
    handleCreateFromBlueprint,
    handleDeleteSelected,
    resetPreviewOpen,
    setResetPreviewOpen,
    resetDiff,
    handleRequestResetBuiltins,
    handleResetBuiltins,
    ...cloudAndImport,
  };
}
