import {
  AlignmentType,
  BorderStyle,
  LevelFormat,
  ShadingType,
  type IParagraphStyleOptions,
} from "docx";

/** Nine nesting levels for both list flavours; ordered lists cycle decimal → letters → roman. */
export function buildNumberingLevels(ordered: boolean) {
  const bulletChars = ["•", "◦", "▪"];
  return Array.from({ length: 9 }, (_, level) => {
    const indent = (level + 1) * 360;
    const orderedFmt =
      level % 3 === 1
        ? LevelFormat.LOWER_LETTER
        : level % 3 === 2
          ? LevelFormat.LOWER_ROMAN
          : LevelFormat.DECIMAL;
    return {
      level,
      format: ordered ? orderedFmt : LevelFormat.BULLET,
      text: ordered ? `%${level + 1}.` : (bulletChars[level % bulletChars.length] ?? "•"),
      alignment: AlignmentType.LEFT,
      style: {
        paragraph: {
          indent: { left: indent, hanging: 240 },
        },
      },
    };
  });
}

/** Title/heading/quote/code paragraph styles, plus one `Code (lang)` style per fenced language. */
export function buildDocxParagraphStyles(
  codeLanguages: ReadonlyMap<string, string>,
): IParagraphStyleOptions[] {
  const headingSpec = [
    { id: "Heading1", name: "heading 1", sz: 36, before: 280, after: 120, outlineLvl: 0 },
    { id: "Heading2", name: "heading 2", sz: 30, before: 240, after: 100, outlineLvl: 1 },
    { id: "Heading3", name: "heading 3", sz: 25, before: 200, after: 80, outlineLvl: 2 },
    { id: "Heading4", name: "heading 4", sz: 22, before: 160, after: 60, outlineLvl: 3 },
    { id: "Heading5", name: "heading 5", sz: 21, before: 140, after: 60, outlineLvl: 4 },
    { id: "Heading6", name: "heading 6", sz: 20, before: 120, after: 60, outlineLvl: 5 },
  ] as const;

  const baseStyles: IParagraphStyleOptions[] = [
    {
      id: "Title",
      name: "Title",
      basedOn: "Normal",
      next: "Normal",
      paragraph: { spacing: { before: 80, after: 200 } },
      run: { bold: true, size: 44, color: "111827" },
    },
    ...headingSpec.map((h) => ({
      id: h.id,
      name: h.name,
      basedOn: "Normal",
      next: "Normal",
      paragraph: {
        keepNext: true,
        spacing: { before: h.before, after: h.after },
        outlineLevel: h.outlineLvl,
      },
      run: { bold: true, size: h.sz, color: "111827" },
    })),
    {
      id: "Quote",
      name: "Quote",
      basedOn: "Normal",
      paragraph: {
        border: { left: { style: BorderStyle.SINGLE, size: 18, space: 12, color: "6366F1" } },
        indent: { left: 360 },
        spacing: { before: 100, after: 120 },
      },
      run: { color: "4B5563" },
    },
    {
      id: "Code",
      name: "Code",
      basedOn: "Normal",
      paragraph: {
        border: {
          top: { style: BorderStyle.SINGLE, size: 4, space: 6, color: "E4E4E7" },
          left: { style: BorderStyle.SINGLE, size: 4, space: 8, color: "E4E4E7" },
          bottom: { style: BorderStyle.SINGLE, size: 4, space: 6, color: "E4E4E7" },
          right: { style: BorderStyle.SINGLE, size: 4, space: 8, color: "E4E4E7" },
        },
        shading: { type: ShadingType.CLEAR, color: "auto", fill: "F4F4F5" },
        indent: { left: 140, right: 140 },
        spacing: { before: 120, after: 140, line: 240 },
      },
      run: { font: "Consolas", size: 19, color: "18181B" },
    },
  ];

  for (const [styleId, lang] of codeLanguages.entries()) {
    baseStyles.push({
      id: styleId,
      name: `Code (${lang})`,
      basedOn: "Code",
      next: "Normal",
    });
  }

  return baseStyles;
}
