import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { enUS, InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../test-utils/dom-env.ts";
import { FilterPipelinePopover } from "./FilterPipelinePopover.tsx";
import {
  LiquidTemplateEditor,
  lineDocToText,
  textToLineDoc,
} from "./LiquidTemplateEditor.tsx";
import {
  parseTemplatePropertiesJson,
  serializeTemplatePropertiesJson,
  TemplatePropertiesBuilder,
} from "./TemplatePropertiesBuilder.tsx";
import {
  TriggerRuleRowInput,
  type TriggerRuleDraft,
  type TriggerRuleType,
} from "./TriggerRuleInput.tsx";

function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes(text),
  );
}

const RULE_TYPE_LABELS: Readonly<Record<TriggerRuleType, string>> = {
  "url-prefix": "URL Prefix",
  glob: "Glob",
  regex: "Regex",
  "schema-type": "Schema.org Type",
};

describe("Template UI editors", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    if (typeof domEnv.window.HTMLElement.prototype.scrollTo !== "function") {
      domEnv.window.HTMLElement.prototype.scrollTo = () => {};
    }
    if (typeof domEnv.window.Element.prototype.scrollIntoView !== "function") {
      domEnv.window.Element.prototype.scrollIntoView = () => {};
    }
  });

  afterEach(async () => {
    if (root) {
      const current = root;
      root = null;
      await act(async () => {
        current.unmount();
        await Promise.resolve();
      });
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("serializes lossless line docs and exercises LiquidTemplateEditor semantic/source modes, diagnostics, and snippets", async () => {
    const doc = textToLineDoc("Line 1\n\n{{title}}", false);
    expect(doc.content?.length).toBe(3);
    const singleDoc = textToLineDoc("Single line", true);
    expect(singleDoc.content?.length).toBe(1);

    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const changes: string[] = [];

    const renderTemplate = async (value: string) => {
      await act(async () => {
        mountRoot.render(
          <InkadeI18nProvider locale="en-US">
            <LiquidTemplateEditor
              ariaLabel="Body Template"
              extraVariables={[
                {
                  token: "customVar",
                  insertText: "{{customVar}}",
                  category: "dynamic",
                  labelKey: "template.variables.clipper.domain",
                  sample: "custom",
                },
              ]}
              onChange={(next) => changes.push(next)}
              placeholder="Write template"
              preset="clipper"
              sampleValues={{ title: "Spec Doc" }}
              testId="tpl-editor"
              value={value}
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });
    };

    await renderTemplate("Hello {{title}}");
    expect(domEnv!.container.textContent).toContain(enUS.templateEditor.syntaxOkBadge);

    // Trigger invalid template diagnostics banner
    await renderTemplate("Hello {{title | unknown_f}} {% if author %}open");
    const issueBtn = findButtonByText(
      domEnv!.container,
      enUS.templateEditor.syntaxIssueCount.replace("{{count}}", "2"),
    );
    expect(issueBtn).toBeDefined();
    await act(async () => {
      issueBtn!.click();
      await Promise.resolve();
    });
    expect(domEnv!.container.textContent).toContain("unknown_f");

    // Switch to source mode and test typing + Tab indent + toolbar snippets
    await act(async () => {
      findButtonByText(domEnv!.container, enUS.templateEditor.modeSource)?.click();
      await Promise.resolve();
    });

    const textarea = domEnv!.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Body Template"]',
    );
    expect(textarea).not.toBeNull();
    await act(async () => {
      setNativeValue(textarea!, "Base");
      await Promise.resolve();
    });
    expect(changes[changes.length - 1]).toBe("Base");

    await act(async () => {
      textarea!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
      );
      findButtonByText(domEnv!.container, enUS.templateEditor.insertPromptBtn)?.click();
      findButtonByText(domEnv!.container, enUS.templateEditor.insertIfBtn)?.click();
      findButtonByText(domEnv!.container, enUS.templateEditor.insertForBtn)?.click();
      await Promise.resolve();
    });

    // Open variable popover and switch back to semantic mode
    await act(async () => {
      domEnv!.container
        .querySelector<HTMLButtonElement>(
          `button[aria-label="${enUS.templateEditor.insertVariableBtn}"]`,
        )
        ?.click();
      findButtonByText(domEnv!.container, enUS.templateEditor.modeSemantic)?.click();
      await Promise.resolve();
    });

    // Verify helper with ProseMirror-like node iterable
    const serialized = lineDocToText(
      {
        forEach: (cb: (node: { textContent: string }) => void) => {
          cb({ textContent: "A" });
          cb({ textContent: "B" });
        },
      } as never,
      false,
    );
    expect(serialized).toBe("A\nB");
    expect(
      lineDocToText(
        {
          forEach: (cb: (node: { textContent: string }) => void) => {
            cb({ textContent: "Single" });
          },
        } as never,
        true,
      ),
    ).toBe("Single");
  });

  it("edits FilterPipelinePopover steps, args, search, apply, and escape close", async () => {
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const applied: string[] = [];
    let closed = 0;

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <FilterPipelinePopover
            anchorRect={new DOMRect(40, 40, 20, 20)}
            innerExpr='title | truncate: "40"'
            onApply={(raw) => applied.push(raw)}
            onClose={() => {
              closed += 1;
            }}
            sampleValue="Inkade Guide"
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(domEnv!.document.body.textContent).toContain("{{title | truncate:");
    expect(domEnv!.document.body.textContent).toContain("Inkade Guide");

    // Edit argument on first step and remove it, then add a filter via catalog button
    const argInput = domEnv!.document.body.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.templateEditor.filterArgPlaceholder}"]`,
    );
    expect(argInput).not.toBeNull();
    await act(async () => {
      setNativeValue(argInput!, "80");
      await Promise.resolve();
    });
    expect(domEnv!.document.body.textContent).toContain("| truncate: 80");

    const searchInput = domEnv!.document.body.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.templateEditor.filterAddPlaceholder}"]`,
    );
    await act(async () => {
      setNativeValue(searchInput!, "lower");
      await Promise.resolve();
    });
    const lowerBtn = findButtonByText(domEnv!.document.body, "downcase")
      ?? [...domEnv!.document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("lower"),
      );
    await act(async () => {
      lowerBtn?.click();
      await Promise.resolve();
    });

    // Apply pipeline
    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.templateEditor.filterApplyBtn)?.click();
      await Promise.resolve();
    });
    expect(applied.length).toBe(1);
    expect(closed).toBe(1);

    // Escape closes popover
    await act(async () => {
      domEnv!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
    });
    expect(closed).toBe(2);
  });

  it("parses/edits TemplatePropertiesBuilder and TriggerRuleRowInput", async () => {
    expect(parseTemplatePropertiesJson("")).toEqual({ rows: [], errorKind: "none" });
    expect(parseTemplatePropertiesJson("{bad json").errorKind).toBe("syntax");
    expect(parseTemplatePropertiesJson("{}").errorKind).toBe("not-array");

    const parsed = parseTemplatePropertiesJson(
      JSON.stringify([{ key: "author", value: "{{author}}", type: "text" }]),
    );
    expect(parsed.rows).toEqual([{ key: "author", value: "{{author}}", type: "text" }]);
    expect(serializeTemplatePropertiesJson([])).toBe("[]");
    expect(serializeTemplatePropertiesJson([{ key: "k", value: "v", type: "text" }])).toContain('"k"');

    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const jsonUpdates: string[] = [];
    const ruleChanges: TriggerRuleDraft[] = [];
    let removedRules = 0;

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <div>
            <TemplatePropertiesBuilder
              jsonValue={JSON.stringify([{ key: "author", value: "{{author}}", type: "text" }])}
              onChangeJson={(next) => jsonUpdates.push(next)}
            />
            <TriggerRuleRowInput
              onChange={(next) => ruleChanges.push(next)}
              onRemove={() => {
                removedRules += 1;
              }}
              removeAriaLabel="Remove rule"
              testUrl="https://docs.example.com/guide/intro"
              typeLabels={RULE_TYPE_LABELS}
              value={{ type: "url-prefix", pattern: "https://docs.example.com" }}
            />
            <TriggerRuleRowInput
              onChange={(next) => ruleChanges.push(next)}
              onRemove={() => {}}
              removeAriaLabel="Remove regex"
              testUrl="https://docs.example.com/guide/intro"
              typeLabels={RULE_TYPE_LABELS}
              value={{ type: "regex", pattern: "[" }}
            />
          </div>
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    // Add property row, edit key, remove row, and toggle JSON mode
    await act(async () => {
      findButtonByText(domEnv!.container, enUS.templateEditor.propertyAddBtn)?.click();
      await Promise.resolve();
    });
    expect(jsonUpdates.length).toBeGreaterThanOrEqual(1);

    const keyInput = domEnv!.container.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.templateEditor.propertyKeyPlaceholder}"]`,
    );
    await act(async () => {
      setNativeValue(keyInput!, "source");
      await Promise.resolve();
    });
    expect(jsonUpdates.some((j) => j.includes('"source"'))).toBe(true);

    await act(async () => {
      domEnv!.container
        .querySelector<HTMLButtonElement>(
          `button[aria-label="${enUS.templateEditor.propertyRemoveAria}"]`,
        )
        ?.click();
      findButtonByText(domEnv!.container, enUS.templateEditor.propertiesJsonMode)?.click();
      await Promise.resolve();
    });

    // TriggerRuleRowInput: matched badge, invalid regex error, fill current domain button, remove button
    expect(domEnv!.container.textContent).toContain(enUS.templateEditor.triggerMatchedBadge);
    expect(domEnv!.container.textContent).toContain(
      enUS.templateEditor.triggerInvalidRegex.replace("{{error}}", ""),
    );

    await act(async () => {
      domEnv!.container
        .querySelector<HTMLButtonElement>(
          `button[title="${enUS.templateEditor.triggerUseCurrentDomainBtn}"]`,
        )
        ?.click();
      domEnv!.container
        .querySelector<HTMLButtonElement>('button[aria-label="Remove rule"]')
        ?.click();
      await Promise.resolve();
    });

    expect(ruleChanges.some((r) => r.pattern.includes("docs.example.com"))).toBe(true);
    expect(removedRules).toBe(1);
  });
});
