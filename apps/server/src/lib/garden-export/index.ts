import { strToU8, zipSync, type Zippable } from "fflate";
import type {
  OutlineNode,
  PropertyFieldDefinition,
  PublicSiteDocDetail,
  PublicSiteDocSummary,
  PublicSiteMeta,
  PublicSiteSpaceInfo,
} from "@inkade/core";
import {
  buildGardenFilenameMap,
  renderDocumentMarkdownSource,
  renderGardenIndexHtml,
  renderGardenPageHtml,
  renderGardenSidebarHtml,
  resolveGardenDocFilename,
} from "./html-template.ts";
import { renderGardenMarkdownToHtml } from "./markdown-render.ts";
import { GARDEN_STATIC_CSS } from "./styles.ts";

export { buildGardenFilenameMap, renderGardenMarkdownToHtml };

export async function buildStaticGardenZip(input: {
  readonly site: PublicSiteMeta;
  readonly spaces: readonly PublicSiteSpaceInfo[];
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly docs: readonly {
    readonly detail: PublicSiteDocDetail;
    readonly outlineNodes?: readonly OutlineNode[] | undefined;
  }[];
  readonly feedXml?: string | undefined;
}): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
  const summaries = input.docs.map((item) => item.detail);
  const filenameByDocId = buildGardenFilenameMap(summaries);
  const getDocFilename = (doc: Pick<PublicSiteDocSummary, "id" | "slug">): string =>
    filenameByDocId.get(doc.id) ?? resolveGardenDocFilename(doc);

  const files: Zippable = {
    "styles.css": strToU8(GARDEN_STATIC_CSS.trimStart()),
  };
  if (input.feedXml) {
    files["feed.xml"] = strToU8(input.feedXml);
  }

  const hasFeedXml = Boolean(input.feedXml);
  const fieldLabelMap = new Map(input.schemaFields.map((field) => [field.key, field.label]));

  const indexSidebarHtml = renderGardenSidebarHtml({
    site: input.site,
    spaces: input.spaces,
    summaries,
    getDocFilename,
    hasFeedXml,
  });
  files["index.html"] = strToU8(
    renderGardenIndexHtml({
      site: input.site,
      summaries,
      sidebarHtml: indexSidebarHtml,
      getDocFilename,
      hasFeedXml,
    }),
  );

  for (const item of input.docs) {
    const doc = item.detail;
    const rawMd = renderDocumentMarkdownSource(doc, item.outlineNodes);
    const bodyHtml = await renderGardenMarkdownToHtml(rawMd, {
      allDocs: summaries,
      embeddedViews: doc.embeddedViews,
      filenameByDocId,
    });
    const sidebarHtml = renderGardenSidebarHtml({
      site: input.site,
      spaces: input.spaces,
      summaries,
      getDocFilename,
      hasFeedXml,
      activeDocId: doc.id,
    });
    files[getDocFilename(doc)] = strToU8(
      renderGardenPageHtml({
        site: input.site,
        doc,
        bodyHtml,
        sidebarHtml,
        fieldLabelMap,
        getDocFilename,
      }),
    );
  }

  return {
    filename: `${input.site.slug}-garden.zip`,
    bytes: zipSync(files, { level: 6 }),
  };
}
