import {
  DOCUMENT_HANDOFF_ACTIONS,
  DOCUMENT_KINDS,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type HandoffDocumentInput,
  type ProjectId,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeDocuments, useInkadeProjects } from "@inkade/client-runtime";
import {
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import {
  DocumentTextIcon,
  FolderKanbanIcon,
  ListTreeIcon,
  TransferHorizontalIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";

const HANDOFF_NO_PROJECT_VALUE = "no_project";

interface InboxHandoffMenuProps {
  readonly doc: DocumentSummary;
  readonly spaces: readonly Space[];
  readonly targetSpaces: readonly Space[];
  readonly allDocs: readonly DocumentSummary[];
  readonly pending: boolean;
  readonly onHandoff: (doc: DocumentSummary, input: HandoffDocumentInput) => void;
}

function resolveDefaultTargetSpaceId(
  targetSpaces: readonly Space[],
  spaces: readonly Space[],
  fallbackSpaceId: SpaceId,
): SpaceId {
  return (
    targetSpaces.find((s) => s.archivedAt === null)?.id ??
    spaces.find((s) => s.archivedAt === null)?.id ??
    fallbackSpaceId
  );
}

/**
 * Compact one-click handoff popover for captured Inbox items: files into a target Space/Project,
 * expands into an Article while preserving provenance, or appends a node to an active Outline.
 */
export function InboxHandoffMenu({
  doc,
  spaces,
  targetSpaces,
  allDocs,
  pending,
  onHandoff,
}: InboxHandoffMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);

  const projectsQuery = useInkadeProjects({ includeArchived: false }, { enabled: open });
  const outlinesQuery = useInkadeDocuments({ kind: DOCUMENT_KINDS.byKey.Outline, limit: 100 }, { enabled: open });

  const activeSpaces = useMemo(
    () => (targetSpaces.length > 0 ? targetSpaces : spaces).filter((s) => s.archivedAt === null),
    [spaces, targetSpaces],
  );
  const activeProjects = useMemo(
    () => (projectsQuery.data ?? []).filter((p) => p.archivedAt === null),
    [projectsQuery.data],
  );
  const activeOutlines = useMemo(() => {
    const deduped = new Map<DocumentId, DocumentSummary>();
    for (const candidate of [...(outlinesQuery.data ?? []), ...allDocs]) {
      if (
        candidate.kind === DOCUMENT_KINDS.byKey.Outline &&
        candidate.id !== doc.id &&
        candidate.trashedAt === null &&
        !deduped.has(candidate.id)
      ) {
        deduped.set(candidate.id, candidate);
      }
    }
    return [...deduped.values()];
  }, [allDocs, doc.id, outlinesQuery.data]);

  const [chosenSpaceId, setChosenSpaceId] = useState<SpaceId | null>(null);
  const [chosenProjectId, setChosenProjectId] = useState<ProjectId | null>(null);
  const [chosenOutlineId, setChosenOutlineId] = useState<DocumentId | null>(null);

  const effectiveSpaceId =
    chosenSpaceId && activeSpaces.some((s) => s.id === chosenSpaceId)
      ? chosenSpaceId
      : resolveDefaultTargetSpaceId(activeSpaces, spaces, doc.spaceId);
  const effectiveProject =
    chosenProjectId ? (activeProjects.find((p) => p.id === chosenProjectId) ?? null) : null;
  const effectiveOutline =
    chosenOutlineId
      ? (activeOutlines.find((o) => o.id === chosenOutlineId) ?? null)
      : (activeOutlines[0] ?? null);

  const selectedSpaceLabel =
    activeSpaces.find((s) => s.id === effectiveSpaceId)?.name ?? effectiveSpaceId;
  const selectedProjectLabel = effectiveProject
    ? `${effectiveProject.keyPrefix} · ${effectiveProject.name}`
    : t("inbox.handoffNoProjectOption");
  const selectedOutlineLabel = effectiveOutline
    ? resolveDocumentDisplayTitle(effectiveOutline, t("common.untitled"))
    : t("inbox.handoffSelectOutlinePlaceholder");

  const handleProjectChange = (rawVal: string | null) => {
    if (!rawVal || rawVal === HANDOFF_NO_PROJECT_VALUE) {
      setChosenProjectId(null);
      return;
    }
    const project = activeProjects.find((p) => p.id === rawVal);
    if (!project) return;
    setChosenProjectId(project.id);
    if (activeSpaces.some((s) => s.id === project.spaceId)) {
      setChosenSpaceId(project.spaceId);
    }
  };

  const runAction = (input: HandoffDocumentInput) => {
    setOpen(false);
    onHandoff(doc, {
      ...input,
      expectedVersion: doc.version,
    });
  };

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("inbox.handoffMenuAria")}
            data-testid="inbox-handoff-trigger"
            loading={pending}
            size="xs"
            title={t("inbox.handoffMenuAria")}
            variant="ghost"
          />
        }
      >
        <TransferHorizontalIcon />
        <span className="hidden 2xl:inline">{t("inbox.handoffAction")}</span>
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        className="w-80 space-y-3 p-3"
        data-testid="inbox-handoff-popover"
        density="flush"
      >
        <div className="space-y-2">
          <p className="text-[11px] font-medium text-muted-foreground">
            {t("inbox.handoffMoveSection")}
          </p>
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0 text-xs text-muted-foreground">
              {t("inbox.handoffTargetSpaceLabel")}
            </span>
            <Select<string>
              onValueChange={(next) => {
                const match = activeSpaces.find((s) => s.id === next);
                if (match) setChosenSpaceId(match.id);
              }}
              value={effectiveSpaceId}
            >
              <SelectTrigger
                aria-label={t("inbox.handoffTargetSpaceLabel")}
                className="w-48 text-xs"
                data-testid="inbox-handoff-space-select"
                size="sm"
              >
                <SelectValue>{selectedSpaceLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {activeSpaces.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0 text-xs text-muted-foreground">
              {t("inbox.handoffTargetProjectLabel")}
            </span>
            <Select<string>
              onValueChange={handleProjectChange}
              value={effectiveProject?.id ?? HANDOFF_NO_PROJECT_VALUE}
            >
              <SelectTrigger
                aria-label={t("inbox.handoffTargetProjectLabel")}
                className="w-48 text-xs"
                data-testid="inbox-handoff-project-select"
                size="sm"
              >
                <SelectValue>{selectedProjectLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={HANDOFF_NO_PROJECT_VALUE}>
                  {t("inbox.handoffNoProjectOption")}
                </SelectItem>
                {activeProjects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.keyPrefix} · {project.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div className="flex items-center gap-1.5 pt-0.5">
            <Button
              className="flex-1 justify-center"
              data-testid="inbox-handoff-move-btn"
              disabled={pending}
              onClick={() =>
                runAction({
                  action: DOCUMENT_HANDOFF_ACTIONS.byKey.MoveToTarget,
                  targetSpaceId: effectiveSpaceId,
                  ...(effectiveProject ? { targetProjectId: effectiveProject.id } : {}),
                })
              }
              size="xs"
              variant="secondary"
            >
              <FolderKanbanIcon className="size-3.5" />
              <span>{t("inbox.handoffMoveConfirm")}</span>
            </Button>
            <Button
              className="flex-1 justify-center"
              data-testid="inbox-handoff-convert-btn"
              disabled={pending}
              onClick={() =>
                runAction({
                  action: DOCUMENT_HANDOFF_ACTIONS.byKey.ConvertToArticle,
                  targetSpaceId: effectiveSpaceId,
                  ...(effectiveProject ? { targetProjectId: effectiveProject.id } : {}),
                })
              }
              size="xs"
              variant="outline"
            >
              <DocumentTextIcon className="size-3.5" />
              <span>{t("inbox.handoffConvertToArticle")}</span>
            </Button>
          </div>
        </div>

        <div className="space-y-2 border-t border-border/60 pt-2.5">
          <p className="text-[11px] font-medium text-muted-foreground">
            {t("inbox.handoffConvertSection")}
          </p>
          {activeOutlines.length === 0 ? (
            <p className="text-[11px] text-muted-foreground" data-testid="inbox-handoff-no-outlines">
              {t("inbox.handoffNoOutlines")}
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <Select<string>
                onValueChange={(next) => {
                  const match = activeOutlines.find((o) => o.id === next);
                  if (match) setChosenOutlineId(match.id);
                }}
                value={effectiveOutline?.id ?? ""}
              >
                <SelectTrigger
                  aria-label={t("inbox.handoffSelectOutlinePlaceholder")}
                  className="w-full text-xs"
                  data-testid="inbox-handoff-outline-select"
                  size="sm"
                >
                  <SelectValue>{selectedOutlineLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {activeOutlines.map((outline) => (
                    <SelectItem key={outline.id} value={outline.id}>
                      {resolveDocumentDisplayTitle(outline, t("common.untitled"))}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Button
                className="w-full justify-center"
                data-testid="inbox-handoff-outline-btn"
                disabled={pending || !effectiveOutline}
                onClick={() => {
                  if (!effectiveOutline) return;
                  runAction({
                    action: DOCUMENT_HANDOFF_ACTIONS.byKey.AppendToOutline,
                    targetOutlineDocumentId: effectiveOutline.id,
                    ...(effectiveProject ? { targetProjectId: effectiveProject.id } : {}),
                  });
                }}
                size="xs"
                variant="outline"
              >
                <ListTreeIcon className="size-3.5" />
                <span>{t("inbox.handoffAppendOutline")}</span>
              </Button>
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
