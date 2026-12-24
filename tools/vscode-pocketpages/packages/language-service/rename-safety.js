"use strict";

const ts = require("typescript");
const { skipExpressionWrappers } = require("../language-core/static-require");

// Names that parse as identifiers but break or change the meaning of a script when declared.
const UNSAFE_BINDING_NAMES = new Set([
  "arguments", "await", "eval", "implements", "interface", "let", "package", "private",
  "protected", "public", "static", "undefined", "yield",
]);

function getNewNameError(newName) {
  const name = String(newName || "");
  const token = ts.stringToToken(name);
  const isReserved = token >= ts.SyntaxKind.FirstReservedWord && token <= ts.SyntaxKind.LastReservedWord;
  if (isReserved || UNSAFE_BINDING_NAMES.has(name)) {
    return `"${name}" is a reserved name.`;
  }
  return ts.isIdentifierText(name, ts.ScriptTarget.Latest, ts.LanguageVariant.Standard)
    ? null
    : `Invalid identifier name "${name}".`;
}

function getNameText(node) {
  return node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : null;
}

function getNameRange(node, sourceFile) {
  const quote = ts.isStringLiteralLike(node) ? 1 : 0;
  return { start: node.getStart(sourceFile) + quote, end: node.getEnd() - quote };
}

function isAssignment(node) {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}

function getUnwrappedParent(node) {
  let child = node;
  while (skipExpressionWrappers(child.parent) !== child.parent) {
    child = child.parent;
  }
  return { child, parent: child.parent };
}

/** Returns the name node read by `target.name` or `target["name"]`. */
function getAccessNameNode(node) {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name;
  }
  return ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
    ? node.argumentExpression
    : null;
}

/**
 * Finds every place in a CommonJS module that spells an exported key.
 * localStart is the position of a same-named local value that is renamed together with the key.
 * hasUnknownUse tells that the module reads the key from itself in a way that can't be traced.
 */
function collectExportKeys(sourceText, memberName) {
  const sourceFile = ts.createSourceFile("module.js", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const ranges = [];
  let localStart = null;
  let hasUnknownUse = false;
  let isSelfPassed = false;

  const isExportsObject = (node) => {
    const target = skipExpressionWrappers(node);
    return (
      (ts.isIdentifier(target) && target.text === "exports") ||
      (ts.isPropertyAccessExpression(target) &&
        ts.isIdentifier(target.expression) &&
        target.expression.text === "module" &&
        target.name.text === "exports")
    );
  };
  /** Tells what `this` refers to: the exported object, another object, or something unknown. */
  const getThisOwner = (node) => {
    let owner = node.parent;
    while (!ts.isSourceFile(owner) && !ts.isClassLike(owner) && (!ts.isFunctionLike(owner) || ts.isArrowFunction(owner))) {
      owner = owner.parent;
    }
    if (ts.isClassLike(owner) || ts.isClassLike(owner.parent || owner)) {
      return "other";
    }
    let holder = owner.parent;
    if (ts.isFunctionExpression(owner)) {
      const { child, parent } = getUnwrappedParent(owner);
      if (isAssignment(parent) && parent.right === child) {
        const target = skipExpressionWrappers(parent.left);
        return getAccessNameNode(target) && isExportsObject(target.expression) ? "exports" : "unknown";
      }
      holder = ts.isPropertyAssignment(parent) ? parent.parent : null;
    }
    if (!holder || !ts.isObjectLiteralExpression(holder)) {
      return "unknown";
    }
    const { child, parent } = getUnwrappedParent(holder);
    return isAssignment(parent) && parent.right === child && isExportsObject(parent.left) ? "exports" : "other";
  };
  /** Checks a use of the exported object that isn't a plain `object.name` access. */
  const checkSelfUse = (node, isUnknownObject) => {
    const { child, parent } = getUnwrappedParent(node);
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === child) {
      const name = getAccessNameNode(parent);
      if (isUnknownObject ? name && getNameText(name) === memberName : !name) {
        hasUnknownUse = true;
      }
      return;
    }
    if (!isAssignment(parent) || parent.left !== child) {
      isSelfPassed = true;
    }
  };
  const rememberLocal = (value) => {
    const target = skipExpressionWrappers(value);
    if (ts.isIdentifier(target) && target.text === memberName) {
      localStart = target.getStart(sourceFile);
    }
  };

  const visit = (node) => {
    if (isAssignment(node) && isExportsObject(node.left)) {
      const value = skipExpressionWrappers(node.right);
      for (const property of ts.isObjectLiteralExpression(value) ? value.properties : []) {
        if (!property.name || getNameText(property.name) !== memberName) {
          continue;
        }
        ranges.push(getNameRange(property.name, sourceFile));
        if (ts.isShorthandPropertyAssignment(property)) {
          rememberLocal(property.name);
        } else if (ts.isPropertyAssignment(property)) {
          rememberLocal(property.initializer);
        }
      }
    }

    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      const owner = getThisOwner(node);
      if (owner !== "other") {
        checkSelfUse(node, owner === "unknown");
      }
    } else if (isExportsObject(node) && node.parent.name !== node && !ts.isParenthesizedExpression(node)) {
      checkSelfUse(node, false);
    }

    const accessName = getAccessNameNode(node);
    const target = accessName && skipExpressionWrappers(node.expression);
    const isSelfAccess =
      target &&
      (isExportsObject(target) || (target.kind === ts.SyntaxKind.ThisKeyword && getThisOwner(target) === "exports"));
    if (isSelfAccess && getNameText(accessName) === memberName) {
      ranges.push(getNameRange(accessName, sourceFile));
      if (isAssignment(node.parent) && node.parent.left === node) {
        rememberLocal(node.parent.right);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (isSelfPassed) {
    const known = new Set(ranges.map((range) => range.start));
    hasUnknownUse = hasUnknownUse || collectMemberReads(sourceText, memberName).some((range) => !known.has(range.start));
  }
  return { ranges, localStart, hasUnknownUse };
}

function isAssignmentPattern(objectLiteral) {
  let node = objectLiteral;
  while (
    ts.isObjectLiteralExpression(node.parent) ||
    ts.isArrayLiteralExpression(node.parent) ||
    ts.isParenthesizedExpression(node.parent) ||
    (ts.isPropertyAssignment(node.parent) && node.parent.initializer === node)
  ) {
    node = node.parent;
  }
  return isAssignment(node.parent) && node.parent.left === node;
}

/** Finds member reads by name, whatever object they are read from. */
function collectMemberReads(sourceText, memberName) {
  const sourceFile = ts.createSourceFile("reads.js", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const ranges = [];
  const visit = (node) => {
    let nameNode = getAccessNameNode(node);
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.dotDotDotToken) {
      nameNode = node.propertyName || node.name;
    } else if (
      (ts.isShorthandPropertyAssignment(node) || ts.isPropertyAssignment(node)) &&
      isAssignmentPattern(node.parent)
    ) {
      nameNode = node.name;
    }
    if (nameNode && getNameText(nameNode) === memberName) {
      ranges.push(getNameRange(nameNode, sourceFile));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return ranges;
}

/** Tells whether an identifier names a variable rather than a property, label or tag. */
function isVariableName(node) {
  const { parent } = node;
  if (parent.name === node) {
    return (
      ts.isShorthandPropertyAssignment(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassLike(parent)
    );
  }
  return parent.propertyName !== node && parent.label !== node;
}

function readBindings(sourceText, names) {
  const fileName = "/rename-check.js";
  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const program = ts.createProgram(
    [fileName],
    { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest, types: [] },
    {
      fileExists: (name) => name === fileName,
      getCanonicalFileName: (name) => name,
      getCurrentDirectory: () => "/",
      getDefaultLibFileName: () => "lib.d.ts",
      getNewLine: () => "\n",
      getSourceFile: (name) => (name === fileName ? sourceFile : undefined),
      readFile: () => undefined,
      useCaseSensitiveFileNames: () => true,
      writeFile: () => {},
    }
  );
  const checker = program.getTypeChecker();
  const bindings = new Map();
  let duplicateKeys = 0;

  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const keys = node.properties.map((property) => getNameText(property.name)).filter((name) => names.has(name));
      duplicateKeys += keys.length - new Set(keys).size;
    }
    if (ts.isIdentifier(node) && names.has(node.text) && isVariableName(node)) {
      const isDeclarationName = node.parent.name === node && !ts.isShorthandPropertyAssignment(node.parent);
      const symbol = isDeclarationName
        ? node.parent.symbol
        : checker.resolveName(node.text, node, ts.SymbolFlags.Value, false);
      bindings.set(
        node.getStart(sourceFile),
        ((symbol && symbol.declarations) || []).map((declaration) =>
          (ts.getNameOfDeclaration(declaration) || declaration).getStart(sourceFile)
        )
      );
    }
    // JSDoc is not part of forEachChild, but `typeof name` in it refers to a variable.
    for (const comment of node.jsDoc || []) {
      visitTypeQueries(comment);
    }
    ts.forEachChild(node, visit);
  };
  const visitTypeQueries = (node) => {
    if (ts.isTypeQueryNode(node)) {
      visit(node);
      return;
    }
    ts.forEachChild(node, visitTypeQueries);
  };
  visit(sourceFile);
  return {
    bindings,
    duplicateKeys,
    errorCount: sourceFile.parseDiagnostics.length + sourceFile.bindDiagnostics.length,
  };
}

/**
 * Checks that every variable name still points to the same declaration after the edits.
 * Edits must be sorted by start and use positions of the original text.
 */
function changesVariableBindings(beforeText, afterText, edits, oldName, newName) {
  const names = new Set([oldName, newName]);
  const before = readBindings(beforeText, names);
  const after = readBindings(afterText, names);
  if (after.errorCount > before.errorCount || after.duplicateKeys > before.duplicateKeys) {
    return true;
  }

  const toAfterPosition = (position) => {
    let shift = 0;
    for (const edit of edits) {
      if (edit.start > position) {
        break;
      }
      if (edit.start === position) {
        // `{ name }` can expand to `{ name: value }`, where the variable is the part after the colon.
        const separator = edit.newText.indexOf(": ");
        return position + shift + (separator < 0 ? 0 : separator + 2);
      }
      shift += edit.newText.length - (edit.end - edit.start);
    }
    return position + shift;
  };

  for (const [position, declarations] of before.bindings) {
    const current = after.bindings.get(toAfterPosition(position));
    if (!current || current.join() !== declarations.map(toAfterPosition).join()) {
      return true;
    }
  }
  return false;
}

module.exports = {
  changesVariableBindings,
  collectExportKeys,
  collectMemberReads,
  getNewNameError,
};
