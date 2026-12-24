"use strict";

const ts = require("typescript");

const APP_TYPE_NAMES = new Set(["PocketBase", "pocketbase.PocketBase", "core.App"]);
const RECORD_TYPE_NAMES = new Set(["Record", "core.Record"]);

function isEmptyType(node) {
  return (
    node.kind === ts.SyntaxKind.UndefinedKeyword ||
    (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword)
  );
}

/** Tells whether a type node names a matching type, directly or through a known alias. */
function isNamedTypeNode(node, isTypeName) {
  if (
    ts.isParenthesizedTypeNode(node) ||
    ts.isJSDocNullableType(node) ||
    ts.isJSDocNonNullableType(node) ||
    ts.isJSDocOptionalType(node)
  ) {
    return isNamedTypeNode(node.type, isTypeName);
  }
  if (ts.isUnionTypeNode(node)) {
    const types = node.types.filter((type) => !isEmptyType(type));
    return types.length > 0 && types.every((type) => isNamedTypeNode(type, isTypeName));
  }
  if (ts.isTypeQueryNode(node)) {
    return isTypeName(`typeof ${node.exprName.getText()}`);
  }
  // `Record<string, any>` is the TypeScript utility type, not a PocketBase record.
  return ts.isTypeReferenceNode(node) && !node.typeArguments && isTypeName(node.typeName.getText());
}

/** Tells whether an interface such as `types.PocketBaseRecord` reads fields through `get(name: string)`. */
function isRecordInterface(node) {
  return (
    node.name.text.endsWith("Record") &&
    node.members.some(
      (member) =>
        ts.isMethodSignature(member) &&
        member.name.getText() === "get" &&
        member.parameters.length === 1 &&
        !!member.parameters[0].type &&
        member.parameters[0].type.kind === ts.SyntaxKind.StringKeyword
    )
  );
}

/** Finds names in types.d.ts, such as `types.BooklogApp`, that stand for the PocketBase app or a record. */
function collectPocketBaseTypeNames(typesText) {
  const sourceFile = ts.createSourceFile("types.d.ts", String(typesText || ""), ts.ScriptTarget.Latest, true);
  const declarations = [];
  const visit = (node, namespaces) => {
    if (ts.isModuleDeclaration(node)) {
      const nested = [...namespaces, node.name.text];
      ts.forEachChild(node, (child) => visit(child, nested));
    } else if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) {
      declarations.push({ node, namespaces });
    } else if (ts.isSourceFile(node) || ts.isModuleBlock(node)) {
      ts.forEachChild(node, (child) => visit(child, namespaces));
    }
  };
  visit(sourceFile, []);

  const collect = (baseNames, matchesInterface) => {
    const names = new Set(baseNames);
    let previousSize = -1;
    // An alias can refer to another alias that is declared later.
    while (names.size !== previousSize) {
      previousSize = names.size;
      for (const { node, namespaces } of declarations) {
        const isTypeName = (name) =>
          names.has(name) ||
          namespaces.some((_, index) => names.has([...namespaces.slice(0, index + 1), name].join(".")));
        const matches = ts.isTypeAliasDeclaration(node)
          ? isNamedTypeNode(node.type, isTypeName)
          : matchesInterface(node, isTypeName);
        if (matches) {
          names.add([...namespaces, node.name.text].join("."));
        }
      }
    }
    return names;
  };

  return {
    app: collect([...APP_TYPE_NAMES, "typeof $app"], () => false),
    record: collect(
      RECORD_TYPE_NAMES,
      (node, isTypeName) =>
        isRecordInterface(node) ||
        (node.heritageClauses || []).some((clause) =>
          clause.types.some((type) => !type.typeArguments && isTypeName(type.expression.getText()))
        )
    ),
  };
}

/** Tells whether JSDoc gives a function parameter one of the named types. */
function isParameterOfType(parameter, typeNames) {
  const type = ts.isParameter(parameter) && ts.isIdentifier(parameter.name) ? ts.getJSDocType(parameter) : null;
  return !!type && isNamedTypeNode(type, (name) => typeNames.has(name));
}

/** Tells whether a parameter is the transaction app of a `runInTransaction()` callback. */
function isTransactionAppParameter(parameter) {
  const call = parameter.parent.parent;
  return (
    parameter.parent.parameters[0] === parameter &&
    ts.isCallExpression(call) &&
    call.arguments[0] === parameter.parent &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === "runInTransaction"
  );
}

/** Returns the source identifier of a simple const alias. */
function getConstAliasSource(node) {
  if (!ts.isVariableDeclaration(node) || !ts.isVariableDeclarationList(node.parent) ||
      !(node.parent.flags & ts.NodeFlags.Const) || !ts.isIdentifier(node.name)) {
    return null;
  }
  return node.initializer && ts.isIdentifier(node.initializer) ? node.initializer : null;
}

/** Collects method calls on names that may hold the PocketBase app. The caller confirms the receiver. */
function collectAppMethodCalls(sourceFile, appTypeNames) {
  const receiverNames = new Set(["$app"]);
  const calls = [];
  const visit = (node) => {
    const source = getConstAliasSource(node);
    if (source && receiverNames.has(source.text)) {
      receiverNames.add(node.name.text);
    }
    if (
      ts.isParameter(node) &&
      ts.isIdentifier(node.name) &&
      (isTransactionAppParameter(node) || isParameterOfType(node, appTypeNames))
    ) {
      receiverNames.add(node.name.text);
    }
    if (
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.name.text
    ) {
      const { expression: receiver, name } = node.expression;
      calls.push({
        receiverExpression: receiver.text,
        receiverStart: receiver.getStart(sourceFile),
        receiverEnd: receiver.end,
        value: name.text,
        start: name.getStart(sourceFile),
        end: name.end,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return calls.filter((call) => receiverNames.has(call.receiverExpression));
}

module.exports = {
  collectAppMethodCalls,
  getConstAliasSource,
  collectPocketBaseTypeNames,
  isParameterOfType,
  isTransactionAppParameter,
};
