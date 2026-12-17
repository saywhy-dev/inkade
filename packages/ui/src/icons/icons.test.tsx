import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { INKADE_SKIN_IDS } from "../control-ui/skin-ids.ts";
import { INKADE_SKIN_ICONS, InkadeSkinBoundary, createInkadeSkin } from "../control-ui/skin.tsx";
import {
  CalendarIcon,
  Heading1Icon,
  INKADE_ICON_NAMES,
  INKADE_ICON_PACK_IDS,
  InkadeIcon,
  resolveEffectiveIconPackId,
  SearchIcon,
  SKIN_DEFAULT_ICON_PACKS,
} from "./index.ts";
import { IconPackProvider, loadIconPack } from "./packs.tsx";

describe("Inkade switchable icon pack engine", () => {
  it("loads all 5 icon packs with 100% catalog key symmetry", async () => {
    expect(INKADE_ICON_PACK_IDS).toEqual([
      "solar-linear",
      "solar-duotone",
      "lucide",
      "phosphor",
      "pixel",
    ]);

    for (const packId of INKADE_ICON_PACK_IDS) {
      const pack = await loadIconPack(packId);
      expect(pack.id).toBe(packId);
      expect(Object.keys(pack.icons).sort()).toEqual([...INKADE_ICON_NAMES].sort());
    }
  });

  it("maps every Control UI skin to a curated default icon pack and honors explicit overrides", () => {
    for (const skinId of INKADE_SKIN_IDS) {
      const autoPack = resolveEffectiveIconPackId("auto", skinId);
      expect(INKADE_ICON_PACK_IDS).toContain(autoPack);
      expect(autoPack).toBe(SKIN_DEFAULT_ICON_PACKS[skinId]);
    }
    expect(resolveEffectiveIconPackId("auto", "inkade")).toBe("solar-linear");
    expect(resolveEffectiveIconPackId("auto", "minimal")).toBe("lucide");
    expect(resolveEffectiveIconPackId("auto", "linear")).toBe("lucide");
    expect(resolveEffectiveIconPackId("auto", "modern-apple")).toBe("solar-duotone");
    expect(resolveEffectiveIconPackId("auto", "sketch")).toBe("phosphor");
    expect(resolveEffectiveIconPackId("auto", "windows-98")).toBe("pixel");
    expect(resolveEffectiveIconPackId("pixel", "linear")).toBe("pixel");
    expect(resolveEffectiveIconPackId("lucide", "windows-98")).toBe("lucide");
  });

  it("falls back to solar-linear without a provider and switches semantic + Control UI icons synchronously across all 5 packs", async () => {
    const defaultHtml = renderToStaticMarkup(<SearchIcon className="size-4" />);
    expect(defaultHtml).toContain("inkade-icon--solar-linear");
    expect(defaultHtml).toContain('aria-hidden="true"');

    const SkinSearchIcon = INKADE_SKIN_ICONS.search;
    expect(SkinSearchIcon).toBeDefined();

    for (const packId of INKADE_ICON_PACK_IDS) {
      const pack = await loadIconPack(packId);
      const html = renderToStaticMarkup(
        <IconPackProvider initialPack={pack} packId={packId}>
          <InkadeSkinBoundary skin={createInkadeSkin({ id: "linear" })}>
            <SearchIcon className="size-4" />
            <Heading1Icon className="size-4" />
            <InkadeIcon className="size-4" name="trash" />
            {SkinSearchIcon ? <SkinSearchIcon className="size-4" /> : null}
          </InkadeSkinBoundary>
        </IconPackProvider>,
      );

      expect(html).toContain(`data-icon-pack="${packId}"`);
      const expectedClass = `inkade-icon--${packId}`;
      const matchCount = html.split(expectedClass).length - 1;
      expect(matchCount).toBe(4);
      expect(html).not.toContain("duotone=");
    }
  });

  it("renders crisp pixel geometry and clean duotone emphasis without leaking custom props to SVG DOM", async () => {
    const pixelPack = await loadIconPack("pixel");
    const pixelHtml = renderToStaticMarkup(
      <IconPackProvider initialPack={pixelPack} packId="pixel">
        <SearchIcon className="size-4" duotone size={18} />
        <Heading1Icon className="size-4" />
      </IconPackProvider>,
    );
    expect(pixelHtml).toContain('shape-rendering="crispEdges"');
    expect(pixelHtml).toContain("inkade-icon--pixel");
    expect(pixelHtml).not.toContain("duotone=");

    const solarPack = await loadIconPack("solar-linear");
    const navDuotoneHtml = renderToStaticMarkup(
      <IconPackProvider initialPack={solarPack} packId="solar-linear">
        <CalendarIcon className="size-4" duotone />
      </IconPackProvider>,
    );
    expect(navDuotoneHtml).toContain("inkade-icon--solar-duotone");
    expect(navDuotoneHtml).not.toContain("duotone=");

    const phosphorPack = await loadIconPack("phosphor");
    const phosphorDuotoneHtml = renderToStaticMarkup(
      <IconPackProvider initialPack={phosphorPack} packId="phosphor">
        <CalendarIcon className="size-4" duotone />
      </IconPackProvider>,
    );
    expect(phosphorDuotoneHtml).toContain("inkade-icon--phosphor");
    expect(phosphorDuotoneHtml).toContain('opacity="0.2"');
    expect(phosphorDuotoneHtml).not.toContain("duotone=");

    // Solar default & custom icons without explicit size use 1em attributes and never inject a 24px fallback or inline width/height
    const bareSolarHtml = renderToStaticMarkup(<SearchIcon className="size-3.5" />);
    expect(bareSolarHtml).toContain('width="1em"');
    expect(bareSolarHtml).toContain('height="1em"');
    expect(bareSolarHtml).toContain("size-3.5");
    expect(bareSolarHtml).not.toContain("--solar-size");
    expect(bareSolarHtml).not.toContain("24px");
    expect(bareSolarHtml).not.toMatch(/style="[^"]*(?:width|height)\s*:/);

    const customSlashHtml = renderToStaticMarkup(<InkadeIcon className="size-3.5" name="slash" />);
    expect(customSlashHtml).toContain('width="1em"');
    expect(customSlashHtml).toContain('height="1em"');
    expect(customSlashHtml).not.toContain("--solar-size");
    expect(customSlashHtml).not.toContain("24px");
    expect(customSlashHtml).not.toMatch(/style="[^"]*(?:width|height)\s*:/);

    const inheritedSolarHtml = renderToStaticMarkup(<SearchIcon />);
    expect(inheritedSolarHtml).toContain("font-size:inherit");
    expect(inheritedSolarHtml).not.toContain("24px");

    const explicitFontSizeHtml = renderToStaticMarkup(<SearchIcon style={{ fontSize: "18px" }} />);
    expect(explicitFontSizeHtml).toContain("font-size:18px");
    expect(explicitFontSizeHtml).not.toContain("font-size:inherit");
  });
});
