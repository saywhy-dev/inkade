import {
  cloneDefaultPersonalPromptTemplates,
  PERSONAL_PROMPT_TEMPLATE_MAX_COUNT,
  PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH,
  PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH,
  type PersonalPromptBuiltInKey,
  type PersonalPromptTemplate,
} from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  InlineCallout,
  Input,
  SettingsGroup,
  Textarea,
} from "@inkade/ui";
import { PencilIcon, PlusIcon, RotateCwIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useUserPreferences } from "../../features/shell/preferences-store.ts";
import { createRandomId } from "../../lib/random-id.ts";

const BUILT_IN_PROMPT_LABEL_KEYS: Readonly<
  Record<
    PersonalPromptBuiltInKey,
    | "settings.personalPromptBuiltInProofread"
    | "settings.personalPromptBuiltInOutline"
    | "settings.personalPromptBuiltInQuiz"
  >
> = {
  proofread: "settings.personalPromptBuiltInProofread",
  outline: "settings.personalPromptBuiltInOutline",
  quiz: "settings.personalPromptBuiltInQuiz",
};

interface TemplateDraft {
  readonly mode: "create" | "edit";
  readonly id?: string | undefined;
  readonly title: string;
  readonly prompt: string;
}

function createPromptTemplateId(): string {
  return createRandomId("ppt");
}

export function PersonalPromptTemplatesSection(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { preferences, updatePreferences } = useUserPreferences();
  const templates = preferences.personalPrompts.templates;
  const [draft, setDraft] = useState<TemplateDraft | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const atLimit = templates.length >= PERSONAL_PROMPT_TEMPLATE_MAX_COUNT;

  const commitTemplates = (next: PersonalPromptTemplate[], toastKey?: "settings.personalPromptsSavedToast" | "settings.personalPromptsResetToast"): void => {
    updatePreferences({ personalPrompts: { templates: next } });
    if (toastKey) inkadeNotifier.success(t(toastKey));
  };

  const handleSaveDraft = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!draft) return;
    const title = draft.title.trim().slice(0, PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH);
    const prompt = draft.prompt.trim().slice(0, PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH);
    if (!title || !prompt) {
      setValidationError(t("settings.personalPromptsValidationError"));
      return;
    }
    setValidationError(null);

    if (draft.mode === "create") {
      if (atLimit) {
        setValidationError(
          t("settings.personalPromptsLimitReached", { max: PERSONAL_PROMPT_TEMPLATE_MAX_COUNT }),
        );
        return;
      }
      const created: PersonalPromptTemplate = {
        id: createPromptTemplateId(),
        title,
        prompt,
      };
      commitTemplates([...templates, created], "settings.personalPromptsSavedToast");
    } else {
      const updated = templates.map((item) =>
        item.id === draft.id ? { ...item, title, prompt } : item,
      );
      commitTemplates(updated, "settings.personalPromptsSavedToast");
    }
    setDraft(null);
  };

  const handleDelete = (id: string): void => {
    commitTemplates(
      templates.filter((item) => item.id !== id),
      "settings.personalPromptsSavedToast",
    );
    if (draft?.id === id) setDraft(null);
  };

  const handleResetDefaults = (): void => {
    commitTemplates(cloneDefaultPersonalPromptTemplates(), "settings.personalPromptsResetToast");
    setDraft(null);
    setValidationError(null);
  };

  return (
    <SettingsGroup
      action={
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            data-testid="personal-prompts-reset-btn"
            onClick={handleResetDefaults}
            size="xs"
            type="button"
            variant="ghost"
          >
            <RotateCwIcon className="size-3.5" />
            <span>{t("settings.personalPromptsResetBtn")}</span>
          </Button>
          <Button
            data-testid="personal-prompts-add-btn"
            disabled={atLimit}
            onClick={() => {
              setValidationError(null);
              setDraft({ mode: "create", title: "", prompt: "" });
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            <PlusIcon className="size-3.5" />
            <span>{t("settings.personalPromptsAddBtn")}</span>
          </Button>
        </div>
      }
      description={t("settings.personalPromptsDesc", { max: PERSONAL_PROMPT_TEMPLATE_MAX_COUNT })}
      title={t("settings.personalPromptsTitle")}
    >
      <div className="flex flex-col gap-3 p-3.5" data-testid="personal-prompts-section">
        <InlineCallout tone="info">
          <span className="text-xs">{t("settings.personalPromptsIsolationNote")}</span>
        </InlineCallout>

        {atLimit && (
          <p className="text-xs text-muted-foreground">
            {t("settings.personalPromptsLimitReached", { max: PERSONAL_PROMPT_TEMPLATE_MAX_COUNT })}
          </p>
        )}

        {templates.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">
            {t("settings.personalPromptsEmpty")}
          </p>
        ) : (
          <div className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
            {templates.map((tpl) => (
              <div
                className="flex items-start justify-between gap-3 px-3 py-2.5"
                data-testid={`personal-prompt-row-${tpl.id}`}
                key={tpl.id}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {tpl.title}
                    </span>
                    {tpl.builtInKey && (
                      <Badge size="sm" variant="secondary">
                        {t(BUILT_IN_PROMPT_LABEL_KEYS[tpl.builtInKey])}
                      </Badge>
                    )}
                  </div>
                  <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                    {tpl.prompt}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    aria-label={t("settings.personalPromptsEditBtn")}
                    data-testid={`personal-prompt-edit-${tpl.id}`}
                    onClick={() => {
                      setValidationError(null);
                      setDraft({
                        mode: "edit",
                        id: tpl.id,
                        title: tpl.title,
                        prompt: tpl.prompt,
                      });
                    }}
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <PencilIcon className="size-3.5" />
                  </Button>
                  <Button
                    aria-label={t("settings.personalPromptsDeleteBtn")}
                    data-testid={`personal-prompt-delete-${tpl.id}`}
                    onClick={() => handleDelete(tpl.id)}
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <TrashIcon className="size-3.5 text-destructive-text" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {draft && (
          <form
            className="flex flex-col gap-2.5 rounded-md border border-border bg-muted/30 p-3"
            data-testid="personal-prompt-form"
            onSubmit={handleSaveDraft}
          >
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-foreground" htmlFor="personal-prompt-title">
                {t("settings.personalPromptsTitleLabel")}
              </label>
              <Input
                data-testid="personal-prompt-title-input"
                id="personal-prompt-title"
                maxLength={PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                placeholder={t("settings.personalPromptsTitlePlaceholder")}
                size="sm"
                value={draft.title}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-foreground" htmlFor="personal-prompt-body">
                {t("settings.personalPromptsPromptLabel")}
              </label>
              <Textarea
                className="min-h-[72px] text-xs"
                data-testid="personal-prompt-body-input"
                id="personal-prompt-body"
                maxLength={PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH}
                onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
                placeholder={t("settings.personalPromptsPromptPlaceholder")}
                value={draft.prompt}
              />
            </div>
            {validationError && (
              <p className="text-xs text-destructive-text" role="alert">
                {validationError}
              </p>
            )}
            <div className="flex items-center justify-end gap-1.5">
              <Button
                onClick={() => {
                  setDraft(null);
                  setValidationError(null);
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                {t("settings.personalPromptsCancelBtn")}
              </Button>
              <Button data-testid="personal-prompt-save-btn" size="xs" type="submit">
                {t("settings.personalPromptsSaveBtn")}
              </Button>
            </div>
          </form>
        )}
      </div>
    </SettingsGroup>
  );
}
