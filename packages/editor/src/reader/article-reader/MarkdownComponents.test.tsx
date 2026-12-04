import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoizedMarkdownProse } from "./MarkdownComponents.tsx";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("MarkdownComponents safe URI decoding", () => {
  it("renders malformed percent escapes in wikilink: and ade-thread: hrefs without throwing URIError", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <MemoizedMarkdownProse
          bindings={[]}
          docsByKey={new Map()}
          renderedMarkdown={"See [broken](wikilink:%) and [thread](ade-thread:%E0%A4%A)"}
          spaceById={new Map()}
          theme="light"
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain("broken");
    expect(html).toContain("thread");
  });
});
