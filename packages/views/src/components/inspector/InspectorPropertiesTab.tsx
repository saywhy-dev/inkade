import { zodResolver } from "@hookform/resolvers/zod";
import {
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  type AttachmentRecord,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type ShareLink,
  type ShareLinkId,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  CopyButton,
  DocumentKindIcon,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Skeleton,
  SpaceIcon,
  TabsPanel,
  TagPill,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import { PaperclipIcon } from "@solar-icons/react/linear/paperclip";
import { ShareIcon } from "@solar-icons/react/linear/share";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import { TagIcon } from "@solar-icons/react/linear/tag";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { DocumentReadingStats } from "../../lib/daily-studio.ts";
import { getPropertyPresets } from "../../lib/typed-properties.ts";
import {
  buildAttachmentDownloadUrl,
  formatAttachmentSize,
  formatInspectorTimestamp,
  type ShareExpiryPreset,
} from "./helpers.ts";
import { SchemaTypedFieldControl } from "./SchemaTypedFieldControl.tsx";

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
  const { t } = useInkadeTranslation();
  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [editingPropKey, setEditingPropKey] = useState<string | null>(null);
  const [editingPropVal, setEditingPropVal] = useState("");
  const [addPropOpen, setAddPropOpen] = useState(false);

  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagCommittedRef = useRef(false);
  const tagComposingRef = useRef(false);

  useLayoutEffect(() => {
    if (!tagInputOpen) return;
    tagCommittedRef.current = false;
    tagInputRef.current?.focus();
  }, [tagInputOpen]);

  const propSchema = useMemo(
    () =>
      z.object({
        key: z.string().trim().min(1, t("validation.required")),
        value: z.string(),
      }),
    [t],
  );
  const addPropForm = useForm<{ key: string; value: string }>({
    resolver: zodResolver(propSchema),
    defaultValues: { key: "", value: "" },
  });

  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const docSpace = useMemo(
    () => spaces.find((s) => s.id === doc.spaceId) ?? null,
    [doc.spaceId, spaces],
  );
  const kindLabel =
    doc.kind === "outline"
      ? t("common.kindOutline")
      : doc.kind === "clip"
        ? t("common.kindClip")
        : t("common.kindArticle");

  const schemaPropKeys = useMemo(() => new Set(schemaFields.map((f) => f.key)), [schemaFields]);
  const customProps = useMemo(
    () =>
      Object.entries(doc.properties ?? {}).filter(
        ([key]) => !INTERNAL_HIDDEN_PROPERTY_KEYS.has(key) && !schemaPropKeys.has(key),
      ),
    [doc.properties, schemaPropKeys],
  );
  const availablePresets = useMemo(
    () =>
      getPropertyPresets(doc.kind).filter(
        (preset) =>
          !(doc.properties && preset.key in doc.properties) && !schemaPropKeys.has(preset.key),
      ),
    [doc.kind, doc.properties, schemaPropKeys],
  );

  const updateSingleProperty = (key: string, nextValue: unknown): void => {
    const next: Record<string, unknown> = { ...(doc.properties ?? {}) };
    if (nextValue === undefined || nextValue === null || nextValue === "") {
      delete next[key];
    } else {
      next[key] = nextValue;
    }
    onUpdateProps(Object.keys(next).length > 0 ? next : null);
  };

  const commitInlineTag = (): void => {
    const clean = tagInput.trim().replace(/^#+/, "");
    if (clean && !doc.tags.includes(clean)) {
      onUpdateTags?.([...doc.tags, clean]);
    }
    setTagInput("");
    setTagInputOpen(false);
  };

  return (
    <TabsPanel className="flex flex-col gap-3.5" value="properties">
      {/* Section 1: Editable Properties (Space, Kind, Tags, Schema, Custom KV) */}
      <section className="flex flex-col gap-2" data-inspector-section="properties">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="w-20 shrink-0 text-muted-foreground">{t("inspector.spaceLabel")}</span>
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
          <span className="w-20 shrink-0 text-muted-foreground">{t("inspector.kindLabel")}</span>
          <span className="inline-flex min-w-0 flex-1 items-center justify-end gap-1.5 font-medium text-foreground">
            <DocumentKindIcon kind={doc.kind} size="xs" />
            <span>{kindLabel}</span>
          </span>
        </div>

        <div className="flex items-start justify-between gap-2 text-xs">
          <span className="w-20 shrink-0 pt-1 text-muted-foreground">
            {t("inspector.tagsLabel")}
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1">
            {doc.tags.map((tag) => (
              <span
                className="group/tag inline-flex items-center rounded-sm bg-muted/70 pr-0.5"
                key={tag}
              >
                <TagPill className="bg-transparent" size="sm" tag={tag} />
                {!isReadOnly && onUpdateTags && (
                  <button
                    aria-label={t("document.removeTagAria", { tag })}
                    className="inline-flex size-3.5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-65 transition-opacity hover:text-foreground hover:opacity-100"
                    onClick={() => onUpdateTags(doc.tags.filter((item) => item !== tag))}
                    type="button"
                  >
                    <CloseIcon className="size-2.5" />
                  </button>
                )}
              </span>
            ))}

            {!isReadOnly &&
              onUpdateTags &&
              (tagInputOpen ? (
                <Input
                  autoFocus
                  className="h-6 w-24 text-xs"
                  onBlur={() => {
                    if (tagCommittedRef.current || tagComposingRef.current) return;
                    tagCommittedRef.current = true;
                    commitInlineTag();
                  }}
                  onChange={(e) => setTagInput(e.target.value)}
                  onCompositionEnd={() => {
                    tagComposingRef.current = false;
                  }}
                  onCompositionStart={() => {
                    tagComposingRef.current = true;
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (tagComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
                      return;
                    }
                    if (e.key === "Enter") {
                      e.preventDefault();
                      tagCommittedRef.current = true;
                      commitInlineTag();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      tagCommittedRef.current = true;
                      setTagInput("");
                      setTagInputOpen(false);
                    }
                  }}
                  placeholder={t("document.addTagPlaceholder")}
                  ref={tagInputRef}
                  size="xs"
                  value={tagInput}
                />
              ) : (
                <Button
                  onClick={() => setTagInputOpen(true)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <TagIcon className="size-3" />
                  {t("document.addTagBtn")}
                </Button>
              ))}
            {isReadOnly && doc.tags.length === 0 && (
              <span className="text-muted-foreground">{t("common.none")}</span>
            )}
          </div>
        </div>

        {schemaFields.length > 0 && (
          <div className="mt-1 flex flex-col gap-1.5 border-t border-border/50 pt-2">
            {schemaFields.map((field) => {
              const currentVal = doc.properties?.[field.key];
              const isMissingRequired =
                field.requiredByAgent &&
                (currentVal === undefined ||
                  currentVal === null ||
                  currentVal === "" ||
                  (Array.isArray(currentVal) && currentVal.length === 0));

              return (
                <div
                  className="flex items-center justify-between gap-2 text-xs"
                  data-testid={`schema-prop-${field.key}`}
                  key={field.key}
                >
                  <div className="flex w-24 shrink-0 flex-col gap-0.5">
                    <span className="truncate text-muted-foreground" title={field.label}>
                      {field.label}
                    </span>
                    {isMissingRequired && (
                      <Badge className="w-fit" size="sm" variant="warning">
                        {t("schema.requiredBadge")}
                      </Badge>
                    )}
                  </div>
                  <div className="flex min-w-0 flex-1 items-center justify-end">
                    <SchemaTypedFieldControl
                      field={field}
                      onChangeValue={(next) => updateSingleProperty(field.key, next)}
                      onOpenDocument={onOpenDocument}
                      readOnly={isReadOnly}
                      value={currentVal}
                      workspaceDocs={workspaceDocs}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {customProps.length > 0 && (
          <div className="mt-1 flex flex-col gap-1 border-t border-border/50 pt-2">
            {customProps.map(([k, v]) => {
              const displayVal = typeof v === "string" ? v : JSON.stringify(v);
              const isEditingThis = editingPropKey === k;
              return (
                <div className="flex items-center justify-between gap-2 text-xs" key={k}>
                  <span className="w-24 shrink-0 truncate font-mono text-muted-foreground" title={k}>
                    {k}
                  </span>
                  <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
                    {!isReadOnly && isEditingThis ? (
                      <input
                        autoFocus
                        className="h-7 min-w-0 flex-1 rounded border border-input bg-background px-1.5 text-right text-xs font-medium text-foreground outline-none"
                        onBlur={() => {
                          const nextVal = editingPropVal.trim();
                          if (nextVal !== displayVal) {
                            onUpdateProps({
                              ...(doc.properties ?? {}),
                              [k]: nextVal,
                            });
                          }
                          setEditingPropKey(null);
                        }}
                        onChange={(e) => setEditingPropVal(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.currentTarget.blur();
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setEditingPropKey(null);
                          }
                        }}
                        placeholder={t("document.propertyValueEmptyPlaceholder")}
                        value={editingPropVal}
                      />
                    ) : (
                      <button
                        className="min-w-0 flex-1 cursor-text truncate rounded px-1 py-0.5 text-right font-medium text-foreground transition-colors hover:bg-accent/60"
                        disabled={isReadOnly}
                        onClick={() => {
                          if (isReadOnly) return;
                          setEditingPropKey(k);
                          setEditingPropVal(displayVal);
                        }}
                        type="button"
                      >
                        {displayVal || (
                          <span className="font-normal text-muted-foreground/60">
                            {t("document.propertyValueEmptyPlaceholder")}
                          </span>
                        )}
                      </button>
                    )}
                    {!isReadOnly && (
                      <button
                        aria-label={t("document.removePropertyAria", { key: k })}
                        className="cursor-pointer text-muted-foreground hover:text-destructive-foreground"
                        onClick={() => {
                          const next = { ...(doc.properties ?? {}) };
                          delete next[k];
                          onUpdateProps(Object.keys(next).length > 0 ? next : null);
                        }}
                        type="button"
                      >
                        <CloseIcon className="size-3" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!isReadOnly && (availablePresets.length > 0 || !addPropOpen) && (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            <Button
              onClick={() => setAddPropOpen((prev) => !prev)}
              size="xs"
              type="button"
              variant="ghost"
            >
              <AddIcon className="size-3" />
              {t("document.addProperty")}
            </Button>
            {availablePresets.map((preset) => (
              <Button
                key={preset.key}
                onClick={() => {
                  const suggested = preset.suggestedValues?.[0] ?? "";
                  onUpdateProps({
                    ...(doc.properties ?? {}),
                    [preset.key]: suggested,
                  });
                  setEditingPropKey(preset.key);
                  setEditingPropVal(suggested);
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                <AddIcon className="size-3" />
                {t(preset.labelKey)}
              </Button>
            ))}
          </div>
        )}

        {!isReadOnly && addPropOpen && (
          <form
            className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-background/60 p-2"
            noValidate
            onSubmit={(e) =>
              void addPropForm.handleSubmit((values) => {
                const k = values.key.trim();
                if (!k) return;
                onUpdateProps({
                  ...(doc.properties ?? {}),
                  [k]: values.value.trim(),
                });
                addPropForm.reset({ key: "", value: "" });
                setAddPropOpen(false);
              })(e)
            }
          >
            <Form {...addPropForm}>
              <div className="flex items-start gap-1.5">
                <FormField
                  control={addPropForm.control}
                  name="key"
                  render={({ field }) => (
                    <FormItem className="w-28 gap-1">
                      <FormControl>
                        <Input
                          {...field}
                          className="h-7 w-full text-xs"
                          placeholder={t("document.propertyKeyPlaceholder")}
                          size="sm"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={addPropForm.control}
                  name="value"
                  render={({ field }) => (
                    <FormItem className="min-w-0 flex-1 gap-1">
                      <FormControl>
                        <Input
                          {...field}
                          className="h-7 w-full text-xs"
                          placeholder={t("document.propertyValuePlaceholder")}
                          size="sm"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className="flex justify-end gap-1">
                <Button
                  onClick={() => setAddPropOpen(false)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t("common.cancel")}
                </Button>
                <Button size="xs" type="submit" variant="secondary">
                  {t("common.add")}
                </Button>
              </div>
            </Form>
          </form>
        )}
      </section>

      {/* Section 2: Compact Info */}
      <section
        className="flex flex-col gap-1.5 border-t border-border/60 pt-3 text-xs"
        data-inspector-section="info"
      >
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("inspector.infoTitle")}
        </p>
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

      {/* Section 3: Compact single-row Share Links & Attachments */}
      <Collapsible onOpenChange={onShareOpenChange} open={shareOpen}>
        <div className="border-t border-border/60 pt-2.5 text-card-foreground">
          <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-2 text-left">
            <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <ShareIcon className="size-3.5 text-muted-foreground" />
              <span>{t("inspector.shareLinksTitle")}</span>
              {activeShareLinks.length > 0 && (
                <Badge size="sm" variant="success">
                  {activeShareLinks.length}
                </Badge>
              )}
            </span>
            <AltArrowDownIcon
              className={`size-3.5 text-muted-foreground transition-transform ${
                shareOpen ? "rotate-180" : ""
              }`}
            />
          </CollapsibleTrigger>

          <CollapsiblePanel>
            <div className="mt-2.5 flex flex-col gap-2">
              {!isReadOnly && (
                <div className="flex items-center gap-1.5">
                  <Select
                    onValueChange={(v) => onShareExpiryChange(v as ShareExpiryPreset)}
                    value={shareExpiry}
                  >
                    <SelectTrigger className="flex-1" size="sm">
                      <SelectValue>
                        {shareExpiry === "24h"
                          ? t("inspector.shareExpiry24h")
                          : shareExpiry === "7d"
                            ? t("inspector.shareExpiry7d")
                            : shareExpiry === "30d"
                              ? t("inspector.shareExpiry30d")
                              : t("inspector.shareExpiryNever")}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="never">{t("inspector.shareExpiryNever")}</SelectItem>
                      <SelectItem value="24h">{t("inspector.shareExpiry24h")}</SelectItem>
                      <SelectItem value="7d">{t("inspector.shareExpiry7d")}</SelectItem>
                      <SelectItem value="30d">{t("inspector.shareExpiry30d")}</SelectItem>
                    </SelectPopup>
                  </Select>
                  <Button
                    loading={creatingShare}
                    onClick={onCreateShare}
                    size="xs"
                    variant="default"
                  >
                    {t("inspector.createShareLink")}
                  </Button>
                </div>
              )}

              {activeShareLinks.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("inspector.noShareLinksDoc")}</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {activeShareLinks.map((link) => {
                    const url = buildShareUrl(link.token);
                    const isExpired = link.expiresAt
                      ? new Date(link.expiresAt).getTime() <= Date.now()
                      : false;
                    return (
                      <div
                        className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-xs"
                        key={link.id}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <Badge size="sm" variant={isExpired ? "secondary" : "success"}>
                            {isExpired
                              ? t("inspector.shareExpiredBadge")
                              : t("inspector.shareActiveBadge")}
                          </Badge>
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {link.expiresAt
                              ? link.expiresAt.slice(0, 10)
                              : t("inspector.shareExpiryNever")}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <CopyButton label={t("inspector.copyShareUrl")} value={url} />
                          <Button
                            aria-label={t("inspector.openSharePage")}
                            render={<a href={url} rel="noreferrer noopener" target="_blank" />}
                            size="icon-xs"
                            variant="ghost"
                          >
                            <SquareTopDownIcon />
                          </Button>
                          {!isReadOnly && (
                            <Button
                              aria-label={t("inspector.revokeShareLink")}
                              onClick={() => onRevokeShare(link.id)}
                              size="icon-xs"
                              variant="ghost"
                            >
                              <TrashBinMinimalisticIcon className="text-muted-foreground hover:text-destructive-foreground" />
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </CollapsiblePanel>
        </div>
      </Collapsible>

      <Collapsible onOpenChange={onAttachmentsOpenChange} open={attachmentsOpen}>
        <div className="border-t border-border/60 pt-2.5 text-card-foreground">
          <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-2 text-left">
            <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <PaperclipIcon className="size-3.5 text-muted-foreground" />
              <span>{t("inspector.attachmentsTitle")}</span>
              {attachments.length > 0 && (
                <Badge size="sm" variant="secondary">
                  {attachments.length}
                </Badge>
              )}
            </span>
            <AltArrowDownIcon
              className={`size-3.5 text-muted-foreground transition-transform ${
                attachmentsOpen ? "rotate-180" : ""
              }`}
            />
          </CollapsibleTrigger>

          <CollapsiblePanel>
            <div className="mt-2.5 flex flex-col gap-1.5">
              {attachmentsPending ? (
                <div aria-busy="true" className="flex flex-col gap-1.5">
                  {[0, 1].map((idx) => (
                    <div
                      className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-2"
                      key={idx}
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <Skeleton className="h-3.5 w-32" />
                        <Skeleton className="h-3 w-20" />
                      </div>
                      <Skeleton className="size-6 shrink-0 rounded-md" />
                    </div>
                  ))}
                </div>
              ) : attachments.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("inspector.noAttachmentsDoc")}</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {attachments.map((att) => (
                    <div
                      className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-xs"
                      key={att.id}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-foreground" title={att.filename}>
                          {att.filename}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                            {formatAttachmentSize(att.byteSize)}
                          </span>
                          <span className="max-w-32 truncate font-mono text-[11px] text-muted-foreground">
                            {att.mimeType}
                          </span>
                        </div>
                      </div>
                      <Button
                        aria-label={t("inspector.downloadAttachment", {
                          filename: att.filename,
                        })}
                        render={
                          <a
                            download={att.filename}
                            href={buildAttachmentDownloadUrl(attachmentBaseUrl, att.id)}
                            onClick={(event) => onDownloadAttachment(event, att)}
                            rel="noreferrer noopener"
                            target="_blank"
                          />
                        }
                        size="icon-xs"
                        title={t("inspector.downloadAttachment", {
                          filename: att.filename,
                        })}
                        variant="ghost"
                      >
                        <DownloadIcon />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </CollapsiblePanel>
        </div>
      </Collapsible>
    </TabsPanel>
  );
}
