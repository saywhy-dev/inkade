import type React from "react";

type PixelSvgProps = React.SVGProps<SVGSVGElement>;

function createPixelGlyph(displayName: string, pathD: string): React.ComponentType<PixelSvgProps> {
  function PixelGlyph(props: PixelSvgProps): React.ReactElement {
    return (
      <svg
        fill="currentColor"
        height="24"
        shapeRendering="crispEdges"
        viewBox="0 0 24 24"
        width="24"
        xmlns="http://www.w3.org/2000/svg"
        {...props}
      >
        <path d={pathD} />
      </svg>
    );
  }
  PixelGlyph.displayName = displayName;
  return PixelGlyph;
}

/** Crisp 24x24 pixel-grid editorial glyphs for concepts absent from pixelarticons. */
export const PixelBoldGlyph = createPixelGlyph(
  "PixelBoldGlyph",
  "M6 4h8v2h2v4h-2v2h3v2h1v4h-2v2H6V4zm3 3v4h4V7H9zm0 6v4h5v-4H9z",
);

export const PixelItalicGlyph = createPixelGlyph(
  "PixelItalicGlyph",
  "M10 4h8v2h-3v2h-1v4h-1v4h-1v2h3v2H7v-2h3v-2h1v-4h1V8h1V6h-3V4z",
);

export const PixelUnderlineGlyph = createPixelGlyph(
  "PixelUnderlineGlyph",
  "M6 4h2v9h2v2h4v-2h2V4h2v10h-2v2h-2v1h-4v-1H8v-2H6V4zm-1 15h14v2H5v-2z",
);

export const PixelStrikethroughGlyph = createPixelGlyph(
  "PixelStrikethroughGlyph",
  "M8 4h8v2h2v2h-2V6H8v3h2v2H8V9H6V6h2V4zm-4 7h16v2H4v-2zm10 2h2v2h2v3h-2v2H8v-2H6v-2h2v2h8v-3h-2v-2z",
);

export const PixelPinGlyph = createPixelGlyph(
  "PixelPinGlyph",
  "M13 3h2v2h2v2h2v2h2v2h-2v2h-2v-1h-2l-2 2v3h-2v-2H9v-2H7v2H5v2H3v-2h2v-2h2v-2H5V9h3V7h2l2-2V3zm-2 6H9v2h4v4h2v-2l2-2-4-4-2 2z",
);

export const PixelPinOffGlyph = createPixelGlyph(
  "PixelPinOffGlyph",
  "M3 3h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2H9V9H7V7H5V5H3V3zm10 0h2v2h2v2h2v2h2v2h-2v2h-2v-2h-2V9h-2V7h-2V5h2V3zM5 17h2v-2h2v2H7v2H5v2H3v-2h2v-2z",
);

export const PixelWifiOffGlyph = createPixelGlyph(
  "PixelWifiOffGlyph",
  "M3 3h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2H9V9H7V7H5V5H3V3zm8 3h6v2h2v2h2v2h-2v-2h-2V8h-6V6zM3 10h2v2H3v-2zm2-2h2v2H5V8zm1 6h3v2H6v-2zm9 0h2v2h-2v-2zm-4 4h2v2h-2v-2z",
);

export const PixelCaseSensitiveGlyph = createPixelGlyph(
  "PixelCaseSensitiveGlyph",
  "M5 6h4v2h2v4h1v6h-2v-3H5v3H3v-6h1V8h1V6zm1 4v3h3v-3H6zm10 0h4v2h1v6h-6v-2h-1v-2h1v-2h4v-1h-3v-1zm0 4v2h3v-2h-3z",
);

export const PixelImageOffGlyph = createPixelGlyph(
  "PixelImageOffGlyph",
  "M3 3h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2H9V9H7V7H5V5H3V3zm7 1h10v10h-2V6h-8V4zM4 8h2v10h10v2H4V8zm4 6h2v2H8v-2z",
);

export const PixelListTreeGlyph = createPixelGlyph(
  "PixelListTreeGlyph",
  "M4 5h3v3H4V5zm5 1h11v2H9V6zM5 9h2v9h4v-2H7v-3h4v-2H7V9H5zm8 2h7v2h-7v-2zm0 5h7v2h-7v-2z",
);

export const PixelSigmaGlyph = createPixelGlyph(
  "PixelSigmaGlyph",
  "M5 4h14v4h-2V6H9v2h2v2h2v2h2v2h-2v2h-2v2H9v-2h8v-2h2v4H5v-2h2v-2h2v-2h2v-2H9v-2H7V8H5V4z",
);

export const PixelSlashGlyph = createPixelGlyph(
  "PixelSlashGlyph",
  "M15 4h2v3h-1v3h-1v3h-1v3h-1v3h-1v1h-2v-3h1v-3h1v-3h1V8h1V5h1V4z",
);

export const PixelWebhookGlyph = createPixelGlyph(
  "PixelWebhookGlyph",
  "M10 4h4v4h-4V4zm-6 12h4v4H4v-4zm12 0h4v4h-4v-4zm-6-8h2v3h-1v2H9v2H7v-2h1v-2h1V8h1zm3 0h2v3h1v2h1v2h-2v-2h-1v-2h-1V8zm-5 9h8v2H8v-2z",
);

export const PixelLayersGlyph = createPixelGlyph(
  "PixelLayersGlyph",
  "M10 4h4v1h3v1h2v1h2v2h-2v1h-2v1h-3v1h-4v-1H7v-1H5V9H3V7h2V6h2V5h3V4zm0 2v1H7v1h3v1h4V8h3V7h-3V6h-4zm-7 7h2v1h2v1h3v1h4v-1h3v-1h2v-1h2v2h-2v1h-2v1h-3v1h-4v-1H7v-1H5v-1H3v-2zm0 4h2v1h2v1h3v1h4v-1h3v-1h2v-1h2v2h-2v1h-2v1h-3v1h-4v-1H7v-1H5v-1H3v-2z",
);
