"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { AlignHorizontalCenterIcon } from "@solar-icons/react/linear/align-horizontal-center";
import { AlignLeftIcon } from "@solar-icons/react/linear/align-left";
import { AlignRightIcon } from "@solar-icons/react/linear/align-right";
import { MaximizeIcon } from "@solar-icons/react/linear/maximize";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import {
  Button,
  cn,
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EditorPopoverSurface,
  ImageOffIcon,
  Separator,
} from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { useEditorSurface } from "../../core/editor-surface-context.tsx";
import type { ImageAlignPreset, ImageWidthPreset } from "../types.ts";

const WIDTH_CLASS_MAP: Readonly<Record<ImageWidthPreset, string>> = {
  sm: "max-w-[42%]",
  md: "max-w-[66%]",
  lg: "max-w-[85%]",
  full: "w-full max-w-full",
};

const ALIGN_CLASS_MAP: Readonly<Record<ImageAlignPreset, string>> = {
  left: "items-start",
  center: "items-center",
  right: "items-end",
};

const ALIGN_OPTIONS: ReadonlyArray<{
  readonly align: ImageAlignPreset;
  readonly labelKey: "editor.imageAlignLeft" | "editor.imageAlignCenter" | "editor.imageAlignRight";
  readonly icon: React.ComponentType<{ className?: string }>;
}> = [
  { align: "left", labelKey: "editor.imageAlignLeft", icon: AlignLeftIcon },
  { align: "center", labelKey: "editor.imageAlignCenter", icon: AlignHorizontalCenterIcon },
  { align: "right", labelKey: "editor.imageAlignRight", icon: AlignRightIcon },
];

export function ImageNodeView({
  deleteNode,
  node,
  selected,
  updateAttributes,
}: ReactNodeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { readOnly } = useEditorSurface();
  const [zoomOpen, setZoomOpen] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const src = String(node.attrs?.src ?? "");
  const alt = String(node.attrs?.alt ?? "");
  const widthPreset = (node.attrs?.widthPreset as ImageWidthPreset | undefined) ?? "full";
  const align = (node.attrs?.align as ImageAlignPreset | undefined) ?? "center";
  const imgError = failedSrc === src;

  const widthPresets: ReadonlyArray<{ readonly id: ImageWidthPreset; readonly label: string }> = [
    { id: "sm", label: t("editor.imageWidthSm") },
    { id: "md", label: t("editor.imageWidthMd") },
    { id: "lg", label: t("editor.imageWidthLg") },
    { id: "full", label: t("editor.imageWidthFull") },
  ];

  return (
    <>
      <NodeViewWrapper
        className={cn("my-4 flex flex-col gap-1.5", ALIGN_CLASS_MAP[align])}
        contentEditable={false}
        data-type="inkade-image"
      >
        <figure
          className={cn(
            "group/img relative flex flex-col gap-1.5",
            WIDTH_CLASS_MAP[widthPreset],
          )}
        >
          <div
            className={cn(
              "relative overflow-hidden rounded-lg border bg-muted/20 transition-colors",
              selected ? "border-foreground/45" : "border-border",
            )}
            data-slot="editor-image-frame"
          >
            {imgError || !src.trim() ? (
              <div className="flex min-h-32 flex-col items-center justify-center gap-1.5 px-4 py-6 text-center text-xs text-muted-foreground">
                <ImageOffIcon className="size-5 text-muted-foreground/70" />
                <span>{t("editor.imageLoadError")}</span>
                {src && (
                  <span className="max-w-full truncate font-mono text-[11px] opacity-70">
                    {src}
                  </span>
                )}
              </div>
            ) : (
              <img
                alt={alt}
                className="block h-auto max-h-[640px] w-full object-contain"
                draggable={false}
                onError={() => setFailedSrc(src)}
                src={src}
              />
            )}
          </div>

          {/* Floating Hover / Selected Toolbar (bounded to figure width so narrow images never clip off-left) */}
          <EditorPopoverSurface
            className={cn(
              "absolute top-2 right-2 z-10 max-w-full justify-end bg-popover/95 backdrop-blur-sm transition-opacity",
              selected
                ? "opacity-100"
                : "pointer-events-none opacity-0 group-hover/img:pointer-events-auto group-hover/img:opacity-100",
            )}
            data-slot="editor-image-toolbar"
            density="toolbar"
          >
              {!readOnly && (
                <>
                  {widthPresets.map((preset) => (
                    <Button
                      className="px-1.5 text-[11px]"
                      key={preset.id}
                      onClick={() => updateAttributes({ widthPreset: preset.id })}
                      size="xs"
                      type="button"
                      variant={widthPreset === preset.id ? "secondary" : "ghost"}
                    >
                      {preset.label}
                    </Button>
                  ))}

                  <Separator className="mx-0.5 h-3.5" orientation="vertical" />

                  {ALIGN_OPTIONS.map(({ align: optionAlign, labelKey, icon: AlignIcon }) => (
                    <Button
                      aria-label={t(labelKey)}
                      key={optionAlign}
                      onClick={() => updateAttributes({ align: optionAlign })}
                      size="icon-xs"
                      type="button"
                      variant={align === optionAlign ? "secondary" : "ghost"}
                    >
                      <AlignIcon className="size-3.5" />
                    </Button>
                  ))}

                  <Separator className="mx-0.5 h-3.5" orientation="vertical" />
                </>
              )}

              <Button
                aria-label={t("editor.imageZoomAria")}
                onClick={() => setZoomOpen(true)}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <MaximizeIcon className="size-3.5" />
              </Button>

              {!readOnly && (
                <Button
                  aria-label={t("editor.imageDeleteAria")}
                  onClick={() => deleteNode()}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <TrashBinMinimalisticIcon className="size-3.5 text-destructive-text" />
                </Button>
              )}
          </EditorPopoverSurface>

          {(!readOnly || alt.length > 0) && (
            <figcaption className="w-full">
              <input
                className={cn(
                  "w-full bg-transparent text-xs text-muted-foreground outline-none placeholder:text-muted-foreground/50",
                  align === "center" && "text-center",
                  align === "right" && "text-right",
                )}
                onChange={(e) => updateAttributes({ alt: e.target.value })}
                placeholder={t("editor.imageCaptionPlaceholder")}
                readOnly={readOnly}
                value={alt}
              />
            </figcaption>
          )}
        </figure>
      </NodeViewWrapper>

      <Dialog onOpenChange={setZoomOpen} open={zoomOpen}>
        <DialogPopup className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>{alt || t("editor.slashImage")}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex max-h-[75vh] items-center justify-center overflow-auto rounded-lg bg-muted/25 p-4">
              <img
                alt={alt}
                className="max-h-[70vh] max-w-full rounded-md object-contain"
                src={src}
              />
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
