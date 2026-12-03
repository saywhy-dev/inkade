import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

describe("editor-hygiene", () => {
  it("keeps ImageInsertDialog footer outside DialogPanel inside the form", () => {
    const srcDir = import.meta.dir;
    const imageDialogSource = readFileSync(
      join(srcDir, "article", "menus", "ImageInsertDialog.tsx"),
      "utf8",
    );
    const panelCloseIndex = imageDialogSource.indexOf("</DialogPanel>");
    const footerStartIndex = imageDialogSource.indexOf("<DialogFooter");
    const formCloseIndex = imageDialogSource.lastIndexOf("</form>");
    expect(panelCloseIndex).toBeGreaterThan(-1);
    expect(footerStartIndex).toBeGreaterThan(panelCloseIndex);
    expect(formCloseIndex).toBeGreaterThan(footerStartIndex);
  });

  it("enforces outliner left-gutter handle and unclipped 1px inset highlight stroke", () => {
    const srcDir = import.meta.dir;
    const outlineEditorDir = join(srcDir, "outline", "outline-editor");
    const outlinerSource = [
      readFileSync(join(srcDir, "outline", "ProseMirrorOutlineEditor.tsx"), "utf8"),
      ...readdirSync(outlineEditorDir)
        .filter((f) => /\.(ts|tsx)$/.test(f))
        .map((f) => readFileSync(join(outlineEditorDir, f), "utf8")),
    ].join("\n");

    expect(outlinerSource).toContain("data-outline-handle");
    expect(outlinerSource).toContain('data-inkade-node-menu="true"');
    expect(outlinerSource).not.toContain("inkade-pm-actions");
    expect(outlinerSource).toContain(
      "shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--primary)_48%,transparent)]",
    );
    expect(outlinerSource).not.toContain("ring-2 ring-primary/60");
  });

  it("locks FloatingTriggerMenu anchorRect contract, ReaderHeader shared typography panel, and Control UI diff-model preservation", () => {
    const srcDir = import.meta.dir;
    const triggerMenuSource = readFileSync(
      join(srcDir, "core", "FloatingTriggerMenu.tsx"),
      "utf8",
    );
    const readerHeaderSource = readFileSync(
      join(srcDir, "reader", "article-reader", "ReaderHeader.tsx"),
      "utf8",
    );
    const diffModelSource = readFileSync(
      join(srcDir, "core", "track-changes", "diff-model.ts"),
      "utf8",
    );

    expect(triggerMenuSource).toContain("readonly anchorRect: DOMRect | null;");
    expect(readerHeaderSource).toContain("<TypographySettingsPanel");
    expect(readerHeaderSource).not.toContain("SegmentedControl");
    expect(diffModelSource).toContain("function computeSequenceDiff");
  });
});
