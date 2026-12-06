import fs from "node:fs";
import path from "node:path";
import * as ts from "typescript";
import { walkFiles } from "./lib/fs-walk.ts";

const ROOT = path.resolve(import.meta.dir, "..");
const FORBIDDEN_DIRECT_IMPORT_RE =
  /from\s+["'](?:@solar-icons\/react|lucide-react|@phosphor-icons\/react|pixelarticons)(?:\/[^"']*)?["']/;

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function parseStringArrayConst(sourceText: string, fileName: string, varName: string): string[] | null {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found: string[] | null = null;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === varName && node.initializer) {
      const expr = unwrapExpression(node.initializer);
      if (ts.isArrayLiteralExpression(expr)) {
        found = expr.elements
          .filter(
            (el): el is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
              ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el),
          )
          .map((el) => el.text);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function parseObjectKeysConst(sourceText: string, fileName: string, varName: string): string[] | null {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found: string[] | null = null;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === varName && node.initializer) {
      const expr = unwrapExpression(node.initializer);
      if (ts.isObjectLiteralExpression(expr)) {
        const keys: string[] = [];
        for (const prop of expr.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          if (ts.isStringLiteral(prop.name) || ts.isIdentifier(prop.name)) {
            keys.push(prop.name.text);
          }
        }
        found = keys;
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function parseStringRecordConst(
  sourceText: string,
  fileName: string,
  varName: string,
): Record<string, string> | null {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found: Record<string, string> | null = null;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === varName && node.initializer) {
      const expr = unwrapExpression(node.initializer);
      if (ts.isObjectLiteralExpression(expr)) {
        const out: Record<string, string> = {};
        for (const prop of expr.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          if (
            (ts.isStringLiteral(prop.name) || ts.isIdentifier(prop.name)) &&
            ts.isStringLiteral(prop.initializer)
          ) {
            out[prop.name.text] = prop.initializer.text;
          }
        }
        found = out;
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function readOptionalFile(fullPath: string): string | null {
  return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : null;
}

export interface IconAuditResult {
  readonly errors: readonly string[];
  readonly packCount: number;
  readonly iconCount: number;
}

export function auditIcons(repoRoot: string): IconAuditResult {
  const errors: string[] = [];

  const catalogText = readOptionalFile(path.join(repoRoot, "packages/ui/src/icons/catalog.ts"));
  const metaText = readOptionalFile(path.join(repoRoot, "packages/ui/src/icons/icon-packs-meta.ts"));
  const skinIdsText = readOptionalFile(path.join(repoRoot, "packages/ui/src/control-ui/skin-ids.ts"));

  if (!catalogText || !metaText || !skinIdsText) {
    errors.push("Missing canonical icon catalog, icon-packs-meta.ts, or skin-ids.ts.");
    return { errors, packCount: 0, iconCount: 0 };
  }

  const iconNames = parseStringArrayConst(catalogText, "catalog.ts", "INKADE_ICON_NAMES") ?? [];
  const packIds = parseStringArrayConst(metaText, "icon-packs-meta.ts", "INKADE_ICON_PACK_IDS") ?? [];
  const skinIds = parseStringArrayConst(skinIdsText, "skin-ids.ts", "INKADE_SKIN_IDS") ?? [];
  const skinDefaultPacks = parseStringRecordConst(
    metaText,
    "icon-packs-meta.ts",
    "SKIN_DEFAULT_ICON_PACKS",
  );

  if (iconNames.length === 0) {
    errors.push("INKADE_ICON_NAMES is empty or unparseable.");
  }
  if (packIds.length === 0) {
    errors.push("INKADE_ICON_PACK_IDS is empty or unparseable.");
  }

  // 1. Catalog uniqueness and sortedness
  const seenNames = new Set<string>();
  for (let i = 0; i < iconNames.length; i++) {
    const name = iconNames[i]!;
    if (seenNames.has(name)) {
      errors.push(`Duplicate semantic icon key in INKADE_ICON_NAMES: "${name}"`);
    }
    seenNames.add(name);
    if (i > 0 && iconNames[i - 1]!.localeCompare(name) > 0) {
      errors.push(`INKADE_ICON_NAMES is not sorted around "${iconNames[i - 1]}" -> "${name}"`);
    }
  }

  // 2. Verify every pack file maps 100% of INKADE_ICON_NAMES with zero extras/omissions
  for (const packId of packIds) {
    const packRel = `packages/ui/src/icons/packs/${packId}.ts`;
    const packText = readOptionalFile(path.join(repoRoot, packRel));
    if (!packText) {
      errors.push(`Missing icon pack file: ${packRel}`);
      continue;
    }
    const keys = parseObjectKeysConst(packText, `${packId}.ts`, "ICONS");
    if (!keys) {
      errors.push(`Could not parse ICONS object in ${packRel}`);
      continue;
    }
    const keySet = new Set(keys);
    for (const name of iconNames) {
      if (!keySet.has(name)) {
        errors.push(`Icon pack "${packId}" is missing semantic key "${name}"`);
      }
    }
    for (const key of keySet) {
      if (!seenNames.has(key)) {
        errors.push(`Icon pack "${packId}" contains unknown key "${key}" not in INKADE_ICON_NAMES`);
      }
    }
  }

  // 3. Verify every skin maps to a valid pack in SKIN_DEFAULT_ICON_PACKS
  const packIdSet = new Set(packIds);
  if (!skinDefaultPacks) {
    errors.push("Could not parse SKIN_DEFAULT_ICON_PACKS in icon-packs-meta.ts");
  } else {
    for (const skinId of skinIds) {
      const mapped = skinDefaultPacks[skinId];
      if (!mapped || !packIdSet.has(mapped)) {
        errors.push(`Skin "${skinId}" maps to invalid default icon pack "${String(mapped)}"`);
      }
    }
  }

  // 4. Guard static entrypoints (@inkade/ui/icons & context.tsx) from eagerly importing lazy packs
  const staticEntryFiles = [
    "packages/ui/src/icons/index.ts",
    "packages/ui/src/icons/context.tsx",
    "packages/ui/src/icons/semantic-icons.ts",
  ];
  for (const relPath of staticEntryFiles) {
    const content = readOptionalFile(path.join(repoRoot, relPath));
    if (!content) {
      errors.push(`Missing icon entrypoint: ${relPath}`);
      continue;
    }
    if (/\.\/packs\/(?:solar-duotone|lucide|phosphor|pixel)\b/.test(content)) {
      errors.push(
        `${relPath} must not statically import lazy icon packs (breaks Clipper/initial-bundle isolation)`,
      );
    }
  }

  // 5. Verify zero raw third-party icon library imports outside packs/** and apps/mobile/**
  for (const rootRel of ["packages", "apps"]) {
    const absRoot = path.join(repoRoot, rootRel);
    if (!fs.existsSync(absRoot)) continue;
    const files = walkFiles(absRoot, {
      rootDir: repoRoot,
      extensions: [".ts", ".tsx"],
      relativePaths: true,
    });
    for (const rel of files) {
      if (
        rel.startsWith("packages/ui/src/icons/packs/") ||
        rel.startsWith("apps/mobile/")
      ) {
        continue;
      }
      const txt = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      if (FORBIDDEN_DIRECT_IMPORT_RE.test(txt)) {
        errors.push(
          `Direct third-party icon import forbidden in ${rel}; import from "@inkade/ui/icons" instead.`,
        );
      }
    }
  }

  return {
    errors,
    packCount: packIds.length,
    iconCount: iconNames.length,
  };
}

if (import.meta.main) {
  const result = auditIcons(ROOT);
  if (result.errors.length > 0) {
    console.error(`[check:icons] FAILED with ${result.errors.length} error(s):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `[check:icons] passed: ${result.packCount} packs x ${result.iconCount} semantic icons verified (100% key-symmetric, zero direct imports).`,
  );
}
