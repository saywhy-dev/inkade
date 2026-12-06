import { withWikilinkNodeView } from "../../core/extensions/wikilink.ts";
import { WikilinkNodeView } from "../node-views/WikilinkNodeView.tsx";

export type { InkadeWikilinkOptions } from "../../core/extensions/wikilink.ts";

/**
 * Binds the article-layer interactive `WikilinkNodeView` onto the shared core wikilink schema
 * without creating an upward dependency from `core/` into `article/`.
 */
export const InkadeWikilinkExtension = withWikilinkNodeView(WikilinkNodeView);
