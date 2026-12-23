"use strict";

const ts = require("typescript");
const { buildTemplateVirtualText } = require("../language-core/ejs-template");

const FILE_NAME = "/pocketpages-extract-partial.js";

/** Binds one script so that every identifier can be traced to its declaration. */
function createBoundScript(text) {
  const sourceFile = ts.createSourceFile(FILE_NAME, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const host = {
    fileExists: (name) => name === FILE_NAME,
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => "/",
    getDefaultLibFileName: () => "lib.d.ts",
    getNewLine: () => "\n",
    getSourceFile: (name) => (name === FILE_NAME ? sourceFile : undefined),
    readFile: () => undefined,
    useCaseSensitiveFileNames: () => true,
    writeFile: () => {},
  };
  const program = ts.createProgram(
    [FILE_NAME],
    { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest, types: [] },
    host
  );
  return { sourceFile, checker: program.getTypeChecker() };
}

function hasSyntaxError(text) {
  const sourceFile = ts.createSourceFile(FILE_NAME, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  return sourceFile.parseDiagnostics.length > 0;
}

/** Returns true when an identifier reads or writes a variable instead of naming a property or label. */
function isVariableName(node) {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) {
    return parent.expression === node;
  }
  if (ts.isBindingElement(parent)) {
    return parent.propertyName !== node;
  }
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) {
    return false;
  }
  if (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isAccessor(parent) || ts.isPropertyDeclaration(parent)) {
    return parent.name !== node;
  }
  return true;
}

function isWriteTarget(node) {
  let current = node;
  let parent = node.parent;
  while (parent) {
    if (ts.isBinaryExpression(parent)) {
      const operator = parent.operatorToken.kind;
      const isAssignmentOperator =
        operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
      return isAssignmentOperator && parent.left === current;
    }
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
      return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
    }
    if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) {
      return parent.initializer === current;
    }
    const isPattern =
      ts.isParenthesizedExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === current);
    if (!isPattern) {
      return false;
    }
    current = parent;
    parent = parent.parent;
  }
  return false;
}

/** Finds a return, break, or continue that would lose its function or loop when the selection moves. */
function leavesSelection(node, isSelected) {
  if (!ts.isReturnStatement(node) && !ts.isBreakOrContinueStatement(node)) {
    return false;
  }
  for (let current = node.parent; current && isSelected(current); current = current.parent) {
    if (ts.isFunctionLike(current)) {
      return false;
    }
    if (ts.isReturnStatement(node)) {
      continue;
    }
    if (node.label) {
      if (ts.isLabeledStatement(current) && current.label.text === node.label.text) {
        return false;
      }
    } else if (
      ts.isIterationStatement(current, false) ||
      (ts.isBreakStatement(node) && ts.isSwitchStatement(current))
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Checks that a template selection behaves the same after it moves to a partial.
 * @param {string} documentText Whole EJS document.
 * @param {number} start Selection start offset.
 * @param {number} end Selection end offset.
 * @param {Set<string>} globalNames Names that every partial can already read.
 * @returns {{ message?: string, localNames?: string[] }} Refusal reason or the names to pass to include().
 */
function analyzeExtractSelection(documentText, start, end, globalNames) {
  for (const match of documentText.matchAll(/<%[\s\S]*?%>/g)) {
    const tagEnd = match.index + match[0].length;
    if ((start > match.index && start < tagEnd) || (end > match.index && end < tagEnd)) {
      return { message: "Select whole EJS tags before extracting a partial." };
    }
  }
  if (hasSyntaxError(buildTemplateVirtualText(documentText.slice(start, end)))) {
    return { message: "Select a complete block, including the opening and closing EJS tags." };
  }

  const { sourceFile, checker } = createBoundScript(buildTemplateVirtualText(documentText));
  const isSelected = (node) => node.getStart(sourceFile) >= start && node.end <= end;
  const localNames = new Set();
  const guardedNames = new Set();
  const lostNames = new Set();
  let message = "";

  const getDeclarations = (node) => {
    const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return ((symbol && symbol.declarations) || []).filter((entry) => entry.getSourceFile() === sourceFile);
  };

  const visit = (node) => {
    if (isSelected(node) && leavesSelection(node, isSelected)) {
      message = "Selection has a return, break, or continue that affects code outside the selection.";
    }
    if (ts.isIdentifier(node) && node.text && isVariableName(node)) {
      const declarations = getDeclarations(node);
      const isDeclaredInside = declarations.length > 0 && declarations.every(isSelected);
      if (!isSelected(node)) {
        if (isDeclaredInside) {
          lostNames.add(node.text);
        }
      } else if (!isDeclaredInside) {
        if (isWriteTarget(node)) {
          lostNames.add(node.text);
        } else if (!declarations.length && ts.isTypeOfExpression(node.parent)) {
          guardedNames.add(node.text);
        } else if (declarations.length || !globalNames.has(node.text)) {
          localNames.add(node.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  if (message) {
    return { message };
  }
  if (lostNames.size) {
    return {
      message: `Selection changes values used outside it: ${[...lostNames].sort().join(", ")}.`,
    };
  }
  // A name checked with typeof may not exist. include() already inherits such parent data, so it is not passed.
  return {
    localNames: [...localNames]
      .filter((name) => !guardedNames.has(name))
      .sort((left, right) => left.localeCompare(right)),
  };
}

module.exports = { analyzeExtractSelection };
