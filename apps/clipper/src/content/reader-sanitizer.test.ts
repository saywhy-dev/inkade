import { describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { sanitizeReaderHtml } from "./reader-sanitizer.ts";

function sanitizeWithDom(html: string): string {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  try {
    return sanitizeReaderHtml(html, dom.window.document);
  } finally {
    dom.window.close();
  }
}

describe("@inkade/clipper reader-sanitizer XSS & URL hardening", () => {
  test("blocks protocol-relative URLs (//evil.com and /\\evil.com) while preserving root-relative paths and anchors", () => {
    const html = `
      <article>
        <a id="proto-rel" href="//evil.com/phish">Protocol relative</a>
        <a id="backslash-rel" href="/\\evil.com/phish">Backslash relative</a>
        <a id="ctrl-proto" href="  \t//evil.com/ctrl">Control char proto rel</a>
        <a id="root-rel" href="/docs/123">Root relative</a>
        <a id="anchor" href="#section-2">Anchor</a>
        <img id="img-proto" src="//evil.com/track.png" alt="bad" />
        <img id="img-root" src="/assets/ok.png" alt="ok" />
      </article>
    `;

    const clean = sanitizeWithDom(html);
    expect(clean).not.toContain("//evil.com");
    expect(clean).not.toContain("/\\evil.com");
    expect(clean).toContain('href="/docs/123"');
    expect(clean).toContain('href="#section-2"');
    expect(clean).toContain('src="/assets/ok.png"');
  });

  test("sanitizes srcset, poster, formaction, and xlink:href attributes against dangerous schemes", () => {
    const html = `
      <article>
        <img id="bad-srcset-js" srcset="javascript:alert(1) 1x" alt="js" />
        <img id="bad-srcset-mixed" srcset="https://cdn.example.com/1.png 1x, //evil.com/2.png 2x" alt="mixed" />
        <img id="bad-srcset-data" srcset="data:text/html;base64,PHNjcmlwdD4= 1x" alt="data" />
        <img id="good-srcset" srcset="/img-1x.png 1x, https://cdn.example.com/img-2x.png 2x" alt="good" />
        <video id="bad-poster-js" poster="javascript:alert(1)"></video>
        <video id="bad-poster-rel" poster="//evil.com/poster.jpg"></video>
        <video id="good-poster" poster="https://cdn.example.com/poster.jpg"></video>
        <a id="bad-formaction" href="https://inkade.app" formaction="javascript:alert(1)">Link</a>
        <button formaction="javascript:alert(2)">Submit</button>
        <a id="bad-xlink" xlink:href="javascript:alert(3)">XLink</a>
      </article>
    `;

    const clean = sanitizeWithDom(html);
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("//evil.com");
    expect(clean).not.toContain("data:text/html");
    expect(clean).not.toContain("formaction=");
    expect(clean).not.toContain("xlink:href=");
    expect(clean).not.toContain("<button");
    expect(clean).toContain('srcset="/img-1x.png 1x, https://cdn.example.com/img-2x.png 2x"');
    expect(clean).toContain('poster="https://cdn.example.com/poster.jpg"');
  });

  test("strips <object>, <embed>, and srcdoc payloads completely", () => {
    const html = `
      <article>
        <p>Safe paragraph</p>
        <object data="https://evil.com/exploit.swf" type="application/x-shockwave-flash"></object>
        <embed src="https://evil.com/exploit.swf" />
        <iframe srcdoc="<script>alert(1)</script>"></iframe>
        <div srcdoc="<script>alert(2)</script>">Kept clean body text</div>
      </article>
    `;

    const clean = sanitizeWithDom(html);
    expect(clean).toContain("Safe paragraph");
    expect(clean).toContain("Kept clean body text");
    expect(clean).not.toContain("<object");
    expect(clean).not.toContain("<embed");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("srcdoc");
    expect(clean).not.toContain("exploit.swf");
  });

  test("returns empty string on blank input or missing DOM window", () => {
    expect(sanitizeWithDom("   ")).toBe("");
    expect(sanitizeReaderHtml("<p>hello</p>")).toBe("");
  });
});
