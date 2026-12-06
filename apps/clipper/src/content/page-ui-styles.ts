import { PAGE_UI_READER_CSS } from "./styles/reader.ts";
import { PAGE_UI_REGION_CSS } from "./styles/region-picker.ts";
import { PAGE_UI_TOKENS_CSS } from "./styles/tokens.ts";
import { PAGE_UI_TOOLBAR_HIGHLIGHTS_CSS } from "./styles/toolbar-highlights.ts";

export const PAGE_UI_SHADOW_CSS = [
  PAGE_UI_TOKENS_CSS,
  PAGE_UI_REGION_CSS,
  PAGE_UI_TOOLBAR_HIGHLIGHTS_CSS,
  PAGE_UI_READER_CSS,
].join("\n");
