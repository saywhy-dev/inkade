import ts from "typescript";
import {
  collectStaticStringArrayElements,
  extractArrayElementStringLiteralType,
  extractDeclaredLiteralTypeInfo,
  extractSetElementStringLiteralType,
  isExcludedDomainLiteralFile,
  isInsideLiteralSetDefinition,
  isMapLikeType,
  isNonDomainNarrowOverlap,
  isReleaseProbeFile,
  isSqlSchemaExemptFile,
  isStringLikeType,
  isWideDomainFieldContext,
  resolveConstStringBinding,
  resolveEligibleDomainLiterals,
  unwrapTsExpr,
} from "../../lib/domain-literal-analysis.ts";
import {
  getDomainLiteralCatalog,
  resolveCanonicalLiteralSet,
  resolveSubsetCatalogMatches,
} from "../../lib/domain-literal-catalog.ts";
import {
  analyzeDomainLiteralWrite,
  analyzeDomainTypeUnion,
  isTypeUnionExemptFile,
  isWriteSiteExemptFile,
} from "../../lib/domain-literal-extended.ts";
import { matchesOpenStringRegistry } from "../../lib/domain-literal-open-strings.ts";
import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import { getContextFilename, normalizePath } from "./ast-utils.ts";

interface ParserServicesLike {
  readonly program?: ts.Program | null | undefined;
  readonly esTreeNodeToTSNodeMap?:
    | { get(key: object): ts.Node | undefined }
    | undefined;
}

interface TypeAwareRuleContext extends EslintRuleContext {
  readonly parserServices?: ParserServicesLike | undefined;
  readonly sourceCode?: EslintRuleContext["sourceCode"] & {
    readonly parserServices?: ParserServicesLike | undefined;
  };
}

function getParserServices(context: TypeAwareRuleContext): {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly nodeMap: { get(key: object): ts.Node | undefined };
} | null {
  const services = context.sourceCode?.parserServices ?? context.parserServices;
  if (!services?.program || !services.esTreeNodeToTSNodeMap) return null;
  return {
    program: services.program,
    checker: services.program.getTypeChecker(),
    nodeMap: services.esTreeNodeToTSNodeMap,
  };
}

function getEnclosingDeclName(node: ts.Node): string | null {
  let current: ts.Node | undefined = node;
  while (current) {
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) {
      return current.name.text;
    }
    if (ts.isFunctionDeclaration(current) && current.name) {
      return current.name.text;
    }
    current = current.parent;
  }
  return null;
}

function formatSubsetList(values: readonly string[]): string {
  const preview = values.slice(0, 4).map((v) => `"${v}"`).join(", ");
  return values.length > 4 ? `${preview}, ...` : preview;
}

export const domainLiteralRules: Record<string, EslintRuleModule> = {
  "no-domain-literal": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow raw string literals for closed @inkade/core domain enums, unregistered wide-string domain field comparisons, single-step const literal aliasing, and duplicate handwritten domain subsets.",
      },
      schema: [],
      messages: {
        domainLiteral:
          'Use {{setName}}.byKey.{{memberKey}} instead of raw domain literal "{{literal}}".',
        domainLiteralAmbiguous:
          'Raw domain literal "{{literal}}" matches multiple canonical sets ({{candidates}}). Use the matching LiteralSet.byKey.* constant.',
        openDomainLiteral:
          'Domain field "{{symbol}}" has wide/unknown type when compared against "{{literal}}" (matches {{candidates}}). Narrow its type or register it in scripts/lib/domain-literal-open-strings.ts.',
        duplicateDomainSubset:
          'Do not hand-write duplicate domain literal subset [{{values}}]. Reuse {{candidates}} or defineLiteralSubset(...) from @inkade/core.',
      },
    },
    create(rawContext: EslintRuleContext) {
      const context = rawContext;
      const filename = normalizePath(getContextFilename(context));
      if (isExcludedDomainLiteralFile(filename) || isSqlSchemaExemptFile(filename)) {
        return {};
      }
      const services = getParserServices(context);
      if (!services) return {};

      const catalog = getDomainLiteralCatalog();
      const { checker, nodeMap } = services;
      const isProbeFile = isReleaseProbeFile(filename);

      const getSourceFile = (tsNode: ts.Node): ts.SourceFile => tsNode.getSourceFile();

      const reportPeerComparison = (
        reportEstreeNode: unknown,
        lit: string,
        peerExpr: ts.Expression,
        wholeTsNode: ts.Node,
      ): void => {
        if (isInsideLiteralSetDefinition(wholeTsNode)) return;
        const valueEntries = catalog.valueToEntries.get(lit);
        if (!valueEntries || valueEntries.length === 0) return;

        const unwrappedPeer = unwrapTsExpr(peerExpr);
        if (ts.isTypeOfExpression(unwrappedPeer)) return;

        const sf = getSourceFile(wholeTsNode);
        const peerText = unwrappedPeer.getText(sf).trim();
        if (matchesOpenStringRegistry(filename, peerText, lit)) return;

        const info = extractDeclaredLiteralTypeInfo(unwrappedPeer, checker);

        const eligibleLiterals = resolveEligibleDomainLiterals(
          info,
          lit,
          (value) => catalog.valueToEntries.has(value),
        );
        if (eligibleLiterals) {
          const match = resolveCanonicalLiteralSet(catalog, eligibleLiterals, lit, info.typeAliasName);
          if (match.status === "unique") {
            if (isNonDomainNarrowOverlap(unwrappedPeer, eligibleLiterals.length, match.isExact)) {
              return;
            }
            context.report({
              node: reportEstreeNode,
              messageId: "domainLiteral",
              data: {
                setName: match.entry.exportName,
                memberKey: match.key,
                literal: lit,
              },
            });
            return;
          }
          if (match.status === "ambiguous") {
            if (isNonDomainNarrowOverlap(unwrappedPeer, eligibleLiterals.length, false)) {
              return;
            }
            context.report({
              node: reportEstreeNode,
              messageId: "domainLiteralAmbiguous",
              data: {
                literal: lit,
                candidates: match.candidates.map((c) => c.exportName).join(", "),
              },
            });
            return;
          }
          return;
        }

        if (!isProbeFile && isWideDomainFieldContext(unwrappedPeer, sf, info)) {
          const rootCandidates = [
            ...new Set(valueEntries.map((entry) => entry.rootCanonicalName)),
          ].sort();
          context.report({
            node: reportEstreeNode,
            messageId: "openDomainLiteral",
            data: {
              symbol: peerText,
              literal: lit,
              candidates: rootCandidates.slice(0, 4).join(", "),
            },
          });
        }
      };

      const checkSubsetArray = (
        reportEstreeNode: unknown,
        tsNode: ts.Node,
        elements: readonly ts.Expression[],
      ): void => {
        if (isInsideLiteralSetDefinition(tsNode)) return;
        const values = collectStaticStringArrayElements(elements);
        if (!values) return;
        const matches = resolveSubsetCatalogMatches(catalog, values);
        if (matches.length === 0) return;

        const enclosingName = getEnclosingDeclName(tsNode);
        if (enclosingName && matchesOpenStringRegistry(filename, enclosingName)) {
          return;
        }

        context.report({
          node: reportEstreeNode,
          messageId: "duplicateDomainSubset",
          data: {
            values: formatSubsetList(values),
            candidates: matches.map((m) => m.exportName).join(", "),
          },
        });
      };

      const checkMembershipCall = (
        estreeNode: AstNodeLike,
        tsCall: ts.CallExpression,
      ): void => {
        const callee = unwrapTsExpr(tsCall.expression);
        if (!ts.isPropertyAccessExpression(callee)) return;
        const firstArg = tsCall.arguments[0];
        if (!firstArg) return;
        const methodName = callee.name.text;
        const receiver = unwrapTsExpr(callee.expression);
        const arg0 = unwrapTsExpr(firstArg);
        const estreeArgs = estreeNode.arguments as readonly AstNodeLike[] | undefined;
        const estreeCallee = estreeNode.callee as AstNodeLike | undefined;
        const reportArg = estreeArgs?.[0] ?? estreeNode;

        if (methodName === "enum" && ts.isIdentifier(receiver) && receiver.text === "z") {
          if (ts.isArrayLiteralExpression(arg0)) {
            checkSubsetArray(reportArg, tsCall, arg0.elements);
          }
          return;
        }

        if (methodName === "includes") {
          if (ts.isArrayLiteralExpression(receiver)) {
            const reportRecv = (estreeCallee?.object as AstNodeLike | undefined) ?? estreeNode;
            checkSubsetArray(reportRecv, receiver, receiver.elements);
            return;
          }
          const recvType = checker.getTypeAtLocation(receiver);
          if (isStringLikeType(recvType, checker)) return;
          const lit = resolveConstStringBinding(arg0, checker);
          if (lit === null || !catalog.valueToEntries.has(lit)) return;
          const elemInfo = extractArrayElementStringLiteralType(recvType, checker);
          const eligibleLiterals = elemInfo
            ? resolveEligibleDomainLiterals(elemInfo, lit, (value) => catalog.valueToEntries.has(value))
            : null;
          if (!elemInfo || !eligibleLiterals) return;
          const match = resolveCanonicalLiteralSet(catalog, eligibleLiterals, lit, elemInfo.typeAliasName);
          if (match.status === "unique") {
            context.report({
              node: reportArg,
              messageId: "domainLiteral",
              data: { setName: match.entry.exportName, memberKey: match.key, literal: lit },
            });
          } else if (match.status === "ambiguous") {
            context.report({
              node: reportArg,
              messageId: "domainLiteralAmbiguous",
              data: { literal: lit, candidates: match.candidates.map((c) => c.exportName).join(", ") },
            });
          }
          return;
        }

        if (methodName === "has") {
          const recvType = checker.getTypeAtLocation(receiver);
          if (isMapLikeType(recvType, checker)) return;
          const lit = resolveConstStringBinding(arg0, checker);
          if (lit === null || !catalog.valueToEntries.has(lit)) return;
          const elemInfo = extractSetElementStringLiteralType(recvType, checker);
          const eligibleLiterals = elemInfo
            ? resolveEligibleDomainLiterals(elemInfo, lit, (value) => catalog.valueToEntries.has(value))
            : null;
          if (!elemInfo || !eligibleLiterals) return;
          const match = resolveCanonicalLiteralSet(catalog, eligibleLiterals, lit, elemInfo.typeAliasName);
          if (match.status === "unique") {
            context.report({
              node: reportArg,
              messageId: "domainLiteral",
              data: { setName: match.entry.exportName, memberKey: match.key, literal: lit },
            });
          } else if (match.status === "ambiguous") {
            context.report({
              node: reportArg,
              messageId: "domainLiteralAmbiguous",
              data: { literal: lit, candidates: match.candidates.map((c) => c.exportName).join(", ") },
            });
          }
        }
      };

      return {
        BinaryExpression(node: AstNodeLike) {
          const tsNode = nodeMap.get(node);
          if (!tsNode || !ts.isBinaryExpression(tsNode)) return;
          const op = tsNode.operatorToken.kind;
          if (
            op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
            op !== ts.SyntaxKind.ExclamationEqualsEqualsToken &&
            op !== ts.SyntaxKind.EqualsEqualsToken &&
            op !== ts.SyntaxKind.ExclamationEqualsToken
          ) {
            return;
          }
          const left = unwrapTsExpr(tsNode.left);
          const right = unwrapTsExpr(tsNode.right);
          const leftLit = resolveConstStringBinding(left, checker);
          const rightLit = resolveConstStringBinding(right, checker);
          if (rightLit !== null && leftLit === null) {
            reportPeerComparison(node.right ?? node, rightLit, left, tsNode);
          } else if (leftLit !== null && rightLit === null) {
            reportPeerComparison(node.left ?? node, leftLit, right, tsNode);
          }
        },
        SwitchStatement(node: AstNodeLike) {
          const tsNode = nodeMap.get(node);
          if (!tsNode || !ts.isSwitchStatement(tsNode)) return;
          const disc = unwrapTsExpr(tsNode.expression);
          const estreeCases = Array.isArray(node.cases) ? (node.cases as readonly AstNodeLike[]) : [];
          for (let idx = 0; idx < tsNode.caseBlock.clauses.length; idx += 1) {
            const clause = tsNode.caseBlock.clauses[idx];
            if (!clause || !ts.isCaseClause(clause)) continue;
            const lit = resolveConstStringBinding(clause.expression, checker);
            if (lit === null) continue;
            const reportTarget = estreeCases[idx]?.test ?? node;
            reportPeerComparison(reportTarget, lit, disc, clause);
          }
        },
        CallExpression(node: AstNodeLike) {
          const tsNode = nodeMap.get(node);
          if (!tsNode || !ts.isCallExpression(tsNode)) return;
          checkMembershipCall(node, tsNode);
        },
        NewExpression(node: AstNodeLike) {
          const tsNode = nodeMap.get(node);
          if (!tsNode || !ts.isNewExpression(tsNode)) return;
          const expr = unwrapTsExpr(tsNode.expression);
          if (!ts.isIdentifier(expr) || expr.text !== "Set") return;
          const arg0 = tsNode.arguments?.[0] ? unwrapTsExpr(tsNode.arguments[0]) : null;
          if (!arg0 || !ts.isArrayLiteralExpression(arg0)) return;
          const estreeArgs = node.arguments as readonly AstNodeLike[] | undefined;
          checkSubsetArray(estreeArgs?.[0] ?? node, tsNode, arg0.elements);
        },
        VariableDeclarator(node: AstNodeLike) {
          const tsNode = nodeMap.get(node);
          if (!tsNode || !ts.isVariableDeclaration(tsNode) || !tsNode.initializer) return;
          const init = unwrapTsExpr(tsNode.initializer);
          if (!ts.isArrayLiteralExpression(init)) return;
          checkSubsetArray(node.init ?? node, tsNode, init.elements);
        },
      };
    },
  },

  "no-domain-type-union": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow handwritten type-position string-literal unions that duplicate, subset, or narrowly extend a canonical @inkade/core LiteralSet.",
      },
      schema: [],
      messages: {
        exactTypeUnion:
          'Do not hand-write exact domain union [{{values}}]. Reuse {{canonicalType}} from {{setName}}.',
        subsetTypeUnion:
          'Do not hand-write subset union [{{values}}] of {{setName}}. Use defineLiteralSubset(...) or Extract<{{canonicalType}}, ...>.',
        supersetTypeUnion:
          'Do not hand-write superset union [{{values}}] over {{setName}}. Compose {{canonicalType}} with explicit sentinel member(s).',
      },
    },
    create(rawContext: EslintRuleContext) {
      const context = rawContext;
      const filename = normalizePath(getContextFilename(context));
      if (isTypeUnionExemptFile(filename)) return {};
      const services = getParserServices(context);
      if (!services) return {};
      const catalog = getDomainLiteralCatalog();
      const { nodeMap } = services;

      return {
        TSUnionType(node: AstNodeLike) {
          const tsNode = nodeMap.get(node);
          if (!tsNode || !ts.isUnionTypeNode(tsNode)) return;
          const result = analyzeDomainTypeUnion(tsNode, catalog, filename);
          if (!result || result.status !== "violation") return;
          const messageIdByKind = {
            exact: "exactTypeUnion",
            subset: "subsetTypeUnion",
            superset: "supersetTypeUnion",
          } as const;
          const messageId = messageIdByKind[result.kind];
          context.report({
            node,
            messageId,
            data: {
              values: formatSubsetList(result.literals),
              setName: result.setName,
              canonicalType: result.canonicalType,
            },
          });
        },
      };
    },
  },

  "no-domain-literal-write": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow raw string literals in v1 6-kind typed domain write sites (property assignments, returns, assignments, variable initializers, parameter defaults, JSX attributes).",
      },
      schema: [],
      messages: {
        domainLiteralWrite:
          'Use {{setName}}.byKey.{{memberKey}} instead of raw domain literal "{{literal}}" in {{siteKind}}.',
      },
    },
    create(rawContext: EslintRuleContext) {
      const context = rawContext;
      const filename = normalizePath(getContextFilename(context));
      if (isWriteSiteExemptFile(filename)) return {};
      const services = getParserServices(context);
      if (!services) return {};
      const catalog = getDomainLiteralCatalog();
      const { checker, nodeMap } = services;

      const checkWriteLiteral = (node: AstNodeLike): void => {
        const tsNode = nodeMap.get(node);
        if (
          !tsNode ||
          (!ts.isStringLiteral(tsNode) && !ts.isNoSubstitutionTemplateLiteral(tsNode))
        ) {
          return;
        }
        const hit = analyzeDomainLiteralWrite(tsNode, checker, catalog, filename);
        if (!hit) return;
        context.report({
          node,
          messageId: "domainLiteralWrite",
          data: {
            setName: hit.setName,
            memberKey: hit.memberKey,
            literal: hit.literal,
            siteKind: hit.kind,
          },
        });
      };

      return {
        Literal(node: AstNodeLike) {
          if (typeof node.value !== "string") return;
          checkWriteLiteral(node);
        },
        TemplateLiteral(node: AstNodeLike) {
          const expressions = node.expressions;
          if (Array.isArray(expressions) && expressions.length > 0) return;
          checkWriteLiteral(node);
        },
      };
    },
  },
};
