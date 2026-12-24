"use strict";

const ts = require("typescript");

const APP_TYPE_NAMES = new Set(["PocketBase", "pocketbase.PocketBase", "core.App"]);

function isEmptyType(node) {
  return (
    node.kind === ts.SyntaxKind.UndefinedKeyword ||
    (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword)
  );
}

/** Tells whether a type node names the PocketBase app, directly or through a known alias. */
function isAppTypeNode(node, isAppName) {
  if (
    ts.isParenthesizedTypeNode(node) ||
    ts.isJSDocNullableType(node) ||
    ts.isJSDocNonNullableType(node) ||
    ts.isJSDocOptionalType(node)
  ) {
    return isAppTypeNode(node.type, isAppName);
  }
  if (ts.isUnionTypeNode(node)) {
    const types = node.types.filter((type) => !isEmptyType(type));
    return types.length > 0 && types.every((type) => isAppTypeNode(type, isAppName));
  }
  if (ts.isTypeQueryNode(node)) {
    return node.exprName.getText() === "$app";
  }
  return ts.isTypeReferenceNode(node) && isAppName(node.typeName.getText());
}

/** Finds aliases such as `types.BooklogApp` that stand for the PocketBase app. */
function collectAppTypeAliases(typesText) {
  const sourceFile = ts.createSourceFile("types.d.ts", String(typesText || ""), ts.ScriptTarget.Latest, true);
  const declarations = [];
  const visit = (node, namespaces) => {
    if (ts.isModuleDeclaration(node)) {
      const nested = [...namespaces, node.name.text];
      ts.forEachChild(node, (child) => visit(child, nested));
    } else if (ts.isTypeAliasDeclaration(node)) {
      declarations.push({ node, namespaces });
    } else if (ts.isSourceFile(node) || ts.isModuleBlock(node)) {
      ts.forEachChild(node, (child) => visit(child, namespaces));
    }
  };
  visit(sourceFile, []);

  const aliases = new Set();
  let previousSize = -1;
  // An alias can refer to another alias that is declared later.
  while (aliases.size !== previousSize) {
    previousSize = aliases.size;
    for (const { node, namespaces } of declarations) {
      const isAppName = (name) =>
        APP_TYPE_NAMES.has(name) ||
        namespaces.some((_, index) => aliases.has([...namespaces.slice(0, index + 1), name].join("."))) ||
        aliases.has(name);
      if (isAppTypeNode(node.type, isAppName)) {
        aliases.add([...namespaces, node.name.text].join("."));
      }
    }
  }
  return aliases;
}

/** Tells whether JSDoc types a function parameter as the PocketBase app. */
function isAppParameter(parameter, appTypeAliases) {
  const type = ts.isParameter(parameter) && ts.isIdentifier(parameter.name) ? ts.getJSDocType(parameter) : null;
  return !!type && isAppTypeNode(type, (name) => APP_TYPE_NAMES.has(name) || appTypeAliases.has(name));
}

module.exports = { collectAppTypeAliases, isAppParameter };
