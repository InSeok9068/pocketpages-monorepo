"use strict";

const ts = require("typescript");

/** 괄호와 타입 표기를 제외한 표현식을 반환한다. */
function skipExpressionWrappers(node) {
  let current = node;
  while (current) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current)
    ) {
      current = current.expression;
      continue;
    }

    if (ts.isSatisfiesExpression && ts.isSatisfiesExpression(current)) {
      current = current.expression;
      continue;
    }

    break;
  }

  return current;
}

function toRequirePathRangeFromStringLiteral(node, sourceFile, offsetBase = 0) {
  if (!ts.isStringLiteralLike(node)) {
    return null;
  }

  return {
    start: offsetBase + node.getStart(sourceFile) + 1,
    end: offsetBase + node.getEnd() - 1,
    value: node.text,
  };
}

function getHooksTemplateRequireContext(node, sourceFile, offsetBase = 0) {
  if (!ts.isTemplateExpression(node) || node.templateSpans.length !== 1) {
    return null;
  }
  if (node.head.text !== "") {
    return null;
  }

  const [templateSpan] = node.templateSpans;
  const expressionTarget = skipExpressionWrappers(templateSpan.expression);
  if (!expressionTarget || !ts.isIdentifier(expressionTarget) || expressionTarget.text !== "__hooks") {
    return null;
  }

  const nodeStart = node.getStart(sourceFile);
  const nodeEnd = node.getEnd();
  if (nodeEnd <= nodeStart + 1) {
    return null;
  }

  const nodeText = sourceFile.text.slice(nodeStart, nodeEnd);
  const closeBraceIndex = nodeText.indexOf("}");
  if (closeBraceIndex === -1) {
    return null;
  }

  const start = offsetBase + nodeStart + closeBraceIndex + 1;
  const end = offsetBase + nodeEnd - 1;
  return {
    kind: "require-path",
    value: sourceFile.text.slice(nodeStart + closeBraceIndex + 1, nodeEnd - 1),
    start,
    end,
    rootKind: "__hooks",
  };
}

function getHooksConcatRequireContext(node, sourceFile, offsetBase = 0) {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) {
    return null;
  }

  const leftTarget = skipExpressionWrappers(node.left);
  const rightTarget = skipExpressionWrappers(node.right);
  if (!leftTarget || !ts.isIdentifier(leftTarget) || leftTarget.text !== "__hooks") {
    return null;
  }
  if (!rightTarget || !ts.isStringLiteralLike(rightTarget)) {
    return null;
  }

  const range = toRequirePathRangeFromStringLiteral(rightTarget, sourceFile, offsetBase);
  if (!range) {
    return null;
  }

  return {
    kind: "require-path",
    value: range.value,
    start: range.start,
    end: range.end,
    rootKind: "__hooks",
  };
}

function getStaticRequireContextFromArgument(argument, sourceFile, offsetBase = 0) {
  const target = skipExpressionWrappers(argument);
  if (!target) {
    return null;
  }

  if (ts.isStringLiteralLike(target)) {
    const range = toRequirePathRangeFromStringLiteral(target, sourceFile, offsetBase);
    return range
      ? {
          kind: "require-path",
          value: range.value,
          start: range.start,
          end: range.end,
        }
      : null;
  }

  return getHooksTemplateRequireContext(target, sourceFile, offsetBase)
    || getHooksConcatRequireContext(target, sourceFile, offsetBase);
}

/** 정적 require 호출의 경로와 기준 디렉터리, 소스 범위를 반환한다. */
function getStaticRequireCallContext(node, sourceFile, offsetBase = 0) {
  if (!node || !ts.isCallExpression(node) || node.arguments.length !== 1) {
    return null;
  }
  const callee = skipExpressionWrappers(node.expression);
  return ts.isIdentifier(callee) && callee.text === "require"
    ? getStaticRequireContextFromArgument(node.arguments[0], sourceFile, offsetBase)
    : null;
}

module.exports = { getStaticRequireCallContext, skipExpressionWrappers };
