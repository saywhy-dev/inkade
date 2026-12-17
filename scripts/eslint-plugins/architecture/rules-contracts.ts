import type {
  AstNodeLike,
  EslintRuleContext,
  EslintRuleModule,
} from "./ast-utils.ts";
import {
  getContextFilename,
  isTestFilePath,
  normalizePath,
} from "./ast-utils.ts";

const ZOD_MODULE = "zod";
/**
 * Linear routes live in `routes/v1/**`, but the `/api/v1` mount file itself registers routes
 * (`POST /embed/command`), so top-level registration files are covered too.
 */
const ROUTE_SOURCE_RE = /(?:^|\/)apps\/server\/src\/routes\/(?:v1\/.*|api-v1)\.[cm]?tsx?$/;
const TRUSTED_SCHEMA_SOURCE_RE = /^(?:@inkade\/core(?:\/|$))|(?:^|\/)http-io(?:\.[cm]?ts)?$/;
const NON_SCHEMA_PARSE_RECEIVERS = new Set([
  "JSON",
  "Date",
  "Number",
  "URL",
  "Array",
  "BigInt",
  "Boolean",
  "Object",
  "String",
  "Math",
]);
/** Every documented Zod schema factory: inline construction is a contract-SSOT bypass. */
const ZOD_SCHEMA_FACTORIES = new Set([
  "object",
  "strictObject",
  "looseObject",
  "enum",
  "nativeEnum",
  "union",
  "discriminatedUnion",
  "intersection",
  "preprocess",
  "string",
  "number",
  "boolean",
  "array",
  "record",
  "tuple",
  "literal",
  "custom",
  "any",
  "unknown",
  "date",
  "bigint",
  "file",
  "stringbool",
]);

const REQUEST_DTO_NAME_RE = /(?:Input|Query|Filter|Params|Body|Payload|Request|Patch)$/;
/** Only files that genuinely carry browser multipart upload wrappers may declare binary DTOs. */
const MULTIPART_RESOURCE_FILE_RE = /(?:ingest-pdf|documents|attachments|import-hub|audio-ingest)\.[cm]?tsx?$/;
const MULTIPART_TYPE_NAMES = new Set([
  "Blob",
  "File",
  "Uint8Array",
  "ArrayBuffer",
  "FormData",
]);
const BETTER_AUTH_INPUT_NAMES = new Set([
  "AuthEmailSignInInput",
  "AuthEmailSignUpInput",
]);
const TRANSPORT_OPTION_PARAM_NAMES = new Set(["options", "opts", "requestOptions", "init"]);
/** Request-control knobs that are transport plumbing, not a hand-written request DTO. */
const TRANSPORT_OPTION_KEYS = new Set([
  "signal",
  "idempotencyKey",
  "headers",
  "timeoutMs",
  "retries",
  "expectedVersion",
  "limit",
  "offset",
  "hard",
  "arrayFormat",
  "ifNoneMatch",
  "cursor",
]);
const MAX_INLINE_OVERRIDE_PROPERTIES = 4;

interface PropertyChain {
  readonly root: string;
  readonly props: readonly string[];
}

interface RouteSchemaBindings {
  readonly zodBindings: Set<string>;
  readonly zodNamedImportBindings: Map<string, string>;
  readonly trustedSchemaBindings: Set<string>;
}

function isObjectNode(value: unknown): value is AstNodeLike {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}

function getMemberChain(node: AstNodeLike | null | undefined): PropertyChain | null {
  let curr = node;
  const props: string[] = [];
  while (curr?.type === "MemberExpression") {
    if (curr.computed) return null;
    const prop = curr.property as AstNodeLike | undefined;
    if (prop?.type !== "Identifier" || typeof prop.name !== "string") return null;
    props.unshift(prop.name);
    curr = curr.object as AstNodeLike | undefined;
  }
  if (curr?.type === "Identifier" && typeof curr.name === "string") {
    return { root: curr.name, props };
  }
  return null;
}

function getImportLocalName(specifier: AstNodeLike): string {
  const local = specifier.local as AstNodeLike | undefined;
  return local?.type === "Identifier" && typeof local.name === "string" ? local.name : "";
}

function getImportedName(specifier: AstNodeLike): string {
  const imported = specifier.imported as AstNodeLike | undefined;
  if (imported?.type === "Identifier" && typeof imported.name === "string") return imported.name;
  if (imported?.type === "Literal" && typeof imported.value === "string") return imported.value;
  return "";
}

function isTypeOnlyImport(node: AstNodeLike): boolean {
  return node.importKind === "type";
}

function isTypeOnlySpecifier(specifier: AstNodeLike): boolean {
  return specifier.importKind === "type";
}

function includesAnyTypeReference(node: AstNodeLike | null | undefined, names: ReadonlySet<string>): boolean {
  if (!node) return false;
  if (node.type === "TSTypeReference") {
    const typeName = node.typeName as AstNodeLike | undefined;
    if (
      typeName?.type === "Identifier" &&
      typeof typeName.name === "string" &&
      names.has(typeName.name)
    ) {
      return true;
    }
  }
  for (const key of Object.keys(node)) {
    if (key === "parent") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isObjectNode(item) && includesAnyTypeReference(item, names)) return true;
      }
    } else if (isObjectNode(value) && includesAnyTypeReference(value, names)) {
      return true;
    }
  }
  return false;
}

function isMultipartUploadWrapper(node: AstNodeLike): boolean {
  return includesAnyTypeReference(node, MULTIPART_TYPE_NAMES);
}

/** Unwraps parentheses down to a `TSTypeLiteral`, or `null` for every other type node. */
function unwrapTypeLiteral(node: AstNodeLike | null | undefined): AstNodeLike | null {
  if (!node) return null;
  if (node.type === "TSTypeLiteral") return node;
  if (node.type === "TSParenthesizedType") {
    return unwrapTypeLiteral(node.typeAnnotation as AstNodeLike | undefined);
  }
  return null;
}

function isObjectTypeLiteral(node: AstNodeLike | null | undefined): boolean {
  return unwrapTypeLiteral(node) !== null;
}

function getTypeLiteralMembers(literal: AstNodeLike): readonly AstNodeLike[] {
  return (literal.members as readonly AstNodeLike[] | undefined) ?? [];
}

function countTypeLiteralProperties(literal: AstNodeLike): number {
  let count = 0;
  for (const member of getTypeLiteralMembers(literal)) {
    if (member.type === "TSPropertySignature") count += 1;
  }
  return count;
}

function hasTypeLiteralIndexSignature(node: AstNodeLike | null | undefined): boolean {
  const literal = unwrapTypeLiteral(node);
  if (!literal) return false;
  return getTypeLiteralMembers(literal).some((member) => member.type === "TSIndexSignature");
}

/**
 * An intersection may only widen a core contract with a handful of scalar overrides. A whole
 * hand-written DTO disguised as `CoreContract & { ... }` (or an index-signature escape hatch such
 * as `{ readonly [key: string]: unknown }`) is still a hand-written request DTO.
 */
function intersectionDisguisesHandWrittenDto(node: AstNodeLike): boolean {
  const members = (node.types as readonly AstNodeLike[] | undefined) ?? [];
  for (const member of members) {
    if (hasTypeLiteralIndexSignature(member)) return true;
    const literal = unwrapTypeLiteral(member);
    if (literal && countTypeLiteralProperties(literal) > MAX_INLINE_OVERRIDE_PROPERTIES) {
      return true;
    }
  }
  return false;
}

function isHandWrittenRequestDtoType(node: AstNodeLike | null | undefined): boolean {
  if (!node) return false;
  if (isObjectTypeLiteral(node)) return true;
  return node.type === "TSIntersectionType" && intersectionDisguisesHandWrittenDto(node);
}

function unwrapParamNode(node: AstNodeLike | null | undefined): AstNodeLike | null | undefined {
  if (node?.type === "AssignmentPattern") return node.left as AstNodeLike | undefined;
  if (node?.type === "RestElement") return node.argument as AstNodeLike | undefined;
  return node;
}

function getTypeLiteralPropertyName(member: AstNodeLike): string | null {
  if (member.type !== "TSPropertySignature") return null;
  const key = member.key as AstNodeLike | undefined;
  if (key?.type === "Identifier" && typeof key.name === "string") return key.name;
  if (key?.type === "Literal" && typeof key.value === "string") return key.value;
  return null;
}

function isTransportOptionsLiteral(literal: AstNodeLike): boolean {
  for (const member of getTypeLiteralMembers(literal)) {
    const name = getTypeLiteralPropertyName(member);
    if (name === null || !TRANSPORT_OPTION_KEYS.has(name)) return false;
  }
  return true;
}

/**
 * Any inline object parameter is a hand-written request DTO, except `options`-style parameters
 * that only carry transport knobs (`signal`, `idempotencyKey`, ...).
 */
function isInlineRequestParam(param: AstNodeLike): boolean {
  const target = unwrapParamNode(param);
  if (target?.type !== "Identifier") return false;
  const typeAnnotation = target.typeAnnotation as AstNodeLike | undefined;
  if (typeAnnotation?.type !== "TSTypeAnnotation") return false;
  const literal = unwrapTypeLiteral(typeAnnotation.typeAnnotation as AstNodeLike | undefined);
  if (!literal) return false;
  const name = typeof target.name === "string" ? target.name : "";
  if (TRANSPORT_OPTION_PARAM_NAMES.has(name) && isTransportOptionsLiteral(literal)) return false;
  return true;
}

function checkInlineRequestParams(
  context: EslintRuleContext,
  fnNode: AstNodeLike,
): void {
  const params = (fnNode.params as readonly AstNodeLike[] | undefined) ?? [];
  for (const param of params) {
    if (!isInlineRequestParam(param)) continue;
    const unwrapped = unwrapParamNode(param);
    const name = unwrapped?.type === "Identifier" && typeof unwrapped.name === "string" ? unwrapped.name : "";
    context.report({
      node: param,
      messageId: "inlineRequestParam",
      data: { name },
    });
  }
}

function isExportedFunctionDeclaration(node: AstNodeLike): boolean {
  const parent = node.parent;
  return parent?.type === "ExportNamedDeclaration" || parent?.type === "ExportDefaultDeclaration";
}

function isExportedVariableDeclarator(node: AstNodeLike): boolean {
  const declaration = node.parent;
  if (declaration?.type !== "VariableDeclaration") return false;
  const exportNode = declaration.parent;
  return exportNode?.type === "ExportNamedDeclaration";
}

function isFunctionNode(node: AstNodeLike | null | undefined): boolean {
  return node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression";
}

function getDeclaredTypeName(declaration: AstNodeLike): string | null {
  const id = declaration.id as AstNodeLike | undefined;
  return id?.type === "Identifier" && typeof id.name === "string" ? id.name : null;
}

function getModuleSourceValue(stmt: AstNodeLike): string | null {
  const source = stmt.source as AstNodeLike | undefined;
  return source?.type === "Literal" && typeof source.value === "string" ? source.value : null;
}

function isZodModuleLiteral(node: AstNodeLike | null | undefined): boolean {
  return node?.type === "Literal" && node.value === ZOD_MODULE;
}

function collectSchemaBindings(stmt: AstNodeLike, bindings: RouteSchemaBindings): void {
  const sourceValue = getModuleSourceValue(stmt);
  if (sourceValue === null) return;
  const isZod = sourceValue === ZOD_MODULE;
  if (!isZod && !TRUSTED_SCHEMA_SOURCE_RE.test(sourceValue)) return;
  const specifiers = (stmt.specifiers as readonly AstNodeLike[] | undefined) ?? [];
  for (const specifier of specifiers) {
    if (isTypeOnlyImport(stmt) || isTypeOnlySpecifier(specifier)) continue;
    const localName = getImportLocalName(specifier);
    if (localName === "") continue;
    if (!isZod) {
      bindings.trustedSchemaBindings.add(localName);
      continue;
    }
    bindings.zodBindings.add(localName);
    if (specifier.type !== "ImportSpecifier") continue;
    const importedName = getImportedName(specifier);
    if (importedName !== "") bindings.zodNamedImportBindings.set(localName, importedName);
  }
}

function isZodBindingName(name: string, zodBindings: ReadonlySet<string>): boolean {
  return name === "z" || zodBindings.has(name);
}

function isDisallowedZodFactoryCall(
  chain: PropertyChain | null,
  zodBindings: ReadonlySet<string>,
): boolean {
  if (!chain) return false;
  if (!isZodBindingName(chain.root, zodBindings)) return false;
  const first = chain.props[0];
  if (typeof first !== "string") return false;
  if (first === "coerce") return chain.props.length >= 2;
  return chain.props.length === 1 && ZOD_SCHEMA_FACTORIES.has(first);
}

function isGlobalNonSchemaReceiver(chain: PropertyChain): boolean {
  return (
    (chain.root === "globalThis" || chain.root === "window") &&
    chain.props.length === 1 &&
    typeof chain.props[0] === "string" &&
    NON_SCHEMA_PARSE_RECEIVERS.has(chain.props[0])
  );
}

function isDisallowedParseReceiver(
  receiver: AstNodeLike,
  zodBindings: ReadonlySet<string>,
  trustedSchemaBindings: ReadonlySet<string>,
): boolean {
  if (receiver.type === "Identifier" && typeof receiver.name === "string") {
    if (NON_SCHEMA_PARSE_RECEIVERS.has(receiver.name)) return false;
    if (isZodBindingName(receiver.name, zodBindings)) return true;
    return !trustedSchemaBindings.has(receiver.name);
  }

  const receiverChain = getMemberChain(receiver);
  if (!receiverChain) {
    // Inline chained schema (e.g. `z.object({...}).safeParse(...)`) is never a trusted binding.
    return true;
  }
  if (isGlobalNonSchemaReceiver(receiverChain)) return false;
  if (isZodBindingName(receiverChain.root, zodBindings)) return true;
  if (trustedSchemaBindings.has(receiverChain.root)) return false;
  return !NON_SCHEMA_PARSE_RECEIVERS.has(receiverChain.root);
}

function isZodRequireCall(node: AstNodeLike): boolean {
  const callee = node.callee as AstNodeLike | undefined;
  if (callee?.type !== "Identifier" || callee.name !== "require") return false;
  const args = (node.arguments as readonly AstNodeLike[] | undefined) ?? [];
  return isZodModuleLiteral(args[0]);
}

export const contractRules: Record<string, EslintRuleModule> = {
  "no-inline-route-zod-schema": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow importing zod or building/invoking inline Zod request schemas inside apps/server/src/routes/api-v1.ts and apps/server/src/routes/v1/**.",
      },
      schema: [],
      messages: {
        inlineRouteZodImport:
          'Do not import "zod" (static, dynamic import(), or require()) in apps/server/src/routes/**: move request schemas to @inkade/core/validators and validate via validateContractParam / validateContractQuery / validateContractJson.',
        inlineRouteZodSchema:
          'Do not build or invoke inline Zod request schemas in apps/server/src/routes/**: move the schema to @inkade/core/validators and validate via validateContractParam / validateContractQuery / validateContractJson.',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!ROUTE_SOURCE_RE.test(normalized) || isTestFilePath(normalized)) return {};

      const bindings: RouteSchemaBindings = {
        zodBindings: new Set<string>(),
        zodNamedImportBindings: new Map<string, string>(),
        trustedSchemaBindings: new Set<string>(),
      };

      const reportZodImport = (node: AstNodeLike): void => {
        context.report({ node, messageId: "inlineRouteZodImport" });
      };

      const reportZodSchema = (node: AstNodeLike): void => {
        context.report({ node, messageId: "inlineRouteZodSchema" });
      };

      const isNamedSchemaFactory = (name: string): boolean => {
        const importedName = bindings.zodNamedImportBindings.get(name);
        return importedName !== undefined && ZOD_SCHEMA_FACTORIES.has(importedName);
      };

      const checkParseReceiver = (
        node: AstNodeLike,
        receiver: AstNodeLike | undefined,
        propertyName: string,
      ): void => {
        if (propertyName !== "parse" && propertyName !== "safeParse") return;
        if (!receiver) return;
        if (isDisallowedParseReceiver(receiver, bindings.zodBindings, bindings.trustedSchemaBindings)) {
          reportZodSchema(node);
        }
      };

      return {
        Program(node: AstNodeLike) {
          const body = (node.body as readonly AstNodeLike[] | undefined) ?? [];
          for (const stmt of body) {
            if (stmt.type !== "ImportDeclaration") continue;
            if (getModuleSourceValue(stmt) === ZOD_MODULE && !isTypeOnlyImport(stmt)) {
              reportZodImport(stmt);
            }
            collectSchemaBindings(stmt, bindings);
          }
        },

        ImportExpression(node: AstNodeLike) {
          if (isZodModuleLiteral(node.source as AstNodeLike | undefined)) {
            reportZodImport(node);
          }
        },

        CallExpression(node: AstNodeLike) {
          const callee = node.callee as AstNodeLike | undefined;
          if (!callee) return;

          if (isZodRequireCall(node)) {
            reportZodImport(node);
            return;
          }

          if (callee.type === "Identifier") {
            if (typeof callee.name === "string" && isNamedSchemaFactory(callee.name)) {
              reportZodSchema(node);
            }
            return;
          }

          if (callee.type !== "MemberExpression" || callee.computed) return;
          const property = callee.property as AstNodeLike | undefined;
          if (property?.type !== "Identifier" || typeof property.name !== "string") return;

          if (isDisallowedZodFactoryCall(getMemberChain(callee), bindings.zodBindings)) {
            reportZodSchema(node);
            return;
          }

          checkParseReceiver(node, callee.object as AstNodeLike | undefined, property.name);
        },
      };
    },
  },

  "no-sdk-handwritten-request-dto": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow hand-written exported SDK request DTOs (*Input/*Query/*Filter/*Params/*Body/*Payload/*Request/*Patch) and inline request object parameters in packages/sdk/src/resources/** and packages/sdk/src/query-keys.ts.",
      },
      schema: [],
      messages: {
        handwrittenRequestDto:
          'Hand-written SDK request DTO "{{name}}" is forbidden; define the request contract in @inkade/core/contracts and re-export/alias it from the SDK (client-only multipart upload wrappers may remain documented).',
        inlineRequestParam:
          'Inline request object parameter "{{name}}" is forbidden in the SDK; reference a contract type from @inkade/core/contracts instead of declaring an inline TSTypeLiteral.',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      const inResources = /(?:^|\/)packages\/sdk\/src\/resources\/.*\.[cm]?tsx?$/.test(normalized);
      const inQueryKeys = /(?:^|\/)packages\/sdk\/src\/query-keys\.[cm]?tsx?$/.test(normalized);
      if ((!inResources && !inQueryKeys) || isTestFilePath(normalized)) return {};

      const isBootstrapFile = /(?:^|\/)packages\/sdk\/src\/resources\/bootstrap\.[cm]?tsx?$/.test(
        normalized,
      );
      const isMultipartFile = MULTIPART_RESOURCE_FILE_RE.test(normalized);

      const isExemptDeclaration = (declaration: AstNodeLike, name: string): boolean => {
        if (isMultipartFile && isMultipartUploadWrapper(declaration)) return true;
        return isBootstrapFile && BETTER_AUTH_INPUT_NAMES.has(name);
      };

      const reportExportedTypeIfNeeded = (declaration: AstNodeLike): void => {
        const isInterface = declaration.type === "TSInterfaceDeclaration";
        if (!isInterface && declaration.type !== "TSTypeAliasDeclaration") return;
        const name = getDeclaredTypeName(declaration);
        if (name === null || !REQUEST_DTO_NAME_RE.test(name)) return;
        const isAlias = declaration.type === "TSTypeAliasDeclaration";
        if (isAlias && !isHandWrittenRequestDtoType(declaration.typeAnnotation as AstNodeLike | undefined)) {
          // Pure aliases and utility mapped types (e.g. `z.input<...>`,
          // `ClientQueryInput<...>`, `CoreFooInput`) are the canonical exemption.
          return;
        }
        if (isExemptDeclaration(declaration, name)) return;
        context.report({
          node: declaration,
          messageId: "handwrittenRequestDto",
          data: { name },
        });
      };

      const checkExportedObjectCallables = (declaration: AstNodeLike): void => {
        if (declaration.type !== "VariableDeclaration") return;
        const declarators = (declaration.declarations as readonly AstNodeLike[] | undefined) ?? [];
        for (const declarator of declarators) {
          const init = declarator.init as AstNodeLike | undefined;
          if (init?.type !== "ObjectExpression") continue;
          const properties = (init.properties as readonly AstNodeLike[] | undefined) ?? [];
          for (const property of properties) {
            if (property.type !== "Property") continue;
            const value = property.value as AstNodeLike | undefined;
            if (isFunctionNode(value) && value) {
              checkInlineRequestParams(context, value);
            }
          }
        }
      };

      return {
        Program(node: AstNodeLike) {
          const body = (node.body as readonly AstNodeLike[] | undefined) ?? [];
          for (const stmt of body) {
            if (stmt.type !== "ExportNamedDeclaration" && stmt.type !== "ExportDefaultDeclaration") {
              continue;
            }
            const declaration = stmt.declaration as AstNodeLike | undefined;
            if (!declaration) continue;
            reportExportedTypeIfNeeded(declaration);
            checkExportedObjectCallables(declaration);
          }
        },

        TSMethodSignature(node: AstNodeLike) {
          checkInlineRequestParams(context, node);
        },

        FunctionDeclaration(node: AstNodeLike) {
          if (!isExportedFunctionDeclaration(node)) return;
          checkInlineRequestParams(context, node);
        },

        VariableDeclarator(node: AstNodeLike) {
          if (!isExportedVariableDeclarator(node)) return;
          const init = node.init as AstNodeLike | undefined;
          if (isFunctionNode(init) && init) {
            checkInlineRequestParams(context, init);
          }
        },
      };
    },
  },
};
