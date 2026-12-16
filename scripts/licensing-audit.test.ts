import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { auditLicenses } from "./check-licenses.ts";

const tempDirs: string[] = [];

function write(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function seedAuditRepo(root: string): void {
  write(
    root,
    "apps/desktop/src-tauri/Cargo.lock",
    [
      'version = 4',
      '[[package]]',
      'name = "cssparser"',
      'version = "0.38.0"',
      '[[package]]',
      'name = "selectors"',
      'version = "0.41.0"',
      '[[package]]',
      'name = "icu_normalizer"',
      'version = "2.4.0"',
      '[[package]]',
      'name = "serde"',
      'version = "1.0.0"',
    ].join("\n"),
  );
  write(
    root,
    "packaging/cargo-licenses.json",
    JSON.stringify({
      packages: {
        "cssparser@0.38.0": "MPL-2.0",
        "selectors@0.41.0": "MPL-2.0",
        "icu_normalizer@2.4.0": "Unicode-3.0",
        "serde@1.0.0": "MIT OR Apache-2.0",
      },
    }),
  );
  write(
    root,
    "packages/ui/src/vendor/skins/sketch/excalifont.css",
    "/* license: This Font Software is licensed under the SIL Open Font License, Version 1.1. */\n",
  );
  write(
    root,
    "packages/ui/src/vendor/skins/retro-system-font.css",
    "/* Pixelated MS Sans Serif from XP.css and 98.css. Permission is hereby granted, free of charge. */\n",
  );
  write(
    root,
    "THIRD-PARTY-NOTICES.md",
    "Lucide Phosphor Pixelarticons Excalifont XP.css 98.css MPL-2.0 Unicode-3.0 OFL-1.1\n",
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("check:licenses Cargo.lock and vendored asset audit (P1-09)", () => {
  test("accepts the 5-crate MPL approval pattern, Unicode-3.0, vendored OFL/MIT headers, and notices", () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-license-audit-"));
    tempDirs.push(root);
    seedAuditRepo(root);
    const result = auditLicenses(root);
    expect(result.violations).toEqual([]);
    expect(result.verifiedCargoPackages.get("cssparser@0.38.0")).toBe("MPL-2.0");
    expect(result.verifiedCargoPackages.get("icu_normalizer@2.4.0")).toBe("Unicode-3.0");
    expect(result.verifiedVendoredAssets).toContain("THIRD-PARTY-NOTICES.md");
  });

  test("rejects unapproved MPL Cargo crates, missing manifest entries, and missing vendored notices", () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-license-audit-bad-"));
    tempDirs.push(root);
    seedAuditRepo(root);
    write(
      root,
      "apps/desktop/src-tauri/Cargo.lock",
      [
        'version = 4',
        '[[package]]',
        'name = "unapproved-mpl-crate"',
        'version = "1.0.0"',
        '[[package]]',
        'name = "missing-entry"',
        'version = "2.0.0"',
      ].join("\n"),
    );
    write(
      root,
      "packaging/cargo-licenses.json",
      JSON.stringify({
        packages: {
          "unapproved-mpl-crate@1.0.0": "MPL-2.0",
        },
      }),
    );
    write(
      root,
      "packages/ui/src/vendor/skins/sketch/excalifont.css",
      "/* missing license header */\n",
    );
    write(root, "THIRD-PARTY-NOTICES.md", "Incomplete notice\n");

    const result = auditLicenses(root);
    const reasons = result.violations.map((v) => `${v.id}: ${v.reason}`).join("\n");
    expect(reasons).toContain("[cargo] unapproved-mpl-crate@1.0.0");
    expect(reasons).toContain("[cargo] missing-entry@2.0.0");
    expect(reasons).toContain("Excalifont (SIL OFL-1.1)");
    expect(reasons).toContain("Third-party notices missing required attributions");
  });
});
