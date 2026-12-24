import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { initInkadeI18n } from "@inkade/i18n";
import {
  Card,
  CardPanel,
} from "../index.ts";
import {
  BoardLane,
  BoardTrack,
  ConfirmActionDialog,
  CopyableField,
  DangerZone,
  EditorPopoverSurface,
  EmptyState,
  EntityPickerPopover,
  FloatingBulkActionBar,
  HostKindPicker,
  InlineCallout,
  KbdChordGroup,
  KeyValueGrid,
  MonoPreviewBlock,
  SecretInput,
  SelectPopoverList,
  type SelectPopoverOption,
  SettingRow,
  SettingsDisclosure,
  SettingsEmptyCard,
  SettingsGroup,
  SettingsSectionHeader,
  SidebarHoverPeek,
  StepperNumberInput,
  TagChipsInput,
} from "./index.ts";

beforeAll(() => {
  initInkadeI18n("zh-CN");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("TagChipsInput", () => {
  it("renders default chips with a localized remove label and injects custom chips", () => {
    const html = renderToStaticMarkup(
      <TagChipsInput onChange={() => {}} tags={["alpha", "beta"]} />,
    );
    expect(html).toContain("alpha");
    expect(html).toContain("beta");
    expect(html).toContain("移除标签 alpha");
    expect(html).toContain('data-slot="tag-pill"');
    expect(html).toContain('data-slot="tag-pill-remove"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain("min-h-9");
    expect(html).toContain("sm:min-h-8");
    expect(html).toContain('type="text"');

    const customHtml = renderToStaticMarkup(
      <TagChipsInput
        onChange={() => {}}
        renderTag={(tag, onRemove) => (
          <button data-custom-tag={tag} onClick={onRemove} type="button">
            {tag}
          </button>
        )}
        tags={["gamma"]}
      />,
    );
    expect(customHtml).toContain('data-custom-tag="gamma"');
  });
});

describe("SettingRow family", () => {
  it("renders section header, group, horizontal/vertical rows and danger zone", () => {
    const headerHtml = renderToStaticMarkup(
      <SettingsSectionHeader description="desc" title="Title" />,
    );
    expect(headerHtml).toContain("Title");
    expect(headerHtml).toContain("<h1");

    const groupHtml = renderToStaticMarkup(
      <SettingsGroup action={<button type="button">Add rule</button>} title="Group">
        <SettingRow description="row desc" title="Row" />
      </SettingsGroup>,
    );
    expect(groupHtml).toContain("Group");
    expect(groupHtml).toContain("Add rule");
    expect(groupHtml).toContain("justify-between");
    expect(groupHtml).toContain("Row");
    expect(groupHtml).toContain('data-control-ui="item"');

    const closedDisclosureHtml = renderToStaticMarkup(
      <SettingsDisclosure
        badge={<span>Beta</span>}
        description="Advanced options"
        settingId="advanced-logs"
        title="Diagnostics"
      >
        <SettingRow title="Raw trace" />
      </SettingsDisclosure>,
    );
    expect(closedDisclosureHtml).toContain('data-slot="settings-disclosure"');
    expect(closedDisclosureHtml).toContain('id="setting-advanced-logs"');
    expect(closedDisclosureHtml).toContain('data-setting-id="advanced-logs"');
    expect(closedDisclosureHtml).toContain('data-open="false"');
    expect(closedDisclosureHtml).toContain('aria-expanded="false"');
    expect(closedDisclosureHtml).toContain("Diagnostics");
    expect(closedDisclosureHtml).toContain("Beta");
    expect(closedDisclosureHtml).toContain("duration-[var(--duration-quick)]");
    expect(closedDisclosureHtml).toContain('data-slot="grid-disclosure"');

    const openDisclosureHtml = renderToStaticMarkup(
      <SettingsDisclosure open title="Diagnostics">
        <SettingRow title="Raw trace" />
      </SettingsDisclosure>,
    );
    expect(openDisclosureHtml).toContain('data-open="true"');
    expect(openDisclosureHtml).toContain('aria-expanded="true"');
    expect(openDisclosureHtml).toContain("rotate-90");

    const verticalHtml = renderToStaticMarkup(
      <SettingRow highlighted layout="vertical" settingId="ai-model" title="Vertical">
        <span>child</span>
      </SettingRow>,
    );
    expect(verticalHtml).toContain("child");
    expect(verticalHtml).toContain('id="setting-ai-model"');
    expect(verticalHtml).toContain('data-setting-id="ai-model"');
    expect(verticalHtml).toContain('data-highlighted="true"');

    const horizontalHighlightHtml = renderToStaticMarkup(
      <SettingRow highlighted settingId="appearance-skin" title="Skin">
        <span>btn</span>
      </SettingRow>,
    );
    expect(horizontalHighlightHtml).toContain('id="setting-appearance-skin"');
    expect(horizontalHighlightHtml).toContain('data-setting-id="appearance-skin"');
    expect(horizontalHighlightHtml).toContain('data-highlighted="true"');

    const dangerHtml = renderToStaticMarkup(
      <DangerZone>
        <span>danger child</span>
      </DangerZone>,
    );
    expect(dangerHtml).toContain("危险操作区");
    expect(dangerHtml).toContain("danger child");
    expect(dangerHtml).toContain("text-[color-mix(in_oklab,var(--destructive-text)_68%,var(--foreground))]");
  });
});

describe("FloatingBulkActionBar", () => {
  it("renders the selected label, clear control and children", () => {
    const html = renderToStaticMarkup(
      <FloatingBulkActionBar onClear={() => {}} selectedLabel="已选 3 项" testId="bulk-bar">
        <button type="button">Action</button>
      </FloatingBulkActionBar>,
    );
    expect(html).toContain('data-testid="bulk-bar"');
    expect(html).toContain('role="toolbar"');
    expect(html).toContain("z-[var(--z-float-bar)]");
    expect(html).toContain("已选 3 项");
    expect(html).toContain("清除");
    expect(html).toContain("Action");
    expect(html).toContain("radius-panel");
  });
});

describe("EmptyState family", () => {
  it("renders the main empty state and the settings dashed card", () => {
    const emptyHtml = renderToStaticMarkup(
      <EmptyState actions={<button type="button">Create</button>} description="Nothing yet" title="Empty" />,
    );
    expect(emptyHtml).toContain('data-control-ui="empty"');
    expect(emptyHtml).toContain("Empty");
    expect(emptyHtml).toContain("Nothing yet");
    expect(emptyHtml).toContain("Create");

    const settingsHtml = renderToStaticMarkup(<SettingsEmptyCard title="No tokens" />);
    expect(settingsHtml).toContain("border-dashed");
    expect(settingsHtml).toContain("py-6");
    expect(settingsHtml).not.toContain("py-10");
    expect(settingsHtml).toContain("No tokens");
  });
});

describe("CopyableField & MonoPreviewBlock", () => {
  it("renders read-only mono values with copy affordances", () => {
    const fieldHtml = renderToStaticMarkup(
      <CopyableField description="Keep it secret" label="Token" testId="tok-field" value="ink_secret" />,
    );
    expect(fieldHtml).toContain("ink_secret");
    expect(fieldHtml).toContain("readOnly");
    expect(fieldHtml).toContain('<label class="text-xs font-medium text-muted-foreground" for="tok-field-input">Token</label>');
    expect(fieldHtml).toContain('id="tok-field-input"');
    expect(fieldHtml).toContain('data-inkade-size="default"');
    expect(fieldHtml).toContain('data-inkade-size="icon"');
    expect(fieldHtml).toContain("Keep it secret");
    expect(fieldHtml).toContain("复制");

    const smFieldHtml = renderToStaticMarkup(
      <CopyableField label="API" size="sm" value="ink_sm" />,
    );
    expect(smFieldHtml).toContain('data-inkade-size="sm"');
    expect(smFieldHtml).toContain('data-inkade-size="icon-sm"');

    const stepperHtml = renderToStaticMarkup(
      <StepperNumberInput min={1} max={10} onChange={() => {}} size="default" unit="px" value={4} />,
    );
    expect(stepperHtml).toContain('aria-label="减少"');
    expect(stepperHtml).toContain('aria-label="增加"');
    expect(stepperHtml).toContain("h-9 sm:h-8");
    expect(stepperHtml).toContain('data-touch-expand="true"');
    expect(stepperHtml).toContain("shrink-0");

    const previewHtml = renderToStaticMarkup(
      <MonoPreviewBlock content='{"a":1}' title="Config" />,
    );
    expect(previewHtml).toContain("Config");
    expect(previewHtml).toContain('{&quot;a&quot;:1}');
    expect(previewHtml).toContain("<pre");
  });
});

describe("KeyValueGrid", () => {
  it("renders definition rows and mono values", () => {
    const html = renderToStaticMarkup(
      <KeyValueGrid
        rows={[
          { label: "Origin", value: "https://example.com", mono: true },
          { label: "Mode", value: "Isolated" },
        ]}
      />,
    );
    expect(html).toContain("<dl");
    expect(html).toContain("Origin");
    expect(html).toContain("https://example.com");
    expect(html).toContain("font-mono");
  });

  it("supports explicit row.id, duplicate string labels, and ReactNode labels cleanly", () => {
    const html = renderToStaticMarkup(
      <KeyValueGrid
        rows={[
          { id: "primary-url", label: "Endpoint", value: "https://a.example.com" },
          { label: "Tag", value: "alpha" },
          { label: "Tag", value: "beta" },
          { label: <span>Custom</span>, value: "gamma" },
        ]}
      />,
    );
    expect(html).toContain("https://a.example.com");
    expect(html).toContain("alpha");
    expect(html).toContain("beta");
    expect(html).toContain("gamma");
  });

  it("supports five-column card grids for capture previews", () => {
    const html = renderToStaticMarkup(
      <KeyValueGrid
        columns={5}
        rows={[{ label: "Space", value: "Research" }]}
        variant="card"
      />,
    );
    expect(html).toContain("lg:grid-cols-5");
    expect(html).toContain("rounded-[var(--radius-panel)]");
  });
});

describe("shared composites", () => {
  it("renders EntityPickerPopover trigger and HostKindPicker select/chips variants", () => {
    const pickerHtml = renderToStaticMarkup(
      <EntityPickerPopover
        onChange={() => {}}
        options={[{ value: "a", label: "Alpha" }]}
        trigger={<button type="button">Open picker</button>}
        value="a"
      />,
    );
    expect(pickerHtml).toContain("Open picker");

    const selectHtml = renderToStaticMarkup(
      <HostKindPicker
        allowCustom
        id="host-select"
        onChange={() => {}}
        options={[
          { value: "any", label: "Any host", dotTone: "neutral" },
          { value: "codex", label: "Codex", dotTone: "primary" },
        ]}
        value="codex"
      />,
    );
    expect(selectHtml).toContain('id="host-select"');
    expect(selectHtml).toContain("Codex");

    const chipsHtml = renderToStaticMarkup(
      <HostKindPicker
        allowCustom
        onChange={() => {}}
        options={[
          { value: "codex", label: "Codex", dataAttributes: { "data-ade-kind": "codex" } },
          { value: "cursor", label: "Cursor", dataAttributes: { "data-ade-kind": "cursor" } },
        ]}
        value="codex"
        variant="chips"
      />,
    );
    expect(chipsHtml).toContain('data-ade-kind="codex"');
    expect(chipsHtml).toContain('data-slot="filter-chip"');
    expect(chipsHtml).toContain('aria-pressed="true"');
  });

  it("renders SecretInput with an accessible visibility toggle", () => {
    const html = renderToStaticMarkup(
      <SecretInput aria-label="API key" id="secret" value="abc" onChange={() => {}} />,
    );
    expect(html).toContain('type="password"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("显示 / 隐藏密钥");
  });
});

describe("InlineCallout", () => {
  it("renders tone, title, actions and a localized dismiss control", () => {
    const html = renderToStaticMarkup(
      <InlineCallout
        actions={<button type="button">Retry</button>}
        onDismiss={() => {}}
        title="Heads up"
        tone="warning"
      >
        body
      </InlineCallout>,
    );
    expect(html).toContain('data-tone="warning"');
    expect(html).toContain("items-start");
    expect(html).toContain("radius-panel");
    expect(html).toContain("bg-warning-subtle");
    expect(html).toContain("Heads up");
    expect(html).toContain("Retry");
    expect(html).toContain("关闭提示");

    const dangerHtml = renderToStaticMarkup(
      <InlineCallout title="Error" tone="danger">
        failed
      </InlineCallout>,
    );
    expect(dangerHtml).toContain('data-tone="danger"');
    expect(dangerHtml).toContain("border-destructive-border");
    expect(dangerHtml).toContain("bg-destructive-subtle");
    expect(dangerHtml).toContain("var(--destructive-text)");

    const successHtml = renderToStaticMarkup(
      <InlineCallout role="alert" title="Saved" tone="success">
        done
      </InlineCallout>,
    );
    expect(successHtml).toContain('data-tone="success"');
    expect(successHtml).toContain('role="alert"');
  });
});

describe("KbdChordGroup", () => {
  it("renders key caps from an array, explicit '+' chord, or compact macOS modifier chord", () => {
    const arrayHtml = renderToStaticMarkup(<KbdChordGroup keys={["⌘", "K"]} />);
    expect(arrayHtml).toContain('data-control-ui="kbd"');
    expect(arrayHtml.match(/data-control-ui="kbd"/g)?.length).toBe(2);

    const chordHtml = renderToStaticMarkup(<KbdChordGroup chord="⌘+⇧+K" />);
    expect(chordHtml.match(/data-control-ui="kbd"/g)?.length).toBe(3);

    const literalPlusHtml = renderToStaticMarkup(<KbdChordGroup chord="⌘++" platform="windows" />);
    expect(literalPlusHtml.match(/data-control-ui="kbd"/g)?.length).toBe(2);
    expect(literalPlusHtml).toContain(">Ctrl<");
    expect(literalPlusHtml).toContain(">+<");

    const compactMacHtml = renderToStaticMarkup(<KbdChordGroup chord="⇧⌘K" platform="mac" size="sm" />);
    expect(compactMacHtml.match(/data-control-ui="kbd"/g)?.length).toBe(3);
    expect(compactMacHtml).toContain("⌘");
    expect(compactMacHtml).not.toContain(">+<");
    expect(compactMacHtml).not.toContain("font-mono");

    const windowsHtml = renderToStaticMarkup(<KbdChordGroup chord="⇧⌘K" platform="windows" size="sm" />);
    expect(windowsHtml).not.toContain("⌘");
    expect(windowsHtml).not.toContain("⇧");
    expect(windowsHtml).toContain("Shift");
    expect(windowsHtml).toContain("Ctrl");
    expect(windowsHtml).toContain(">+<");

    const linuxHtml = renderToStaticMarkup(<KbdChordGroup keys={["⌘", "⌥", "K"]} platform="linux" />);
    expect(linuxHtml).not.toContain("⌘");
    expect(linuxHtml).not.toContain("⌥");
    expect(linuxHtml).toContain("Ctrl");
    expect(linuxHtml).toContain("Alt");
    expect(linuxHtml).toContain(">+<");
  });

  it("splits combined key tokens and avoids hardcoding Mac symbols when navigator is absent", () => {
    const combinedWin = renderToStaticMarkup(<KbdChordGroup keys={["⌘K"]} platform="windows" />);
    expect(combinedWin.match(/data-control-ui="kbd"/g)?.length).toBe(2);
    expect(combinedWin).not.toContain("⌘");
    expect(combinedWin).toContain("Ctrl");
    expect(combinedWin).toContain(">+<");

    const combinedMac = renderToStaticMarkup(<KbdChordGroup keys={["⌘K"]} platform="mac" />);
    expect(combinedMac.match(/data-control-ui="kbd"/g)?.length).toBe(2);
    expect(combinedMac).toContain("⌘");
    expect(combinedMac).not.toContain(">+<");

    const wordChord = renderToStaticMarkup(<KbdChordGroup keys={["cmd+k"]} platform="linux" />);
    expect(wordChord.match(/data-control-ui="kbd"/g)?.length).toBe(2);
    expect(wordChord).toContain("Ctrl");
    expect(wordChord).toContain(">+<");

    const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { value: undefined, configurable: true });
    try {
      const ssrHtml = renderToStaticMarkup(<KbdChordGroup chord="⇧⌘K" />);
      expect(ssrHtml).not.toContain("⌘");
      expect(ssrHtml).toContain("Ctrl");
      expect(ssrHtml).toContain("Shift");
    } finally {
      if (prevNavigator) {
        Object.defineProperty(globalThis, "navigator", prevNavigator);
      }
    }
  });
});

describe("SidebarHoverPeek", () => {
  it("renders the edge trigger and inert offscreen aside", () => {
    const html = renderToStaticMarkup(
      <SidebarHoverPeek enabled onOpenChange={() => {}} open={false}>
        <span>peek</span>
      </SidebarHoverPeek>,
    );
    expect(html).toContain('data-slot="sidebar-hover-peek"');
    expect(html).toContain('data-open="false"');
    expect(html).toContain("inert");

    const disabledHtml = renderToStaticMarkup(
      <SidebarHoverPeek enabled={false} onOpenChange={() => {}} open={false}>
        <span>peek</span>
      </SidebarHoverPeek>,
    );
    expect(disabledHtml).toBe("");
  });
});

describe("ConfirmActionDialog", () => {
  // Open-state rendering runs in a portal; the settings/clipper E2E suites cover it live.
  it("renders nothing while closed and exposes the confirm/cancel contract", () => {
    const closedHtml = renderToStaticMarkup(
      <ConfirmActionDialog
        onConfirm={() => {}}
        onOpenChange={() => {}}
        open={false}
        title="Delete it?"
      />,
    );
    expect(closedHtml).toBe("");
    expect(typeof ConfirmActionDialog).toBe("function");
  });
});

describe("BoardTrack & BoardLane", () => {
  it("renders unified swimlane geometry, empty fallback, drag state, and footer slot", () => {
    const html = renderToStaticMarkup(
      <BoardTrack>
        <BoardLane
          count={2}
          footer={<span>+ Add</span>}
          isDragOver
          title={<span>In Progress</span>}
        >
          <div>Card A</div>
        </BoardLane>
        <BoardLane count={0} emptyLabel="No items" isEmpty title={<span>Done</span>}>
          {null}
        </BoardLane>
      </BoardTrack>,
    );
    expect(html).toContain('data-slot="board-track"');
    expect(html).toContain('data-slot="board-lane"');
    expect(html).toContain('data-slot="board-lane-header"');
    expect(html).toContain('data-slot="board-lane-footer"');
    expect(html).toContain('data-drag-over="true"');
    expect(html).toContain("[&amp;&gt;.contents&gt;*]:shrink-0");
    expect(html).toContain("--inkade-board-lane-min");
    expect(html).toContain("--inkade-subheader-h");
    expect(html).toContain("Card A");
    expect(html).toContain("+ Add");
    expect(html).toContain("No items");
    expect(html).toContain("text-muted-foreground");
    expect(html).not.toContain("text-muted-foreground/70");
  });
});

describe("EditorPopoverSurface", () => {
  it("renders all density tiers and supports form polymorphism with unified overlay tokens", () => {
    for (const density of ["toolbar", "menu", "panel", "flush"] as const) {
      const html = renderToStaticMarkup(
        <EditorPopoverSurface density={density}>
          <span>{density}</span>
        </EditorPopoverSurface>,
      );
      expect(html).toContain('data-inkade-ui-overlay="true"');
      expect(html).toContain(`data-popover-density="${density}"`);
      expect(html).toContain("--radius-menu");
      expect(html).toContain("--inkade-shadow-overlay");
    }

    const formHtml = renderToStaticMarkup(
      <EditorPopoverSurface as="form" density="panel">
        <button type="submit">Apply</button>
      </EditorPopoverSurface>,
    );
    expect(formHtml.startsWith("<form ")).toBe(true);
    expect(formHtml).toContain('data-popover-density="panel"');
  });
});

describe("EmptyState dashed surface & SelectPopoverList", () => {
  it("renders dashed empty surface and multi-select SelectPopoverList listbox", () => {
    const emptyHtml = renderToStaticMarkup(
      <EmptyState density="compact" surface="dashed" title="Nothing here" />,
    );
    expect(emptyHtml).toContain('data-surface="dashed"');
    expect(emptyHtml).toContain("border-dashed");
    expect(emptyHtml).toContain("py-6");
    expect(emptyHtml).not.toContain("py-10");
    expect(emptyHtml).toContain("Nothing here");

    const options: SelectPopoverOption[] = [
      { value: "alpha", label: "Alpha", shortcut: "1" },
      { value: "beta", label: "Beta", description: "Secondary" },
    ];
    const listHtml = renderToStaticMarkup(
      <SelectPopoverList
        createOption={{ label: "Create gamma", onSelect: () => {} }}
        multiple
        onSelect={() => {}}
        options={options}
        selectedValues={new Set(["alpha"])}
      />,
    );
    expect(listHtml).toContain('role="listbox"');
    expect(listHtml).toContain('data-scrollbar-gutter="auto"');
    expect(listHtml).toContain('aria-multiselectable="true"');
    expect(listHtml).toContain('aria-selected="true"');
    expect(listHtml).toContain("Alpha");
    expect(listHtml).toContain("Secondary");
    expect(listHtml).toContain("Create gamma");
    expect(listHtml).toContain('data-slot="select-popover-option"');
  });
});

describe("Wave 2A container surface, geometry, menu alignment, and CSS token upgrades", () => {
  it("applies surface=embedded border-stripping and --nest-radius across Card, InlineCallout, and BoardLane", () => {
    const html = renderToStaticMarkup(
      <Card surface="standalone">
        <CardPanel>
          <Card data-testid="embedded-card" surface="embedded">
            Nested card
          </Card>
          <InlineCallout dataSlot="embedded-callout" surface="embedded" title="Note" />
          <BoardLane count={25} surface="embedded" title="Backlog">
            {Array.from({ length: 25 }, (_, i) => (
              <div key={i}>Card {i + 1}</div>
            ))}
          </BoardLane>
        </CardPanel>
      </Card>,
    );

    expect(html).toContain('data-inkade-surface="standalone"');
    expect(html).toContain('data-inkade-surface="embedded"');
    expect(html).toContain("border-0");
    expect(html).not.toContain("[scrollbar-gutter:stable]");
    expect(html).toContain('data-slot="board-lane-body"');
    expect(html).toContain('data-scrollbar-gutter="auto"');
    expect(html).toContain("--cui-card-padding-block");
    expect(html).toContain("[&amp;&gt;*]:shrink-0");
    expect(html).toContain("Card 25");
  });
});
