import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { walkBundleFiles } from "../mobile-editor-bundle-contract.ts";
import { verifyPackagedMobileEditorBundle } from "../mobile-editor-package.ts";
import { syncWebDistDirectory } from "../sync-web-dist.ts";
import { verifyMobileEditorBundle } from "../verify-mobile-editor-bundle.ts";

const LEAN_INDEX_HTML = [
  "<!doctype html>",
  "<html>",
  "  <head><title>Inkade Mobile Editor</title></head>",
  "  <body>",
  '    <div id="root"></div>',
  '    <script src="./mobile-editor-init.js"></script>',
  '    <script type="module" src="./assets/mobile-editor-abc123.js"></script>',
  "  </body>",
  "</html>",
].join("\n");

const createdDirs: string[] = [];

function makeFixtureDir(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `inkade-mobile-parity-${name}-`));
  createdDirs.push(dir);
  return dir;
}

function writeFixtureFile(root: string, relativePath: string, contents: string): void {
  const full = join(root, relativePath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, contents, "utf8");
}

function createLeanBundle(name: string): string {
  const dir = makeFixtureDir(name);
  writeFixtureFile(dir, "index.html", LEAN_INDEX_HTML);
  writeFixtureFile(dir, "mobile-editor-init.js", 'document.documentElement.dataset.mobileEditor="true";\n');
  writeFixtureFile(
    dir,
    "assets/mobile-editor-abc123.js",
    'import "./runtime-def456.js";\nconsole.log("lean canvas");\n',
  );
  writeFixtureFile(dir, "assets/runtime-def456.js", "export const runtime = true;\n");
  writeFixtureFile(dir, "assets/vendor-mermaid-111.js", "export default {};\n");
  writeFixtureFile(dir, "assets/vendor-katex-222.js", "export default {};\n");
  writeFixtureFile(dir, "assets/locale-zh-cn-333.js", "export default {};\n");
  writeFixtureFile(dir, "assets/locale-en-us-444.js", "export default {};\n");
  return dir;
}

interface ZipFixtureEntry {
  readonly path: string;
  readonly contents: string;
  readonly method?: 0 | 8;
}

/** Minimal ZIP writer (store/deflate) so package tests do not depend on an external zip binary. */
function createZip(entries: readonly ZipFixtureEntry[]): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.path, "utf8");
    const raw = Buffer.from(entry.contents, "utf8");
    const method = entry.method ?? 0;
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    localChunks.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const central = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localChunks, central, eocd]);
}

async function zipEntriesFromDirectory(
  dir: string,
  prefix: string,
): Promise<readonly ZipFixtureEntry[]> {
  const entries: ZipFixtureEntry[] = [];
  for (const entry of walkBundleFiles(dir)) {
    entries.push({
      path: `${prefix}${entry.path}`,
      contents: await Bun.file(join(dir, entry.path)).text(),
    });
  }
  return entries;
}

function writeZip(path: string, entries: readonly ZipFixtureEntry[]): void {
  writeFileSync(path, createZip(entries));
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("mobile-editor dual-directory SHA-256 verification", () => {
  function syncedFixture(name: string): { sourceDir: string; assetsDir: string } {
    const sourceDir = createLeanBundle(`${name}-source`);
    const assetsDir = join(makeFixtureDir(`${name}-assets`), "web-dist");
    syncWebDistDirectory({ sourceDir, targetDir: assetsDir });
    return { sourceDir, assetsDir };
  }

  function verify(sourceDir: string, assetsDir: string) {
    return verifyMobileEditorBundle({
      dirs: [
        { label: "source", dir: sourceDir },
        { label: "assets", dir: assetsDir },
      ],
    });
  }

  test("passes after a clean build + sync with identical relative paths and hashes", () => {
    const { sourceDir, assetsDir } = syncedFixture("clean");
    const verification = verify(sourceDir, assetsDir);

    expect(verification.errors).toEqual([]);
    expect(verification.parity?.passed).toBe(true);
    expect(verification.parity?.checkedFiles).toBe(8);
    expect(verification.parity?.expectedDigest).toBe(verification.parity?.actualDigest);
  });

  test("fails when one synced file is deleted", () => {
    const { sourceDir, assetsDir } = syncedFixture("deleted");
    rmSync(join(assetsDir, "assets/mobile-editor-abc123.js"));

    const verification = verify(sourceDir, assetsDir);
    expect(verification.errors.join("\n")).toContain("is missing assets/mobile-editor-abc123.js");
    expect(verification.parity?.passed).toBe(false);
  });

  test("fails when one synced file is changed by a single byte", () => {
    const { sourceDir, assetsDir } = syncedFixture("tampered");
    writeFixtureFile(assetsDir, "assets/mobile-editor-abc123.js", "console.log('lean canvaX');\n");

    const verification = verify(sourceDir, assetsDir);
    expect(verification.errors.join("\n")).toContain("sha256=");
    expect(verification.errors.join("\n")).toContain("assets/mobile-editor-abc123.js");
    expect(verification.parity?.passed).toBe(false);
  });

  test("fails when a stale extra file is left in the synced directory", () => {
    const { sourceDir, assetsDir } = syncedFixture("stale");
    writeFixtureFile(assetsDir, "assets/old-stale-chunk.js", "console.log('stale');\n");

    const verification = verify(sourceDir, assetsDir);
    expect(verification.errors.join("\n")).toContain(
      "has unexpected stale file assets/old-stale-chunk.js",
    );
    expect(verification.parity?.passed).toBe(false);
  });

  test("fails before sync when the packaged assets directory is missing", () => {
    const sourceDir = createLeanBundle("missing-assets-source");
    const assetsDir = join(makeFixtureDir("missing-assets-target"), "web-dist");

    const verification = verify(sourceDir, assetsDir);
    expect(verification.errors.join("\n")).toContain("Missing mobile-editor bundle directory");
    expect(verification.parity?.passed).toBe(false);
  });
});

describe("mobile-editor packaged APK/IPA reverse verification", () => {
  test("passes for a ZIP with assets/web-dist entries and deflate compression", async () => {
    const sourceDir = createLeanBundle("zip-source");
    const entries = (await zipEntriesFromDirectory(sourceDir, "assets/web-dist/")).map((entry) => ({
      ...entry,
      method: 8 as const,
    }));
    const zipPath = join(makeFixtureDir("zip-package"), "app-release.apk");
    writeZip(zipPath, entries);

    const audit = verifyPackagedMobileEditorBundle({ packagePath: zipPath, baselineDir: sourceDir });
    expect(audit.errors).toEqual([]);
    expect(audit.prefix).toBe("assets/web-dist/");
    expect(audit.checkedFiles).toBe(8);
  });

  test("fails when a packaged file is changed by one byte", async () => {
    const sourceDir = createLeanBundle("zip-tamper-source");
    const entries = (await zipEntriesFromDirectory(sourceDir, "assets/web-dist/")).map((entry) =>
      entry.path.endsWith("mobile-editor-abc123.js")
        ? { ...entry, contents: "console.log('lean canvaX');\n" }
        : entry,
    );
    const zipPath = join(makeFixtureDir("zip-tamper-package"), "app-release.apk");
    writeZip(zipPath, entries);

    const audit = verifyPackagedMobileEditorBundle({ packagePath: zipPath, baselineDir: sourceDir });
    expect(audit.errors.join("\n")).toContain("sha256=");
    expect(audit.parity?.passed).toBe(false);
  });

  test("fails when a packaged file is missing", async () => {
    const sourceDir = createLeanBundle("zip-missing-source");
    const entries = (await zipEntriesFromDirectory(sourceDir, "assets/web-dist/")).filter(
      (entry) => !entry.path.endsWith("mobile-editor-init.js"),
    );
    const zipPath = join(makeFixtureDir("zip-missing-package"), "app-release.apk");
    writeZip(zipPath, entries);

    const audit = verifyPackagedMobileEditorBundle({ packagePath: zipPath, baselineDir: sourceDir });
    expect(audit.errors.join("\n")).toContain("is missing mobile-editor-init.js");
    expect(audit.parity?.passed).toBe(false);
  });

  test("fails when a packaged file is an extra stale entry", async () => {
    const sourceDir = createLeanBundle("zip-stale-source");
    const entries = [
      ...(await zipEntriesFromDirectory(sourceDir, "assets/web-dist/")),
      { path: "assets/web-dist/assets/old-stale-chunk.js", contents: "stale\n" },
    ];
    const zipPath = join(makeFixtureDir("zip-stale-package"), "app-release.apk");
    writeZip(zipPath, entries);

    const audit = verifyPackagedMobileEditorBundle({ packagePath: zipPath, baselineDir: sourceDir });
    expect(audit.errors.join("\n")).toContain("unexpected stale file assets/old-stale-chunk.js");
    expect(audit.parity?.passed).toBe(false);
  });

  test("reverse-verifies an iOS .app directory at web-dist/", () => {
    const sourceDir = createLeanBundle("ios-source");
    const appDir = makeFixtureDir("ios-app");
    const packagedDir = join(appDir, "web-dist");
    syncWebDistDirectory({ sourceDir, targetDir: packagedDir });

    const passing = verifyPackagedMobileEditorBundle({
      packagePath: appDir,
      baselineDir: sourceDir,
    });
    expect(passing.errors).toEqual([]);
    expect(passing.prefix).toBe("web-dist");

    rmSync(join(packagedDir, "index.html"));
    const failing = verifyPackagedMobileEditorBundle({
      packagePath: appDir,
      baselineDir: sourceDir,
    });
    expect(failing.errors.join("\n")).toContain("is missing index.html");
  });
});
