"use strict";

const crypto = require("crypto");
const fs = require("fs");
const { builtinModules } = require("module");
const path = require("path");
const ts = require("typescript");
const { URI } = require("vscode-uri");
const { getStaticRequireCallContext, skipExpressionWrappers } = require("../language-core/static-require");
const { createVirtualCode } = require("../language-core/virtual-code");
const {
  buildTemplateVirtualText,
  extractTemplateCodeBlocks: _extractTemplateCodeBlocks,
  getTemplateCodeBlockAtOffset,
} = require("../language-core/ejs-template");
const { extractScriptBlocks, extractServerBlocks: _extractServerBlocks, getServerBlockAtOffset } = require("../language-core/script-server");
const {
  PocketPagesProjectIndex,
  POCKETPAGES_GLOBAL_NAMES,
  collectIncludeCallEntries,
  isRuntimeIncludeRequestPath,
  readSmallFileIdentity,
} = require("./project-index");
const { createDocumentAnalysis, createSourceFileForText } = require("./document-analysis");
const {
  collectResolveRequestPaths,
  collectPathContexts,
  collectModuleMemberContexts,
  collectSchemaContexts,
  getPathContextAtOffset,
  getScriptCollectionContext,
  getScriptFieldContext,
  getScriptSchemaContextAtOffset,
} = require("../language-core/custom-context");
const { collectParamsFlowDiagnostics } = require("./flow-analysis");
const { analyzeExtractSelection } = require("./extract-partial");
const { changesVariableBindings, collectExportKeys, collectMemberReads, getNewNameError } = require("./rename-safety");
const { collectAppMethodCalls, isParameterOfType, isTransactionAppParameter } = require("./pocketbase-parameter-type");
const { collectHookHandlerCaptureDiagnostics } = require("./hook-handler-scope-analysis");
const { createCompletionFeatureHandlers } = require("./features/completion-features");
const { createDiagnosticsFeatureHandlers } = require("./features/diagnostics-features");
const { createNavigationFeatureHandlers } = require("./features/navigation-features");
const { DocumentSnapshotManager } = require("./document-snapshot-manager");
const {
  getStatEpochCachedValue,
  statFileExists,
  statDirectoryExists,
  statSyncCached,
  runStatEpoch,
} = require("./stat-cache");
const { createPocketPagesLanguageServiceManager } = require("./service-manager");

const COMPILER_OPTIONS = {
  allowJs: true,
  checkJs: true,
  strict: false,
  noEmit: true,
  target: ts.ScriptTarget.ES2015,
  lib: ["lib.es2015.d.ts"],
  types: [],
  module: ts.ModuleKind.CommonJS,
  moduleResolution: ts.ModuleResolutionKind.NodeJs,
  allowSyntheticDefaultImports: true,
  useUnknownInCatchVariables: false,
  maxNodeModuleJsDepth: 2,
};
const JSVM_RUNTIME_PRELUDE = [
  "declare const console: {",
  "  debug(...data: any[]): void;",
  "  error(...data: any[]): void;",
  "  info(...data: any[]): void;",
  "  log(...data: any[]): void;",
  "  warn(...data: any[]): void;",
  "};",
  "declare const process: {",
  "  env: Record<string, string | undefined>;",
  "};",
].join("\n");
const NODE_BUILTIN_MODULES = new Set(
  builtinModules.map((name) => String(name).replace(/^node:/, ""))
);
const UNSUPPORTED_JSVM_GLOBAL_NAMES = new Set([
  "Buffer",
  "XMLHttpRequest",
  "WebSocket",
  "__dirname",
  "__filename",
  "clearImmediate",
  "clearInterval",
  "clearTimeout",
  "document",
  "fetch",
  "global",
  "localStorage",
  "navigator",
  "sessionStorage",
  "setImmediate",
  "setInterval",
  "setTimeout",
  "window",
]);
const CANCELLATION_POLL_INTERVAL_MS = 20;
const INCLUDE_RENAME_EXTENSIONS = [".ejs"];
const ROUTE_PARAM_CODE_EXTENSIONS = new Set([".ejs", ".js", ".cjs", ".mjs"]);
const EXTRACT_PARTIAL_GLOBAL_NAMES = new Set([
  ...POCKETPAGES_GLOBAL_NAMES,
  "Array",
  "Boolean",
  "Date",
  "Error",
  "JSON",
  "Math",
  "Number",
  "Object",
  "Promise",
  "RegExp",
  "Set",
  "String",
  "URL",
  "console",
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
  "globalThis",
  "Infinity",
  "isFinite",
  "isNaN",
  "Map",
  "NaN",
  "parseFloat",
  "parseInt",
  "RangeError",
  "Symbol",
  "TypeError",
  "undefined",
  "WeakMap",
  "WeakSet",
]);

function normalizePath(filePath) {
  const normalizedPath = path.resolve(filePath).replace(/\\/g, "/");
  return normalizedPath.replace(/^[A-Z]:/, (value) => value.toLowerCase());
}

function toReferencePath(filePath) {
  return normalizePath(filePath).replace(/\\/g, "/");
}

function toPortablePath(filePath) {
  return String(filePath || "").replace(/\\/g, "/");
}

function fileExists(filePath) {
  return statFileExists(filePath);
}

function directoryExists(dirPath) {
  return statDirectoryExists(dirPath);
}

function readFileText(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function nowMilliseconds() {
  return Number(process.hrtime.bigint() / 1000000n);
}

function isOperationCanceledException(error) {
  return (
    error instanceof ts.OperationCanceledException ||
    (error && error.constructor && error.constructor.name === "OperationCanceledException")
  );
}

function hashText(value) {
  const text = String(value || "");
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function compareMappingSegmentsByGeneratedOffset(left, right) {
  if (left.generatedStart !== right.generatedStart) {
    return left.generatedStart - right.generatedStart;
  }

  return left.sourceStart - right.sourceStart;
}

function compareMappingSegmentsBySourceOffset(left, right) {
  if (left.sourceStart !== right.sourceStart) {
    return left.sourceStart - right.sourceStart;
  }

  return left.generatedStart - right.generatedStart;
}

function getMappingSegments(mappings, options = {}) {
  if (!Array.isArray(mappings)) {
    return [];
  }

  const segments = [];
  for (const mapping of mappings) {
    if (
      !mapping ||
      !Array.isArray(mapping.sourceOffsets) ||
      !Array.isArray(mapping.generatedOffsets) ||
      !Array.isArray(mapping.lengths)
    ) {
      continue;
    }

    const segmentCount = Math.min(
      mapping.sourceOffsets.length,
      mapping.generatedOffsets.length,
      mapping.lengths.length
    );
    for (let index = 0; index < segmentCount; index += 1) {
      const sourceStart = Number(mapping.sourceOffsets[index]);
      const generatedStart = Number(mapping.generatedOffsets[index]);
      const length = Number(mapping.lengths[index]);
      if (!Number.isFinite(sourceStart) || !Number.isFinite(generatedStart) || !Number.isFinite(length) || length <= 0) {
        continue;
      }

      segments.push({
        sourceStart,
        sourceEnd: sourceStart + length,
        generatedStart,
        generatedEnd: generatedStart + length,
        data: mapping.data,
        generatedOnly: mapping.generatedOnly === true,
      });
    }
  }

  return segments.sort(
    options && options.sortBy === "source"
      ? compareMappingSegmentsBySourceOffset
      : compareMappingSegmentsByGeneratedOffset
  );
}

// At a boundary shared by two segments, a span end belongs to the first and a span start to the second.
function mapGeneratedOffsetToSourceOffset(mappings, generatedOffset, isSpanStart = false) {
  if (!Number.isFinite(generatedOffset) || generatedOffset < 0) {
    return null;
  }

  let mappedOffset = null;
  for (const segment of getMappingSegments(mappings)) {
    if (
      generatedOffset < segment.generatedStart ||
      generatedOffset > segment.generatedEnd
    ) {
      continue;
    }

    mappedOffset = segment.sourceStart + Math.min(generatedOffset - segment.generatedStart, segment.sourceEnd - segment.sourceStart);
    if (!isSpanStart || generatedOffset < segment.generatedEnd) {
      break;
    }
  }

  return mappedOffset;
}

function mapSourceOffsetToGeneratedOffset(mappings, sourceOffset) {
  if (!Number.isFinite(sourceOffset) || sourceOffset < 0) {
    return null;
  }

  const segments = getMappingSegments(mappings, { sortBy: "source" });
  for (const segment of segments) {
    if (
      segment.generatedOnly ||
      sourceOffset < segment.sourceStart ||
      sourceOffset > segment.sourceEnd
    ) {
      continue;
    }

    return segment.generatedStart + Math.min(sourceOffset - segment.sourceStart, segment.generatedEnd - segment.generatedStart);
  }

  return null;
}

function isEjsFile(filePath) {
  return path.extname(String(filePath || "")).toLowerCase() === ".ejs";
}

function isScriptFile(filePath) {
  return [".js", ".cjs", ".mjs"].includes(path.extname(String(filePath || "")).toLowerCase());
}

function isPrivatePagesFile(filePath) {
  const normalizedPath = normalizePath(filePath);
  const pagesMarker = "/pb_hooks/pages/";
  const markerIndex = normalizedPath.indexOf(pagesMarker);
  if (markerIndex === -1) {
    return false;
  }

  return normalizedPath
    .slice(markerIndex + pagesMarker.length)
    .split("/")
    .includes("_private");
}

function isSchemaSupportOnlyHookScriptFile(appRoot, filePath) {
  const normalizedAppRoot = normalizePath(appRoot);
  const normalizedFilePath = normalizePath(filePath);
  const hooksRoot = normalizePath(path.join(normalizedAppRoot, "pb_hooks"));
  const pagesRoot = normalizePath(path.join(hooksRoot, "pages"));

  return (
    isScriptFile(normalizedFilePath) &&
    isSameOrChildPath(hooksRoot, normalizedFilePath) &&
    !isSameOrChildPath(pagesRoot, normalizedFilePath)
  );
}

function isSchemaSupportOnlyDiagnosticCode(code) {
  return (
    code === "pp-app-method" ||
    code === "pp-schema-collection" ||
    code === "pp-schema-field" ||
    code === "pp-schema-filter-param" ||
    code === "pp-jsvm-async-flow" ||
    code === "pp-jsvm-esm-syntax" ||
    code === "pp-jsvm-handler-capture" ||
    code === "pp-jsvm-node-builtin"
  );
}

function stripKnownExtension(filePath, extensions) {
  for (const extension of extensions) {
    if (filePath.endsWith(extension)) {
      return filePath.slice(0, -extension.length);
    }
  }

  return filePath;
}

function getScriptFileBasename(filePath) {
  return stripKnownExtension(path.basename(String(filePath || "")), [".js", ".cjs", ".mjs"]);
}

function isMiddlewareScriptFile(filePath) {
  return isScriptFile(filePath) && getScriptFileBasename(filePath) === "+middleware";
}

function isRedirectControlScriptFile(filePath) {
  if (!isScriptFile(filePath)) {
    return false;
  }

  const basename = getScriptFileBasename(filePath);
  return basename.startsWith("+") && basename !== "+config";
}

function isSameOrChildPath(parentPath, candidatePath) {
  const relativePath = path.relative(parentPath, candidatePath);
  return !relativePath || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

function isChildPath(parentPath, candidatePath) {
  const relativePath = path.relative(parentPath, candidatePath);
  return !!relativePath && !relativePath.startsWith("..") && !path.isAbsolute(relativePath);
}

function rewriteDirectoryChildPath(candidatePath, oldDirectoryPath, newDirectoryPath) {
  const normalizedCandidatePath = normalizePath(candidatePath);
  const relativePath = path.relative(oldDirectoryPath, normalizedCandidatePath);
  if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    return normalizedCandidatePath;
  }

  return normalizePath(path.join(newDirectoryPath, relativePath));
}

function setUniqueTextEdit(uniqueEdits, edit) {
  uniqueEdits.set(`${edit.filePath}:${edit.start}:${edit.end}:${edit.newText}`, edit);
}

function toRelativeSpecifier(relativePath, options = {}) {
  const normalizedPath = toPortablePath(relativePath);
  if (!normalizedPath || normalizedPath === ".") {
    return options.leadingDot ? "./" : "";
  }

  if (options.leadingDot && !normalizedPath.startsWith(".")) {
    return `./${normalizedPath}`;
  }

  return normalizedPath;
}

function hasIncludeRenameExtension(requestPath) {
  return INCLUDE_RENAME_EXTENSIONS.includes(
    path.extname(String(requestPath || "")).toLowerCase()
  );
}

function preserveIncludeRequestExtensionStyle(currentRequestPath, nextRequestPath) {
  const normalizedNextPath = String(nextRequestPath || "");
  if (!normalizedNextPath || hasIncludeRenameExtension(currentRequestPath)) {
    return normalizedNextPath;
  }

  const nextExtension = path.extname(normalizedNextPath).toLowerCase();
  if (!INCLUDE_RENAME_EXTENSIONS.includes(nextExtension)) {
    return normalizedNextPath;
  }

  return normalizedNextPath.slice(0, -nextExtension.length);
}

function getStaticRequireSearchSegments(documentText, options = {}) {
  const text = String(documentText || "");
  const filePath = typeof options.filePath === "string" ? options.filePath : "";
  if (!filePath || !isEjsFile(filePath)) {
    return [{ text, offsetBase: 0 }];
  }

  return [..._extractServerBlocks(text), ..._extractTemplateCodeBlocks(text)]
    .map((block) => ({
      text: block.content,
      offsetBase: block.contentStart,
    }))
    .sort((left, right) => left.offsetBase - right.offsetBase);
}

function collectStaticRequireCallContexts(documentText, options = {}) {
  const contexts = [];
  const seen = new Set();

  for (const segment of getStaticRequireSearchSegments(documentText, options)) {
    const sourceFile = options.sourceFile || createSourceFileForText("pocketpages-static-require.js", segment.text);
    const visit = (node) => {
      const context = getStaticRequireCallContext(node, sourceFile, segment.offsetBase);
      if (context) {
        const contextKey = `${context.start}:${context.end}:${context.rootKind || ""}:${context.value}`;
        if (!seen.has(contextKey)) {
          seen.add(contextKey);
          contexts.push(context);
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
  }

  return contexts;
}

function isUnsupportedNodeBuiltinRequire(filePath, requestPath) {
  const requestValue = String(requestPath || "").trim();
  const builtinName = requestValue.replace(/^node:/, "");
  if (!requestValue || !NODE_BUILTIN_MODULES.has(builtinName)) {
    return false;
  }

  if (requestValue.startsWith("node:")) {
    return true;
  }

  const resolution = ts.resolveModuleName(
    requestValue,
    normalizePath(filePath),
    COMPILER_OPTIONS,
    ts.sys
  );
  return !(resolution && resolution.resolvedModule);
}

function collectUnsupportedNodeBuiltinRequireDiagnostics(filePath, documentText) {
  const diagnostics = [];
  for (const context of collectStaticRequireCallContexts(documentText, { filePath })) {
    if (!isUnsupportedNodeBuiltinRequire(filePath, context.value)) {
      continue;
    }

    diagnostics.push({
      code: "pp-jsvm-node-builtin",
      category: ts.DiagnosticCategory.Error,
      message: `Node.js built-in module "${context.value}" is not available in PocketBase JSVM.`,
      start: context.start,
      end: context.end,
    });
  }

  return diagnostics;
}

function isPromiseValueReference(node) {
  if (!ts.isIdentifier(node) || node.text !== "Promise" || !node.parent) {
    return false;
  }

  const parent = node.parent;
  if (
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.name === node) ||
    ((ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) &&
      parent.name === node) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent)) &&
      parent.name === node) ||
    (ts.isLabeledStatement(parent) && parent.label === node) ||
    ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === node)
  ) {
    return false;
  }

  return true;
}

function collectJsvmRuntimeDiagnostics(scriptText, options = {}) {
  const sourceFile = options.sourceFile || createSourceFileForText("pocketpages-jsvm-async-flow.ts", scriptText);
  const diagnostics = [];
  const seenEsmDiagnostics = new Set();

  const pushDiagnostic = (node, message, end, code = "pp-jsvm-async-flow") => {
    const start = node.getStart(sourceFile);
    diagnostics.push({
      code,
      category: ts.DiagnosticCategory.Error,
      message,
      start,
      end: typeof end === "number" ? end : node.getEnd(),
    });
  };

  const pushEsmDiagnostic = (token, message) => {
    if (!token) {
      return;
    }

    const start = token.getStart(sourceFile);
    const end = token.getEnd();
    const key = `${start}:${end}`;
    if (seenEsmDiagnostics.has(key)) {
      return;
    }

    seenEsmDiagnostics.add(key);
    pushDiagnostic(token, message, undefined, "pp-jsvm-esm-syntax");
  };

  const visit = (node) => {
    const asyncModifier = ts.canHaveModifiers(node)
      ? (ts.getModifiers(node) || []).find((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
      : null;
    if (asyncModifier) {
      pushDiagnostic(
        asyncModifier,
        '"async" functions are not supported in PocketBase JSVM. Keep server code synchronous.'
      );
    }

    if (ts.isAwaitExpression(node)) {
      const start = node.getStart(sourceFile);
      pushDiagnostic(
        node,
        '"await" is not supported in PocketBase JSVM. Keep server code synchronous.',
        start + "await".length
      );
    } else if (ts.isForOfStatement(node) && node.awaitModifier) {
      pushDiagnostic(
        node.awaitModifier,
        '"await" is not supported in PocketBase JSVM. Keep server code synchronous.'
      );
    }

    if (isPromiseValueReference(node)) {
      pushDiagnostic(
        node,
        'Promise-based flow is not supported in PocketBase JSVM. Use synchronous server APIs.'
      );
    }

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(skipExpressionWrappers(node.expression)) &&
      skipExpressionWrappers(node.expression).name.text === "then"
    ) {
      const memberName = skipExpressionWrappers(node.expression).name;
      pushDiagnostic(
        memberName,
        'Promise .then() flow is not supported in PocketBase JSVM. Use synchronous server APIs.'
      );
    }

    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) {
      pushEsmDiagnostic(
        node.getFirstToken(sourceFile),
        'ECMAScript module "import" syntax is not supported in PocketBase JSVM. Use CommonJS require().'
      );
    } else if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) {
      pushEsmDiagnostic(
        node.getFirstToken(sourceFile),
        'ECMAScript module "export" syntax is not supported in PocketBase JSVM. Use module.exports.'
      );
    } else if (
      ts.isCallExpression(node) &&
      skipExpressionWrappers(node.expression).kind === ts.SyntaxKind.ImportKeyword
    ) {
      pushEsmDiagnostic(
        skipExpressionWrappers(node.expression),
        'Dynamic import() is not supported in PocketBase JSVM. Use CommonJS require().'
      );
    } else if (
      ts.isMetaProperty(node) &&
      node.keywordToken === ts.SyntaxKind.ImportKeyword
    ) {
      pushEsmDiagnostic(
        node.getFirstToken(sourceFile),
        'import.meta is not supported in PocketBase JSVM CommonJS modules.'
      );
    }

    if (ts.canHaveModifiers(node)) {
      const exportModifier = (ts.getModifiers(node) || []).find(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
      );
      if (exportModifier) {
        pushEsmDiagnostic(
          exportModifier,
          'ECMAScript module "export" syntax is not supported in PocketBase JSVM. Use module.exports.'
        );
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return diagnostics.sort((left, right) => left.start - right.start || left.end - right.end);
}

function getRequirePathContextAtOffset(documentText, offset, options = {}) {
  for (const context of collectStaticRequireCallContexts(documentText, options)) {
    if (offset >= context.start && offset <= context.end) {
      return context;
    }
  }

  return null;
}

function getAppAmbientTypeFiles(appRoot) {
  return [
    path.join(appRoot, "pb_data", "types.d.ts"),
    path.join(appRoot, "pocketpages-globals.d.ts"),
    path.join(appRoot, "types.d.ts"),
  ];
}

function toAnalysisText(filePath, documentText) {
  return isEjsFile(filePath) ? buildTemplateVirtualText(documentText) : documentText;
}

function isStaticBooleanOperatorToken(kind) {
  return (
    kind === ts.SyntaxKind.EqualsEqualsToken ||
    kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    kind === ts.SyntaxKind.LessThanToken ||
    kind === ts.SyntaxKind.LessThanEqualsToken ||
    kind === ts.SyntaxKind.GreaterThanToken ||
    kind === ts.SyntaxKind.GreaterThanEqualsToken ||
    kind === ts.SyntaxKind.InKeyword ||
    kind === ts.SyntaxKind.InstanceOfKeyword
  );
}

function getStaticDeclarationScopeNode(node, sourceFile) {
  let current = node ? node.parent : null;
  while (current) {
    if (
      current === sourceFile ||
      ts.isBlock(current) ||
      ts.isCaseBlock(current) ||
      ts.isModuleBlock(current) ||
      ts.isFunctionLike(current)
    ) {
      return current;
    }

    current = current.parent;
  }

  return sourceFile;
}

function isOffsetInNodeScope(node, sourceFile, offset) {
  return !!node && offset >= node.getStart(sourceFile) && offset <= node.getEnd();
}

function getNearestStaticVariableDeclaration(sourceFile, identifierName, beforeOffset) {
  let nearestDeclaration = null;
  let nearestStart = -1;

  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === identifierName
    ) {
      const declarationStart = node.getStart(sourceFile);
      const scopeNode = getStaticDeclarationScopeNode(node, sourceFile);
      if (
        declarationStart < beforeOffset &&
        declarationStart > nearestStart &&
        isOffsetInNodeScope(scopeNode, sourceFile, beforeOffset)
      ) {
        nearestDeclaration = node;
        nearestStart = declarationStart;
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return nearestDeclaration;
}

function getSimpleStaticTypeAnnotationText(sourceFile, typeNode) {
  if (!typeNode) {
    return null;
  }

  const typeText = typeNode.getText(sourceFile).trim();
  return ["any", "boolean", "number", "string", "undefined", "null"].includes(typeText)
    ? typeText
    : null;
}

function inferSimpleStaticIncludeExpressionTypeText(sourceFile, node, options = {}) {
  const depth = Number.isInteger(options.depth) ? options.depth : 0;
  if (!node || depth > 3) {
    return null;
  }

  const target = skipExpressionWrappers(node);
  if (!target) {
    return null;
  }

  if (ts.isStringLiteralLike(target) || ts.isNoSubstitutionTemplateLiteral(target) || ts.isTemplateExpression(target)) {
    return "string";
  }

  if (ts.isNumericLiteral(target)) {
    return "number";
  }

  if (target.kind === ts.SyntaxKind.TrueKeyword || target.kind === ts.SyntaxKind.FalseKeyword) {
    return "boolean";
  }

  if (target.kind === ts.SyntaxKind.NullKeyword) {
    return "null";
  }

  if (target.kind === ts.SyntaxKind.UndefinedKeyword) {
    return "undefined";
  }

  if (ts.isPrefixUnaryExpression(target)) {
    if (target.operator === ts.SyntaxKind.ExclamationToken) {
      return "boolean";
    }

    if (target.operator === ts.SyntaxKind.PlusToken || target.operator === ts.SyntaxKind.MinusToken) {
      return "number";
    }
  }

  if (ts.isBinaryExpression(target) && isStaticBooleanOperatorToken(target.operatorToken.kind)) {
    return "boolean";
  }

  if (ts.isCallExpression(target)) {
    const callee = skipExpressionWrappers(target.expression);
    if (callee && ts.isIdentifier(callee)) {
      if (callee.text === "String") {
        return "string";
      }

      if (callee.text === "Number") {
        return "number";
      }

      if (callee.text === "Boolean") {
        return "boolean";
      }
    }
  }

  if (ts.isIdentifier(target)) {
    const identifierName = target.text;
    const seen = options.seen instanceof Set ? options.seen : new Set();
    if (seen.has(identifierName)) {
      return null;
    }

    const declaration = getNearestStaticVariableDeclaration(sourceFile, identifierName, target.getStart(sourceFile));
    if (!declaration) {
      return null;
    }

    const annotationTypeText = getSimpleStaticTypeAnnotationText(sourceFile, declaration.type);
    if (annotationTypeText) {
      return annotationTypeText;
    }

    if (!declaration.initializer) {
      return null;
    }

    seen.add(identifierName);
    const typeText = inferSimpleStaticIncludeExpressionTypeText(sourceFile, declaration.initializer, {
      ...options,
      depth: depth + 1,
      seen,
    });
    seen.delete(identifierName);
    return typeText;
  }

  return null;
}

function findStaticExpressionNodeAtSpan(sourceFile, startOffset, endOffset) {
  let foundNode = null;

  const visit = (node) => {
    const nodeStart = node.getStart(sourceFile);
    const nodeEnd = node.getEnd();
    if (nodeStart === startOffset && nodeEnd === endOffset) {
      foundNode = node;
    }

    if (startOffset >= nodeStart && endOffset <= nodeEnd) {
      ts.forEachChild(node, visit);
    }
  };

  visit(sourceFile);
  return foundNode;
}

function getAnalysisContextAtOffset(filePath, documentText, offset) {
  let analysisText = documentText;
  let analysisOffset = offset;
  let analysisStart = 0;

  if (!isScriptFile(filePath)) {
    const block = getServerBlockAtOffset(documentText, offset);
    const templateCodeBlock = getTemplateCodeBlockAtOffset(documentText, offset);
    if (!block && !templateCodeBlock) {
      return null;
    }

    analysisText = block ? block.content : buildTemplateVirtualText(documentText);
    analysisOffset = block ? offset - block.contentStart : offset;
    analysisStart = block ? block.contentStart : 0;
  }

  return {
    analysisText,
    analysisOffset,
    analysisStart,
  };
}

function isValidIdentifierName(value) {
  return ts.isIdentifierText(String(value || ""), ts.ScriptTarget.Latest, ts.LanguageVariant.Standard);
}

function normalizePartialRequestPath(value) {
  let requestPath = toPortablePath(String(value || "").trim());
  while (requestPath.startsWith("./")) {
    requestPath = requestPath.slice(2);
  }

  if (
    !requestPath ||
    requestPath.startsWith("/") ||
    path.isAbsolute(requestPath) ||
    // Quotes would break the generated include(), and the rest is not allowed in Windows file names.
    /['"`<>:|?*\x00-\x1f]/.test(requestPath) ||
    requestPath.split("/").some((segment) => !segment || segment === "." || segment === "..")
  ) {
    return null;
  }

  if (!requestPath.endsWith(".ejs")) {
    requestPath = `${requestPath}.ejs`;
  }

  return path.extname(requestPath).toLowerCase() === ".ejs" ? requestPath : null;
}

function hasServerBlockOverlap(documentText, start, end) {
  return _extractServerBlocks(documentText).some((block) =>
    block.fullStart < end && block.fullEnd > start
  );
}

function routeParamRenamePairs(oldEntries, newEntries) {
  const oldList = Array.isArray(oldEntries) ? oldEntries : [];
  const newList = Array.isArray(newEntries) ? newEntries : [];
  if (oldList.length !== newList.length) {
    return [];
  }

  const pairs = [];
  for (let index = 0; index < oldList.length; index += 1) {
    const oldEntry = oldList[index];
    const newEntry = newList[index];
    if (
      oldEntry &&
      newEntry &&
      oldEntry.name &&
      newEntry.name &&
      oldEntry.name !== newEntry.name &&
      oldEntry.type === newEntry.type
    ) {
      pairs.push({
        oldName: oldEntry.name,
        newName: newEntry.name,
      });
    }
  }

  return pairs;
}

function isParamsIdentifier(node) {
  return !!node && ts.isIdentifier(node) && node.text === "params";
}

function isParamsInitializer(node) {
  return isParamsIdentifier(skipExpressionWrappers(node));
}

function stringLiteralTextRange(node, sourceFile, offsetBase) {
  if (!ts.isStringLiteralLike(node)) {
    return null;
  }

  return {
    start: offsetBase + node.getStart(sourceFile) + 1,
    end: offsetBase + node.getEnd() - 1,
    text: node.text,
  };
}

function collectParamsObjectBindingEdits(bindingPattern, sourceFile, offsetBase, pairMap) {
  const edits = [];
  for (const element of bindingPattern.elements || []) {
    if (!ts.isBindingElement(element) || !ts.isIdentifier(element.name)) {
      continue;
    }

    const propertyName = element.propertyName;
    if (propertyName) {
      const propertyText = ts.isIdentifier(propertyName) || ts.isStringLiteralLike(propertyName)
        ? propertyName.text
        : null;
      const pair = propertyText ? pairMap.get(propertyText) : null;
      if (!pair) {
        continue;
      }

      if (ts.isIdentifier(propertyName)) {
        if (!isValidIdentifierName(pair.newName)) {
          continue;
        }
        edits.push({
          start: offsetBase + propertyName.getStart(sourceFile),
          end: offsetBase + propertyName.getEnd(),
          newText: pair.newName,
        });
        continue;
      }

      const range = stringLiteralTextRange(propertyName, sourceFile, offsetBase);
      if (range) {
        edits.push({
          start: range.start,
          end: range.end,
          newText: pair.newName,
        });
      }
      continue;
    }

    const pair = pairMap.get(element.name.text);
    if (!pair || !isValidIdentifierName(pair.newName)) {
      continue;
    }

    edits.push({
      start: offsetBase + element.name.getStart(sourceFile),
      end: offsetBase + element.name.getEnd(),
      newText: `${pair.newName}: ${element.name.text}`,
    });
  }

  return edits;
}

function collectRouteParamReferenceEdits(documentText, pairs, options = {}) {
  const pairMap = new Map(
    (Array.isArray(pairs) ? pairs : [])
      .filter((pair) => pair && pair.oldName && pair.newName && pair.oldName !== pair.newName)
      .map((pair) => [pair.oldName, pair])
  );
  if (!pairMap.size) {
    return [];
  }

  const filePath = options.filePath || "pocketpages-route-param-rename.js";
  const offsetBase = Number(options.offsetBase) || 0;
  const sourceFile = ts.createSourceFile(filePath, documentText, ts.ScriptTarget.Latest, true);
  const edits = [];

  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && isParamsIdentifier(skipExpressionWrappers(node.expression))) {
      const pair = pairMap.get(node.name.text);
      if (pair && isValidIdentifierName(pair.newName)) {
        edits.push({
          start: offsetBase + node.name.getStart(sourceFile),
          end: offsetBase + node.name.getEnd(),
          newText: pair.newName,
        });
      }
    } else if (ts.isElementAccessExpression(node) && isParamsIdentifier(skipExpressionWrappers(node.expression))) {
      const argument = skipExpressionWrappers(node.argumentExpression);
      const range = stringLiteralTextRange(argument, sourceFile, offsetBase);
      const pair = range ? pairMap.get(range.text) : null;
      if (pair) {
        edits.push({
          start: range.start,
          end: range.end,
          newText: pair.newName,
        });
      }
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      isParamsInitializer(node.initializer)
    ) {
      edits.push(...collectParamsObjectBindingEdits(node.name, sourceFile, offsetBase, pairMap));
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isObjectLiteralExpression(node.left) &&
      isParamsInitializer(node.right)
    ) {
      // Assignment destructuring is uncommon in PocketPages route files. It is
      // intentionally skipped because preserving local bindings safely requires
      // broader rewrite logic than declaration destructuring.
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return edits;
}

function createDefaultVirtualMappings(sourceStart, length) {
  return length > 0
    ? [
        {
          sourceOffsets: [sourceStart],
          generatedOffsets: [0],
          lengths: [length],
        },
      ]
    : [];
}

function isEmptyArrayLiteral(node) {
  return !!(node && ts.isArrayLiteralExpression(node) && node.elements.length === 0);
}

function isNullLiteral(node) {
  return !!(node && node.kind === ts.SyntaxKind.NullKeyword);
}

function getStringLiteralValue(node) {
  if (!node || (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node))) {
    return null;
  }

  return node.text;
}

function getJSDocTypeText(node, sourceFile) {
  const typeNode = node ? ts.getJSDocType(node) : null;
  return typeNode ? typeNode.getText(sourceFile).trim() : "";
}

function getJSDocReturnTypeText(node, sourceFile) {
  const typeNode = node ? ts.getJSDocReturnType(node) : null;
  return typeNode ? typeNode.getText(sourceFile).trim() : "";
}

function hasJSDocReturnType(node, sourceFile) {
  return !!getJSDocReturnTypeText(node, sourceFile);
}

const VALID_TYPE_ANNOTATION_TEXT_CACHE_LIMIT = 512;
const VALID_TYPE_ANNOTATION_TEXT_CACHE = new Map();
function isValidTypeAnnotationText(typeText) {
  const text = String(typeText || "").trim();
  if (!text) {
    return false;
  }
  if (VALID_TYPE_ANNOTATION_TEXT_CACHE.has(text)) {
    const cached = VALID_TYPE_ANNOTATION_TEXT_CACHE.get(text);
    VALID_TYPE_ANNOTATION_TEXT_CACHE.delete(text);
    VALID_TYPE_ANNOTATION_TEXT_CACHE.set(text, cached);
    return cached;
  }

  const sourceFile = ts.createSourceFile(
    "pocketpages-type-probe.ts",
    `let __pocketpagesValue: ${text};`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const valid = sourceFile.parseDiagnostics.length === 0;
  VALID_TYPE_ANNOTATION_TEXT_CACHE.set(text, valid);
  if (VALID_TYPE_ANNOTATION_TEXT_CACHE.size > VALID_TYPE_ANNOTATION_TEXT_CACHE_LIMIT) {
    const oldestKey = VALID_TYPE_ANNOTATION_TEXT_CACHE.keys().next().value;
    VALID_TYPE_ANNOTATION_TEXT_CACHE.delete(oldestKey);
  }
  return valid;
}

function isDollarAppExpression(node) {
  return !!(node && ts.isIdentifier(node) && node.text === "$app");
}

function isSchemaAppReceiverExpression(node, appReceiverNames) {
  if (isDollarAppExpression(node)) {
    return true;
  }

  return !!(
    node &&
    ts.isIdentifier(node) &&
    appReceiverNames &&
    appReceiverNames.has(node.text)
  );
}

function getIdentifierParameterName(parameter) {
  return parameter && ts.isIdentifier(parameter.name) ? parameter.name.text : null;
}

function getFunctionParameterNames(functionNode) {
  if (!functionNode || !Array.isArray(functionNode.parameters)) {
    return [];
  }

  return functionNode.parameters
    .map(getIdentifierParameterName)
    .filter(Boolean);
}

function collectBindingIdentifierNames(node, names = []) {
  if (!node) {
    return names;
  }

  if (ts.isIdentifier(node)) {
    names.push(node.text);
    return names;
  }

  if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) {
    for (const element of node.elements || []) {
      if (ts.isBindingElement(element)) {
        collectBindingIdentifierNames(element.name, names);
      }
    }
  }

  return names;
}

function collectLexicalDeclarationNames(node) {
  const names = [];

  if (ts.isVariableStatement(node)) {
    for (const declaration of node.declarationList.declarations || []) {
      collectBindingIdentifierNames(declaration.name, names);
    }
    return names;
  }

  if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
    names.push(node.name.text);
  }

  return names;
}

function collectLexicalDeclarationNamesForJSDoc(node) {
  return collectLexicalDeclarationNames(node);
}

function removeAppReceiverShadowNames(appReceiverNames, declaredNames) {
  if (!appReceiverNames || !declaredNames || !declaredNames.length) {
    return appReceiverNames;
  }

  let scopedAppReceiverNames = appReceiverNames;
  for (const declaredName of declaredNames) {
    if (!scopedAppReceiverNames.has(declaredName)) {
      continue;
    }

    if (scopedAppReceiverNames === appReceiverNames) {
      scopedAppReceiverNames = new Set(appReceiverNames);
    }
    scopedAppReceiverNames.delete(declaredName);
  }

  return scopedAppReceiverNames;
}

function isRunInTransactionCallback(functionNode, appReceiverNames) {
  const parent = functionNode && functionNode.parent;
  if (!parent || !ts.isCallExpression(parent) || parent.arguments[0] !== functionNode) {
    return false;
  }

  const target = parent.expression;
  return !!(
    target &&
    ts.isPropertyAccessExpression(target) &&
    target.name.text === "runInTransaction" &&
    isSchemaAppReceiverExpression(target.expression, appReceiverNames)
  );
}

function getSchemaCallMethodName(expression) {
  return expression && ts.isPropertyAccessExpression(expression)
    ? expression.name.text
    : null;
}

function getSchemaCallCollectionName(callExpression, projectIndex) {
  if (!callExpression || !Array.isArray(callExpression.arguments) || !callExpression.arguments.length) {
    return null;
  }

  const collectionName = getStringLiteralValue(callExpression.arguments[0]);
  if (!collectionName || !projectIndex || !projectIndex.hasCollection(collectionName)) {
    return null;
  }

  return collectionName;
}

function getSchemaMethodResultKind(methodName) {
  switch (methodName) {
    case "findRecordsByIds":
    case "findAllRecords":
    case "findRecordsByFilter":
      return "array";
    case "findRecordById":
    case "findFirstRecordByData":
    case "findFirstRecordByFilter":
    case "findAuthRecordByEmail":
    case "findRecordByViewFile":
      return "record";
    default:
      return null;
  }
}

function inferDirectSchemaCallType(expression, projectIndex, options = {}) {
  if (!expression || !ts.isCallExpression(expression)) {
    return null;
  }

  const target = expression.expression;
  const methodName = getSchemaCallMethodName(target);
  const resultKind = getSchemaMethodResultKind(methodName);
  if (
    !resultKind ||
    !target ||
    !ts.isPropertyAccessExpression(target) ||
    !isSchemaAppReceiverExpression(target.expression, options.appReceiverNames)
  ) {
    return null;
  }

  const collectionName = getSchemaCallCollectionName(expression, projectIndex);
  if (!collectionName) {
    return null;
  }

  return resultKind === "array"
    ? `PocketPagesRecordArray<${JSON.stringify(collectionName)}>`
    : `PocketPagesRecord<${JSON.stringify(collectionName)}>`;
}

function mergeInferredReturnTypes(types, includesNull) {
  const uniqueTypes = [...new Set(types.filter(Boolean))];
  if (!uniqueTypes.length) {
    return "";
  }

  if (includesNull) {
    uniqueTypes.push("null");
  }

  return uniqueTypes.join(" | ");
}

function collectTypeScriptInsertionMappings(sourceText, insertions, sourceBaseOffset, baseMappings) {
  const text = String(sourceText || "");
  const sortedInsertions = insertions
    .filter((entry) => entry && Number.isFinite(entry.position) && entry.position >= 0 && entry.position <= text.length && entry.text)
    .sort((left, right) => left.position - right.position);

  if (!sortedInsertions.length) {
    return {
      text,
      mappings: Array.isArray(baseMappings) ? baseMappings : createDefaultVirtualMappings(sourceBaseOffset, text.length),
    };
  }

  const copiedSegments = [];
  const chunks = [];
  let originalCursor = 0;
  let generatedCursor = 0;

  const appendOriginalSlice = (start, end) => {
    if (end <= start) {
      return;
    }

    const slice = text.slice(start, end);
    chunks.push(slice);
    copiedSegments.push({
      originalStart: start,
      originalEnd: end,
      generatedStart: generatedCursor,
      generatedEnd: generatedCursor + slice.length,
    });
    generatedCursor += slice.length;
  };

  for (const insertion of sortedInsertions) {
    appendOriginalSlice(originalCursor, insertion.position);
    chunks.push(insertion.text);
    // Map inserted text back to the JSDoc it was copied from, but never from source to generated code.
    if (Number.isFinite(insertion.sourceStart)) {
      const copiedStart = insertion.text.length - insertion.sourceLength;
      copiedSegments.push({
        originalStart: insertion.sourceStart,
        originalEnd: insertion.sourceStart + insertion.sourceLength,
        generatedStart: generatedCursor + copiedStart,
        generatedOnly: true,
      });
    }
    generatedCursor += insertion.text.length;
    originalCursor = insertion.position;
  }
  appendOriginalSlice(originalCursor, text.length);

  const sourceMappings = Array.isArray(baseMappings)
    ? baseMappings
    : createDefaultVirtualMappings(sourceBaseOffset, text.length);
  const transformedMappings = [];
  for (const segment of getMappingSegments(sourceMappings)) {
    for (const copiedSegment of copiedSegments) {
      const overlapStart = Math.max(segment.generatedStart, copiedSegment.originalStart);
      const overlapEnd = Math.min(segment.generatedEnd, copiedSegment.originalEnd);
      if (overlapEnd <= overlapStart) {
        continue;
      }

      transformedMappings.push({
        sourceOffsets: [segment.sourceStart + (overlapStart - segment.generatedStart)],
        generatedOffsets: [copiedSegment.generatedStart + (overlapStart - copiedSegment.originalStart)],
        lengths: [overlapEnd - overlapStart],
        data: segment.data,
        ...(copiedSegment.generatedOnly ? { generatedOnly: true } : {}),
      });
    }
  }

  return {
    text: chunks.join(""),
    mappings: transformedMappings,
  };
}

/** Collects the JSDoc parameter and return types of one function as TypeScript annotations. */
function collectFunctionTypeInsertions(node, sourceFile) {
  const closeParen = node.getChildren(sourceFile).find((child) => child.kind === ts.SyntaxKind.CloseParenToken);
  // `value => value` has no place for an annotation.
  if (!closeParen) {
    return [];
  }

  const insertions = [];
  const addType = (position, typeNode, marker = "") => {
    const sourceTypeText = typeNode.getText(sourceFile);
    // TypeScript reads these names as `any` in JavaScript files, so tsc accepts them there.
    const typeText = ["object", "Object", "*", "?"].includes(sourceTypeText)
      ? "any"
      : sourceTypeText.replace(/=$/, "").replace(/(?<![\w$.])Record\b(?!\s*<)/g, "any");
    if (!isValidTypeAnnotationText(typeText)) {
      return;
    }
    insertions.push({
      position,
      text: `${marker}: ${typeText}`,
      ...(typeText === sourceTypeText
        ? { sourceStart: typeNode.getStart(sourceFile), sourceLength: typeText.length }
        : {}),
    });
  };
  const canOmit = (parameter) => {
    const [tag] = ts.getJSDocParameterTags(parameter);
    const type = tag && tag.typeExpression && tag.typeExpression.type;
    return !!(
      parameter.initializer ||
      parameter.dotDotDotToken ||
      (tag && tag.isBracketed) ||
      (type && ts.isJSDocOptionalType(type))
    );
  };

  node.parameters.forEach((parameter, index) => {
    const type = ts.getJSDocType(parameter);
    if (!type) {
      return;
    }
    // TypeScript allows `?` only when every later parameter can be omitted too.
    const needsMarker =
      !parameter.initializer && !parameter.dotDotDotToken && node.parameters.slice(index).every(canOmit);
    addType(parameter.name.end, type, needsMarker ? "?" : "");
  });
  const returnType = ts.getJSDocReturnType(node);
  if (returnType) {
    addType(closeParen.end, returnType);
  }
  return insertions;
}

function transformJSDocTypedDeclarationsForTypeScript(sourceText, sourceBaseOffset, baseMappings, options = {}) {
  const text = String(sourceText || "");
  const sourceFile = ts.createSourceFile("pocketpages-script.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const insertions = [];

  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const typeText = getJSDocTypeText(node, sourceFile);
      if (isValidTypeAnnotationText(typeText)) {
        insertions.push({
          position: node.name.end,
          text: `: ${typeText}`,
          sourceStart: ts.getJSDocType(node).getStart(sourceFile),
          sourceLength: typeText.length,
        });
      }
    }

    if (options.includeFunctionTypes && ts.isFunctionLike(node) && node.body) {
      insertions.push(...collectFunctionTypeInsertions(node, sourceFile));
    }

    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return collectTypeScriptInsertionMappings(text, insertions, sourceBaseOffset, baseMappings);
}

function inferSchemaReturnTypeFromFunctionLike(functionNode, projectIndex) {
  if (!functionNode || !functionNode.body) {
    return "";
  }

  const inferredTypes = [];
  let includesNull = false;
  const visit = (node) => {
    if (ts.isReturnStatement(node)) {
      if (isNullLiteral(node.expression)) {
        includesNull = true;
        return;
      }

      const inferredType = inferDirectSchemaCallType(node.expression, projectIndex);
      if (inferredType) {
        inferredTypes.push(inferredType);
      }
      return;
    }

    if (ts.isFunctionLike(node) && node !== functionNode) {
      return;
    }

    ts.forEachChild(node, visit);
  };
  visit(functionNode.body);

  return mergeInferredReturnTypes(inferredTypes, includesNull);
}

function getLineStartOffset(text, offset) {
  const safeOffset = Math.max(0, Math.min(String(text || "").length, Number(offset) || 0));
  const previousNewline = String(text || "").lastIndexOf("\n", safeOffset - 1);
  return previousNewline === -1 ? 0 : previousNewline + 1;
}

function getStatementEnd(node) {
  return node && node.parent && node.parent.parent && ts.isVariableStatement(node.parent.parent)
    ? node.parent.parent.end
    : node.end;
}

function collectPocketPagesJSDocTypeActionsForScript(scriptText, sourceFile, projectIndex, range, offsetBase = 0) {
  if (!range || typeof range.start !== "number" || typeof range.end !== "number") {
    return [];
  }

  const text = String(scriptText || "");
  const currentSourceFile =
    sourceFile || ts.createSourceFile("pocketpages-script.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declarationByName = new Map();
  const assignedTypesByName = new Map();
  const localRangeStart = Math.max(0, range.start - offsetBase);
  const localRangeEnd = Math.max(localRangeStart, range.end - offsetBase);

  const rememberDeclaration = (node) => {
    if (
      !ts.isVariableDeclaration(node) ||
      !ts.isIdentifier(node.name) ||
      getJSDocTypeText(node, currentSourceFile)
    ) {
      return;
    }

    const initializer = node.initializer;
    if (!isEmptyArrayLiteral(initializer) && !isNullLiteral(initializer)) {
      return;
    }

    declarationByName.set(node.name.text, {
      name: node.name.text,
      nameStart: node.name.getStart(currentSourceFile),
      nameEnd: node.name.getEnd(),
      declarationStart: node.parent && node.parent.parent
        ? node.parent.parent.getStart(currentSourceFile)
        : node.getStart(currentSourceFile),
      statementEnd: getStatementEnd(node),
      initializerKind: isEmptyArrayLiteral(initializer) ? "array" : "null",
    });
  };

  const rememberAssignment = (node, appReceiverNames) => {
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isIdentifier(node.left)
    ) {
      return;
    }

    const declaration = declarationByName.get(node.left.text);
    if (!declaration) {
      return;
    }

    const inferredType = inferDirectSchemaCallType(node.right, projectIndex, {
      appReceiverNames,
    });
    if (!inferredType) {
      return;
    }

    if (
      (declaration.initializerKind === "array" && !inferredType.includes("RecordArray")) ||
      (declaration.initializerKind === "null" && inferredType.includes("RecordArray"))
    ) {
      return;
    }

    let assignedTypes = assignedTypesByName.get(declaration.name);
    if (!assignedTypes) {
      assignedTypes = new Set();
      assignedTypesByName.set(declaration.name, assignedTypes);
    }
    assignedTypes.add(inferredType);
  };

  const visitStatementList = (statements, appReceiverNames) => {
    let scopedAppReceiverNames = new Set(appReceiverNames);
    for (const statement of statements || []) {
      scopedAppReceiverNames = removeAppReceiverShadowNames(
        scopedAppReceiverNames,
        collectLexicalDeclarationNamesForJSDoc(statement)
      );
      visit(statement, scopedAppReceiverNames);
    }
  };

  const visit = (node, appReceiverNames = new Set()) => {
    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      visitStatementList(node.statements, appReceiverNames);
      return;
    }

    if (ts.isFunctionLike(node)) {
      const scopedAppReceiverNames = new Set(appReceiverNames);
      for (const parameterName of getFunctionParameterNames(node)) {
        scopedAppReceiverNames.delete(parameterName);
      }

      if (isRunInTransactionCallback(node, appReceiverNames)) {
        const transactionAppName = getIdentifierParameterName(node.parameters[0]);
        if (transactionAppName) {
          scopedAppReceiverNames.add(transactionAppName);
        }
      }

      ts.forEachChild(node, (child) => visit(child, scopedAppReceiverNames));
      return;
    }

    rememberDeclaration(node);
    rememberAssignment(node, appReceiverNames);
    ts.forEachChild(node, (child) => visit(child, appReceiverNames));
  };
  visit(currentSourceFile);

  const actions = [];
  for (const [name, declaration] of declarationByName.entries()) {
    if (!rangesOverlap(declaration.declarationStart, declaration.statementEnd, localRangeStart, localRangeEnd)) {
      continue;
    }

    const assignedTypes = assignedTypesByName.get(name);
    if (!assignedTypes || !assignedTypes.size) {
      continue;
    }

    const inferredTypes = [...assignedTypes];
    const typeText = declaration.initializerKind === "null"
      ? mergeInferredReturnTypes(inferredTypes, true)
      : mergeInferredReturnTypes(inferredTypes, false);
    if (!typeText || !isValidTypeAnnotationText(typeText)) {
      continue;
    }

    const lineStart = getLineStartOffset(text, declaration.declarationStart);
    const indentMatch = text.slice(lineStart, declaration.declarationStart).match(/^[ \t]*/);
    const indent = indentMatch ? indentMatch[0] : "";
    actions.push({
      title: `Add JSDoc type for ${name}`,
      kind: "quickfix",
      edits: [
        {
          start: offsetBase + lineStart,
          end: offsetBase + lineStart,
          newText: `${indent}/** @type {${typeText}} */\n`,
        },
      ],
    });
  }

  return actions;
}

function isValidObjectPropertyName(name) {
  return typeof name === "string" && /^[$A-Z_a-z][$\w]*$/.test(name);
}

function findAppRoot(filePath) {
  let currentDir = path.dirname(normalizePath(filePath));

  while (true) {
    const hasPages = directoryExists(path.join(currentDir, "pb_hooks", "pages"));
    if (hasPages) {
      return currentDir;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return null;
    }

    currentDir = parentDir;
  }
}

function getSourceAdjacentVirtualFilePath(filePath, suffix) {
  return normalizePath(`${normalizePath(filePath)}.__${suffix}.ts`);
}

function toTypedRequireImportSpecifier(context) {
  if (!context || context.kind !== "require-path" || context.rootKind) {
    return null;
  }

  return context.value ? String(context.value) : null;
}

function flattenDiagnosticMessage(messageText) {
  if (typeof messageText === "string") {
    return messageText;
  }

  const parts = [];
  let current = messageText;

  while (current) {
    parts.push(current.messageText);
    current = current.next || null;
  }

  return parts.join("\n");
}

function getJsvmTypeScriptDiagnosticMessage(diagnostic, documentText, start, end) {
  const identifierName = String(documentText || "").slice(start, end);
  if (UNSUPPORTED_JSVM_GLOBAL_NAMES.has(identifierName)) {
    return `"${identifierName}" is not available in PocketBase JSVM.`;
  }

  return flattenDiagnosticMessage(diagnostic.messageText);
}

function elapsedMilliseconds(startTime) {
  return Number(process.hrtime.bigint() - startTime) / 1e6;
}

const JAVASCRIPT_MIME_TYPES = new Set([
  "text/javascript",
  "application/javascript",
  "application/ecmascript",
  "text/ecmascript",
]);

function shouldCheckClientScriptBlock(attributesText) {
  const attributes = String(attributesText || "");
  const srcMatch = attributes.match(/\bsrc\s*=\s*(['"])([\s\S]*?)\1/i);
  if (srcMatch && String(srcMatch[2] || "").trim()) {
    return false;
  }

  const typeMatch = attributes.match(/\btype\s*=\s*(['"])([\s\S]*?)\1/i);
  if (!typeMatch) {
    return true;
  }

  const typeValue = String(typeMatch[2] || "").trim().toLowerCase();
  return typeValue === "module" || JAVASCRIPT_MIME_TYPES.has(typeValue);
}

function collectClientScriptSyntacticDiagnostics(documentText) {
  const diagnostics = [];

  for (const block of extractScriptBlocks(documentText)) {
    // EJS 출력이 JS 표현식 자체일 수 있어 공백으로 치환하면 정상 코드도 구문 오류가 된다.
    if (block.isServer || !shouldCheckClientScriptBlock(block.attributesText) || block.content.includes("<%")) {
      continue;
    }
    const sourceFile = ts.createSourceFile(
      "pocketpages-client-script.js",
      block.content,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS
    );

    for (const diagnostic of sourceFile.parseDiagnostics || []) {
      if (typeof diagnostic.start !== "number" || typeof diagnostic.length !== "number") {
        continue;
      }

      diagnostics.push({
        code: diagnostic.code,
        category: diagnostic.category,
        message: flattenDiagnosticMessage(diagnostic.messageText),
        start: block.contentStart + diagnostic.start,
        end: block.contentStart + diagnostic.start + diagnostic.length,
      });
    }
  }

  return diagnostics;
}

function toDisplayParts(text, kind = "text") {
  return [{ text: String(text || ""), kind }];
}

function stripUndefinedFromTypeText(typeText) {
  return String(typeText || "")
    .split("|")
    .map((part) => part.trim())
    .filter((part) => part && part !== "undefined")
    .join(" | ") || "any";
}

function mergeTypeTexts(typeTexts) {
  const uniqueTypes = [...new Set((Array.isArray(typeTexts) ? typeTexts : []).filter(Boolean))];
  if (!uniqueTypes.length) {
    return "any";
  }

  if (uniqueTypes.includes("any")) {
    return "any";
  }

  return uniqueTypes.sort().join(" | ");
}

function getLineAndCharacterFromText(text, offset) {
  const sourceFile = ts.createSourceFile("pocketpages-offset-map.ts", String(text || ""), ts.ScriptTarget.Latest, true);
  return sourceFile.getLineAndCharacterOfPosition(offset);
}

function formatIncludeLocalName(local) {
  if (!local || !local.name) {
    return "";
  }

  return `${local.name}${local.optional ? "?" : ""}`;
}

function formatIncludeLocalsSummary(locals, options = {}) {
  const localNames = (Array.isArray(locals) ? locals : [])
    .map((local) => formatIncludeLocalName(local))
    .filter(Boolean);
  if (!localNames.length) {
    return "locals: none inferred";
  }

  const limit = Number.isFinite(options.limit) ? options.limit : 5;
  const visibleNames = localNames.slice(0, limit);
  const overflowCount = localNames.length - visibleNames.length;
  return `locals: ${visibleNames.join(", ")}${overflowCount > 0 ? `, +${overflowCount} more` : ""}`;
}

function getReferenceLocationLabel(appRoot, reference, documentText) {
  const relativeFilePath = toPortablePath(path.relative(appRoot, reference.filePath));
  const offset = typeof reference.start === "number" ? reference.start : 0;
  const { line } = getLineAndCharacterFromText(documentText, offset);
  return `${relativeFilePath}:${line + 1}`;
}

function findNarrowestNodeAtOffset(node, offset) {
  if (!node || offset < node.getFullStart() || offset > node.getEnd()) {
    return null;
  }

  let best = node;
  node.forEachChild((child) => {
    const candidate = findNarrowestNodeAtOffset(child, offset);
    if (candidate) {
      best = candidate;
    }
  });

  return best;
}

function findNarrowestNodeForSpan(node, sourceFile, start, end) {
  if (!node || start < node.getFullStart() || end > node.getEnd()) {
    return null;
  }

  let best = null;
  node.forEachChild((child) => {
    const candidate = findNarrowestNodeForSpan(child, sourceFile, start, end);
    if (candidate) {
      best = candidate;
    }
  });

  if (best) {
    return best;
  }

  return node.getStart(sourceFile) === start && node.getEnd() === end ? node : null;
}

function skipParenthesizedExpression(node) {
  let current = node;
  while (current && ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

function isBodyLikeCallExpression(node) {
  const target = skipParenthesizedExpression(node);
  return (
    !!target &&
    ts.isCallExpression(target) &&
    target.arguments.length === 0 &&
    ts.isIdentifier(target.expression) &&
    (target.expression.text === "body" || target.expression.text === "formData")
  );
}

function collectBindingPatternSpans(bindingPattern, sourceFile, spans) {
  for (const element of bindingPattern.elements) {
    if (ts.isIdentifier(element.name)) {
      spans.push({
        start: element.name.getStart(sourceFile),
        end: element.name.getEnd(),
      });
      continue;
    }

    if (ts.isObjectBindingPattern(element.name) || ts.isArrayBindingPattern(element.name)) {
      collectBindingPatternSpans(element.name, sourceFile, spans);
    }
  }
}

function collectRelaxedBodyDiagnosticSpans(scriptText, options = {}) {
  const sourceFile = options.sourceFile || createSourceFileForText("pocketpages-body-relaxation.ts", scriptText);
  const aliasNames = new Set();
  const spans = [];

  const isRelaxedBodySource = (node) => {
    const target = skipParenthesizedExpression(node);
    return (
      isBodyLikeCallExpression(target) ||
      (!!target && ts.isIdentifier(target) && aliasNames.has(target.text))
    );
  };

  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name) && isRelaxedBodySource(node.initializer)) {
        aliasNames.add(node.name.text);
      }

      if (
        (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) &&
        isRelaxedBodySource(node.initializer)
      ) {
        collectBindingPatternSpans(node.name, sourceFile, spans);
      }
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      isRelaxedBodySource(node.right)
    ) {
      aliasNames.add(node.left.text);
    }

    if (ts.isPropertyAccessExpression(node) && isRelaxedBodySource(node.expression)) {
      spans.push({
        start: node.name.getStart(sourceFile),
        end: node.name.getEnd(),
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return spans;
}

function shouldSuppressDiagnosticForRelaxedBodyAccess(diagnostic, block, relaxedSpans) {
  if (!diagnostic || diagnostic.code !== 2339 || typeof diagnostic.start !== "number" || typeof diagnostic.length !== "number") {
    return false;
  }

  const diagnosticStartInBlock = diagnostic.start - block.preludeLength;
  const diagnosticEndInBlock = diagnosticStartInBlock + diagnostic.length;

  if (diagnosticStartInBlock < 0) {
    return false;
  }

  return relaxedSpans.some((span) => diagnosticStartInBlock >= span.start && diagnosticEndInBlock <= span.end);
}

function collectResolveCallSpansFromScript(scriptText, options = {}) {
  const sourceFile = options.sourceFile || createSourceFileForText("pocketpages-private-resolve.ts", scriptText);
  const offsetBase = Number(options.offsetBase) || 0;
  const spans = [];

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      isPocketPagesCalleeNamed(node.expression, "resolve")
    ) {
      spans.push({
        start: offsetBase + node.expression.getStart(sourceFile),
        end: offsetBase + node.expression.getEnd(),
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return spans;
}

function collectResolveCallSpansFromTemplate(documentText) {
  const spans = [];
  const text = String(documentText || "");
  const serverBlocks = _extractServerBlocks(text);
  const templateBlocks = _extractTemplateCodeBlocks(text)
    .filter((block) =>
      !serverBlocks.some((serverBlock) =>
        block.fullStart >= serverBlock.fullStart &&
        block.fullEnd <= serverBlock.fullEnd
      )
    );

  for (const block of [...serverBlocks, ...templateBlocks]) {
    spans.push(...collectResolveCallSpansFromScript(block.content, {
      offsetBase: block.contentStart,
    }));
  }

  return spans;
}

function isPocketPagesCalleeNamed(expression, name) {
  const target = skipExpressionWrappers(expression);
  if (target && ts.isIdentifier(target) && target.text === name) {
    return true;
  }

  return !!(
    name !== "include" &&
    target &&
    ts.isPropertyAccessExpression(target) &&
    ts.isIdentifier(target.expression) &&
    target.expression.text === "api" &&
    target.name.text === name
  );
}

function rangesOverlap(leftStart, leftEnd, rightStart, rightEnd) {
  return leftEnd >= rightStart && leftStart <= rightEnd;
}

function _getPropertyAccessChain(node) {
  const segments = [];
  let current = node;

  while (current && ts.isPropertyAccessExpression(current)) {
    segments.unshift(current.name.text);
    current = skipExpressionWrappers(current.expression);
  }

  return {
    root: current,
    segments,
  };
}

function getObjectPropertyNameNode(property) {
  if (!property) {
    return null;
  }

  if (ts.isShorthandPropertyAssignment(property)) {
    return property.name;
  }

  if (ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property)) {
    return property.name || null;
  }

  return null;
}

function readObjectPropertyName(property) {
  const nameNode = getObjectPropertyNameNode(property);
  if (!nameNode) {
    return null;
  }

  if (ts.isIdentifier(nameNode) || ts.isStringLiteralLike(nameNode) || ts.isNumericLiteral(nameNode)) {
    return String(nameNode.text);
  }

  return null;
}

function readStringLiteralText(node) {
  const target = skipExpressionWrappers(node);
  return target && ts.isStringLiteralLike(target) ? target.text : null;
}

function isModuleExportsTarget(node) {
  const target = skipExpressionWrappers(node);
  if (!target || !ts.isPropertyAccessExpression(target) || target.name.text !== "exports") {
    return false;
  }

  const root = skipExpressionWrappers(target.expression);
  return !!root && ts.isIdentifier(root) && root.text === "module";
}

function getTopLevelDeclarationsByName(sourceFile) {
  const declarations = new Map();

  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      declarations.set(statement.name.text, statement);
      continue;
    }

    if (!ts.isVariableStatement(statement)) {
      continue;
    }

    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name)) {
        declarations.set(declaration.name.text, declaration);
      }
    }
  }

  return declarations;
}

function resolveFunctionLikeNode(node, declarationsByName, seenNames = new Set()) {
  const target = skipExpressionWrappers(node);
  if (!target) {
    return null;
  }

  if (ts.isFunctionExpression(target) || ts.isArrowFunction(target) || ts.isFunctionDeclaration(target)) {
    return target;
  }

  if (!ts.isIdentifier(target) || seenNames.has(target.text)) {
    return null;
  }

  const declaration = declarationsByName.get(target.text);
  if (!declaration) {
    return null;
  }

  seenNames.add(target.text);

  if (ts.isFunctionDeclaration(declaration)) {
    return declaration;
  }

  if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
    return resolveFunctionLikeNode(declaration.initializer, declarationsByName, seenNames);
  }

  return null;
}

function getPrimaryExportedFunction(sourceFile) {
  const declarationsByName = getTopLevelDeclarationsByName(sourceFile);

  for (const statement of sourceFile.statements) {
    if (!ts.isExpressionStatement(statement)) {
      continue;
    }

    const expression = skipExpressionWrappers(statement.expression);
    if (
      !expression ||
      !ts.isBinaryExpression(expression) ||
      expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !isModuleExportsTarget(expression.left)
    ) {
      continue;
    }

    const handlerFunction = resolveFunctionLikeNode(expression.right, declarationsByName);
    if (handlerFunction) {
      return handlerFunction;
    }
  }

  return null;
}

function walkFunctionLikeBody(functionNode, visit) {
  if (!functionNode || !functionNode.body) {
    return;
  }

  walkStatementContainer(functionNode.body, visit);
}

function walkStatementContainer(containerNode, visit) {
  if (!containerNode) {
    return;
  }

  const walk = (node) => {
    if (!node) {
      return;
    }

    if (node !== containerNode && ts.isFunctionLike(node)) {
      return;
    }

    visit(node);
    ts.forEachChild(node, walk);
  };

  walk(containerNode);
}

function getNextSiblingStatement(statement) {
  if (!statement || !statement.parent || !Array.isArray(statement.parent.statements)) {
    return null;
  }

  const statements = statement.parent.statements;
  const statementIndex = statements.indexOf(statement);
  if (statementIndex === -1) {
    return null;
  }

  for (let index = statementIndex + 1; index < statements.length; index += 1) {
    const candidate = statements[index];
    if (!candidate || ts.isEmptyStatement(candidate)) {
      continue;
    }

    return candidate;
  }

  return null;
}

function isRedirectCallExpression(node) {
  const target = skipExpressionWrappers(node);
  if (!target || !ts.isCallExpression(target)) {
    return false;
  }

  const callee = skipExpressionWrappers(target.expression);
  if (callee && ts.isIdentifier(callee)) {
    return callee.text === "redirect";
  }

  if (!callee || !ts.isPropertyAccessExpression(callee) || callee.name.text !== "redirect") {
    return false;
  }

  const root = skipExpressionWrappers(callee.expression);
  return !!root && ts.isIdentifier(root) && (root.text === "api" || root.text === "response");
}

function isIdentifierCallExpression(node, identifierName) {
  const target = skipExpressionWrappers(node);
  return (
    !!target &&
    ts.isCallExpression(target) &&
    ts.isIdentifier(skipExpressionWrappers(target.expression)) &&
    skipExpressionWrappers(target.expression).text === identifierName
  );
}

function isEmptyObjectLiteralExpression(node) {
  const target = skipExpressionWrappers(node);
  return !!target && ts.isObjectLiteralExpression(target) && target.properties.length === 0;
}

function getRedirectControlStatementContainer(filePath, sourceFile, options = {}) {
  if (options.useTopLevelStatements) {
    return sourceFile;
  }

  if (!isRedirectControlScriptFile(filePath)) {
    return null;
  }

  const handlerFunction = getPrimaryExportedFunction(sourceFile);
  return handlerFunction ? handlerFunction.body : null;
}

function createInsertReturnFix(start) {
  return {
    title: "Add return before redirect()",
    edits: [
      {
        start,
        end: start,
        newText: "return ",
      },
    ],
  };
}

function collectRedirectReturnDiagnostics(filePath, scriptText, options = {}) {
  const sourceFile = options.sourceFile || createSourceFileForText("pocketpages-redirect-control.ts", scriptText);
  const statementContainer = getRedirectControlStatementContainer(filePath, sourceFile, options);
  if (!statementContainer) {
    return [];
  }

  const offsetBase = typeof options.offsetBase === "number" ? options.offsetBase : 0;
  const diagnostics = [];
  walkStatementContainer(statementContainer, (node) => {
    if (!ts.isExpressionStatement(node) || !isRedirectCallExpression(node.expression)) {
      return;
    }

    const nextStatement = getNextSiblingStatement(node);
    if (nextStatement && ts.isReturnStatement(nextStatement)) {
      return;
    }

    diagnostics.push({
      code: "pp-redirect-missing-return",
      category: ts.DiagnosticCategory.Warning,
      message: "Return after redirect() so execution stops explicitly.",
      start: offsetBase + node.expression.getStart(sourceFile),
      end: offsetBase + node.expression.getEnd(),
      fixes: [createInsertReturnFix(offsetBase + node.expression.getStart(sourceFile))],
    });
  });

  return diagnostics;
}

function collectMiddlewareNextDiagnostics(filePath, scriptText, options = {}) {
  if (!isMiddlewareScriptFile(filePath)) {
    return [];
  }

  const sourceFile = options.sourceFile || createSourceFileForText("pocketpages-middleware-next.ts", scriptText);
  const handlerFunction = getPrimaryExportedFunction(sourceFile);
  if (!handlerFunction || handlerFunction.parameters.length < 2 || !ts.isIdentifier(handlerFunction.parameters[1].name)) {
    return [];
  }

  const nextParameter = handlerFunction.parameters[1].name;
  const nextName = nextParameter.text;
  let hasNextCall = false;
  const diagnostics = [];

  walkFunctionLikeBody(handlerFunction, (node) => {
    if (isIdentifierCallExpression(node, nextName)) {
      hasNextCall = true;
    }

    if (!ts.isReturnStatement(node)) {
      return;
    }

    if (!node.expression) {
      diagnostics.push({
        code: "pp-middleware-next-bare-return",
        category: ts.DiagnosticCategory.Warning,
        message: "This +middleware.js branch returns before next() and does not send a response.",
        start: node.getStart(sourceFile),
        end: node.getEnd(),
      });
      return;
    }

    if (!isEmptyObjectLiteralExpression(node.expression)) {
      return;
    }

    diagnostics.push({
      code: "pp-middleware-next-empty-return",
      category: ts.DiagnosticCategory.Warning,
      message: "Returning {} from +middleware.js with next stops the chain without sending a response.",
      start: node.getStart(sourceFile),
      end: node.getEnd(),
    });
  });

  if (!hasNextCall) {
    diagnostics.push({
      code: "pp-middleware-next-missing-call",
      category: ts.DiagnosticCategory.Warning,
      message: "+middleware.js declares next but never calls next(). Call next() to continue, or remove the next parameter.",
      start: nextParameter.getStart(sourceFile),
      end: nextParameter.getEnd(),
    });
  }

  return diagnostics;
}

const TRANSACTION_APP_METHOD_NAMES = new Set([
  "dao",
  "db",
  "delete",
  "findAllCollections",
  "save",
  "saveNoValidate",
  "validate",
]);

function getTransactionAppMethodNames(projectIndex) {
  const methodNames = new Set(TRANSACTION_APP_METHOD_NAMES);
  const collectionMethodNames =
    projectIndex && typeof projectIndex.getCollectionMethodNames === "function"
      ? projectIndex.getCollectionMethodNames()
      : [];

  for (const methodName of collectionMethodNames) {
    if (methodName) {
      methodNames.add(methodName);
    }
  }

  return methodNames;
}

function isTransactionAppReceiverExpression(node, state) {
  const target = skipExpressionWrappers(node);
  if (!target || !ts.isIdentifier(target)) {
    return false;
  }

  if (target.text === "$app") {
    return !state.dollarAppShadowed;
  }

  return !!(state.appReceiverNames && state.appReceiverNames.has(target.text));
}

function getRunInTransactionCallbackAppName(functionNode, state) {
  const parent = functionNode && functionNode.parent;
  if (!parent || !ts.isCallExpression(parent) || parent.arguments[0] !== functionNode) {
    return null;
  }

  const target = skipExpressionWrappers(parent.expression);
  if (
    !target ||
    !ts.isPropertyAccessExpression(target) ||
    target.name.text !== "runInTransaction" ||
    !isTransactionAppReceiverExpression(target.expression, state)
  ) {
    return null;
  }

  const firstParameter = functionNode.parameters && functionNode.parameters[0];
  return firstParameter && ts.isIdentifier(firstParameter.name) ? firstParameter.name.text : "";
}

function isTransactionAppMethodName(methodName, methodNames) {
  return methodNames.has(methodName) || /^find[A-Z]/.test(methodName);
}

function isDollarAppMethodCall(callExpression, methodNames, state) {
  if (!callExpression || !ts.isCallExpression(callExpression)) {
    return null;
  }

  const target = skipExpressionWrappers(callExpression.expression);
  if (!target || !ts.isPropertyAccessExpression(target) || !isTransactionAppMethodName(target.name.text, methodNames)) {
    return null;
  }

  const receiver = skipExpressionWrappers(target.expression);
  if (!receiver || !ts.isIdentifier(receiver) || receiver.text !== "$app" || state.dollarAppShadowed) {
    return null;
  }

  return {
    methodName: target.name.text,
    start: receiver.getStart(state.sourceFile),
    end: receiver.getEnd(),
  };
}

function collectStatementListLexicalDeclarationNames(statements) {
  const names = [];
  for (const statement of statements || []) {
    names.push(...collectLexicalDeclarationNames(statement));
  }
  return names;
}

function applyTransactionLexicalShadowing(state, declaredNames) {
  if (!declaredNames || !declaredNames.length) {
    return state;
  }

  let appReceiverNames = state.appReceiverNames;
  let dollarAppShadowed = state.dollarAppShadowed;
  let transactionAppName = state.transactionAppName;

  for (const declaredName of declaredNames) {
    if (declaredName === "$app") {
      dollarAppShadowed = true;
    }

    if (appReceiverNames && appReceiverNames.has(declaredName)) {
      if (appReceiverNames === state.appReceiverNames) {
        appReceiverNames = new Set(state.appReceiverNames);
      }
      appReceiverNames.delete(declaredName);
    }

    if (transactionAppName && declaredName === transactionAppName) {
      transactionAppName = "";
    }
  }

  if (
    appReceiverNames === state.appReceiverNames &&
    dollarAppShadowed === state.dollarAppShadowed &&
    transactionAppName === state.transactionAppName
  ) {
    return state;
  }

  return {
    ...state,
    appReceiverNames,
    dollarAppShadowed,
    transactionAppName,
  };
}

function collectTransactionAppDiagnostics(projectIndex, scriptText, options = {}) {
  const sourceText = String(scriptText || "");
  if (!sourceText || sourceText.indexOf("runInTransaction") === -1 || sourceText.indexOf("$app") === -1) {
    return [];
  }

  const sourceFile = options.sourceFile || createSourceFileForText("pocketpages-transaction-app.ts", sourceText);
  const methodNames = getTransactionAppMethodNames(projectIndex);
  const diagnostics = [];

  const visit = (node, state) => {
    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      const scopedState = applyTransactionLexicalShadowing(
        state,
        collectStatementListLexicalDeclarationNames(node.statements)
      );
      for (const statement of node.statements || []) {
        visit(statement, scopedState);
      }
      return;
    }

    if (ts.isFunctionLike(node)) {
      const parameterNames = getFunctionParameterNames(node);
      const callbackAppName = getRunInTransactionCallbackAppName(node, state);
      const appReceiverNames = new Set(state.appReceiverNames);
      for (const parameterName of parameterNames) {
        appReceiverNames.delete(parameterName);
      }

      let inTransaction = state.inTransaction;
      let transactionAppName = state.transactionAppName;
      if (callbackAppName !== null) {
        inTransaction = true;
        if (callbackAppName) {
          transactionAppName = callbackAppName;
          appReceiverNames.add(callbackAppName);
        }
      } else if (transactionAppName && parameterNames.includes(transactionAppName)) {
        transactionAppName = "";
      }

      const nextState = {
        ...state,
        appReceiverNames,
        dollarAppShadowed: state.dollarAppShadowed || parameterNames.includes("$app"),
        inTransaction,
        transactionAppName,
      };
      ts.forEachChild(node, (child) => visit(child, nextState));
      return;
    }

    if (state.inTransaction) {
      const methodCall = isDollarAppMethodCall(node, methodNames, state);
      if (methodCall) {
        const transactionAppName = state.transactionAppName || "";
        const fixes = transactionAppName
          ? [
              {
                title: `Replace $app with ${transactionAppName}`,
                edits: [
                  {
                    start: methodCall.start,
                    end: methodCall.end,
                    newText: transactionAppName,
                  },
                ],
              },
            ]
          : undefined;

        diagnostics.push({
          code: "pp-transaction-app",
          category: ts.DiagnosticCategory.Warning,
          message: transactionAppName
            ? `Use ${transactionAppName}.${methodCall.methodName}() inside runInTransaction() instead of $app.${methodCall.methodName}().`
            : `Use the transaction app parameter inside runInTransaction() instead of $app.${methodCall.methodName}().`,
          start: methodCall.start,
          end: methodCall.end,
          fixes,
        });
      }
    }

    ts.forEachChild(node, (child) => visit(child, state));
  };

  visit(sourceFile, {
    appReceiverNames: new Set(),
    dollarAppShadowed: false,
    inTransaction: false,
    sourceFile,
    transactionAppName: "",
  });

  return diagnostics;
}

function collectIncludeContextDiagnostics(scriptText, options = {}) {
  const sourceFile = options.sourceFile || createSourceFileForText("pocketpages-agents-include.ts", scriptText);
  const diagnostics = [];
  const forbiddenNames = new Set(["api", "request", "response", "resolve", "params", "data"]);

  function buildRemoveLocalFix(property, objectLiteral, propertyName) {
    if (!property || !objectLiteral || !objectLiteral.properties) {
      return null;
    }

    const properties = Array.from(objectLiteral.properties);
    const propertyIndex = properties.indexOf(property);
    if (propertyIndex === -1) {
      return null;
    }

    const previousProperty = propertyIndex > 0 ? properties[propertyIndex - 1] : null;
    const nextProperty = propertyIndex < properties.length - 1 ? properties[propertyIndex + 1] : null;
    const propertyStart = property.getStart(sourceFile);
    const propertyEnd = property.getEnd();
    const nextBoundary = nextProperty
      ? nextProperty.getStart(sourceFile)
      : Math.max(propertyEnd, objectLiteral.getEnd() - 1);
    const commaAfterIndex = sourceFile.text.indexOf(",", propertyEnd);
    let start = propertyStart;
    let end = propertyEnd;

    if (commaAfterIndex !== -1 && commaAfterIndex < nextBoundary) {
      if (!nextProperty && previousProperty) {
        start = previousProperty.getEnd();
        end = commaAfterIndex + 1;
      } else {
        start = propertyStart;
        end = nextProperty ? nextProperty.getStart(sourceFile) : commaAfterIndex + 1;
      }
    } else if (previousProperty) {
      start = previousProperty.getEnd();
      end = propertyEnd;
    }

    return {
      title: `Remove local "${propertyName}"`,
      edits: [
        {
          start,
          end,
          newText: "",
        },
      ],
    };
  }

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      isPocketPagesCalleeNamed(node.expression, "include") &&
      node.arguments.length > 1
    ) {
      const localsArgument = skipExpressionWrappers(node.arguments[1]);
      if (localsArgument && ts.isObjectLiteralExpression(localsArgument)) {
        for (const property of localsArgument.properties) {
          const propertyName = readObjectPropertyName(property);
          if (!propertyName || !forbiddenNames.has(propertyName)) {
            continue;
          }

          const nameNode = getObjectPropertyNameNode(property) || property;
          const removeLocalFix = buildRemoveLocalFix(property, localsArgument, propertyName);
          diagnostics.push({
            code: "pp-partial-full-context",
            category: ts.DiagnosticCategory.Warning,
            message: "Do not pass full PocketPages context to partials. Pass only the values the partial uses.",
            start: nameNode.getStart(sourceFile),
            end: nameNode.getEnd(),
            fixes: removeLocalFix ? [removeLocalFix] : undefined,
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return diagnostics;
}

function normalizeRouteRequestPath(routePath) {
  let value = String(routePath || "").trim();
  if (!value || !value.startsWith("/")) {
    return null;
  }

  if (value.startsWith("//")) {
    return null;
  }

  const markerIndex = value.search(/[?#]/);
  if (markerIndex !== -1) {
    value = value.slice(0, markerIndex);
  }

  value = value.replace(/\/+/g, "/");
  if (value.length > 1) {
    value = value.replace(/\/+$/, "");
  }

  return value || "/";
}

function splitRoutePathSuffix(routePath) {
  const value = String(routePath || "");
  const markerIndex = value.search(/[?#]/);
  if (markerIndex === -1) {
    return {
      basePath: value,
      suffix: "",
    };
  }

  return {
    basePath: value.slice(0, markerIndex),
    suffix: value.slice(markerIndex),
  };
}

function getQueryParamName(part) {
  const rawName = String(part || "").split("=")[0];
  try {
    return decodeURIComponent(rawName.replace(/\+/g, " "));
  } catch (_error) {
    return rawName;
  }
}

function removeManualFlashQuery(routePath) {
  const value = String(routePath || "");
  const hashIndex = value.indexOf("#");
  const pathAndQuery = hashIndex === -1 ? value : value.slice(0, hashIndex);
  const hashSuffix = hashIndex === -1 ? "" : value.slice(hashIndex);
  const queryIndex = pathAndQuery.indexOf("?");
  if (queryIndex === -1) {
    return null;
  }

  const basePath = pathAndQuery.slice(0, queryIndex);
  const queryText = pathAndQuery.slice(queryIndex + 1);
  let removed = false;
  const keptParts = [];

  for (const part of queryText.split("&")) {
    if (getQueryParamName(part) === "__flash") {
      removed = true;
      continue;
    }

    if (part) {
      keptParts.push(part);
    }
  }

  if (!removed) {
    return null;
  }

  return `${basePath}${keptParts.length ? `?${keptParts.join("&")}` : ""}${hashSuffix}`;
}

function isDynamicRoutePatternSegment(segment) {
  return /^\[(\.\.\.)?[^\]]+\]$/.test(String(segment || ""));
}

function isCatchAllDynamicRoutePatternSegment(segment) {
  return /^\[\.\.\.[^\]]+\]$/.test(String(segment || ""));
}

function splitNormalizedRouteRequestPath(routePath) {
  const normalizedRoutePath = normalizeRouteRequestPath(routePath);
  if (!normalizedRoutePath || normalizedRoutePath === "/") {
    return [];
  }

  return normalizedRoutePath.slice(1).split("/").filter(Boolean);
}

function getRouteRequestMatchState(routeSegments, requestSegments) {
  const normalizedRouteSegments = Array.isArray(routeSegments) ? routeSegments.filter(Boolean) : [];
  const normalizedRequestSegments = Array.isArray(requestSegments) ? requestSegments.filter(Boolean) : [];
  const dynamicValueGroups = [];
  let requestIndex = 0;
  let dynamicSegmentCount = 0;

  for (let routeIndex = 0; routeIndex < normalizedRouteSegments.length; routeIndex += 1) {
    const routeSegment = normalizedRouteSegments[routeIndex];

    if (isCatchAllDynamicRoutePatternSegment(routeSegment)) {
      if (routeIndex !== normalizedRouteSegments.length - 1) {
        return null;
      }

      dynamicSegmentCount += 1;
      dynamicValueGroups.push(normalizedRequestSegments.slice(requestIndex));
      requestIndex = normalizedRequestSegments.length;
      return {
        dynamicSegmentCount,
        dynamicValueGroups,
        segmentCount: normalizedRouteSegments.length,
      };
    }

    if (requestIndex >= normalizedRequestSegments.length) {
      return null;
    }

    const requestSegment = normalizedRequestSegments[requestIndex];
    if (isDynamicRoutePatternSegment(routeSegment)) {
      dynamicSegmentCount += 1;
      dynamicValueGroups.push([requestSegment]);
    } else if (routeSegment !== requestSegment) {
      return null;
    }

    requestIndex += 1;
  }

  if (requestIndex !== normalizedRequestSegments.length) {
    return null;
  }

  return {
    dynamicSegmentCount,
    dynamicValueGroups,
    segmentCount: normalizedRouteSegments.length,
  };
}

function buildConcreteRoutePathFromSegments(routeSegments, dynamicValueGroups) {
  const normalizedRouteSegments = Array.isArray(routeSegments) ? routeSegments.filter(Boolean) : [];
  const normalizedDynamicValueGroups = Array.isArray(dynamicValueGroups) ? dynamicValueGroups : [];
  const concreteSegments = [];
  let dynamicValueIndex = 0;

  for (const routeSegment of normalizedRouteSegments) {
    if (isCatchAllDynamicRoutePatternSegment(routeSegment)) {
      const valueGroup = normalizedDynamicValueGroups[dynamicValueIndex];
      if (!Array.isArray(valueGroup)) {
        return null;
      }

      for (const segment of valueGroup) {
        if (!segment) {
          continue;
        }
        concreteSegments.push(segment);
      }
      dynamicValueIndex += 1;
      continue;
    }

    if (isDynamicRoutePatternSegment(routeSegment)) {
      const valueGroup = normalizedDynamicValueGroups[dynamicValueIndex];
      if (!Array.isArray(valueGroup) || valueGroup.length !== 1 || !valueGroup[0]) {
        return null;
      }

      concreteSegments.push(valueGroup[0]);
      dynamicValueIndex += 1;
      continue;
    }

    concreteSegments.push(routeSegment);
  }

  if (dynamicValueIndex !== normalizedDynamicValueGroups.length) {
    return null;
  }

  return concreteSegments.length ? `/${concreteSegments.join("/")}` : "/";
}

function getPreferredRouteMethods(routeSource) {
  switch (String(routeSource || "").toLowerCase()) {
    case "action-post":
    case "hx-post":
    case "@post":
      return ["POST", "GET"];
    case "action-get":
      return ["PAGE"];
    case "action":
      return ["POST", "GET"];
    case "hx-put":
    case "@put":
      return ["PUT", "GET"];
    case "hx-delete":
    case "@delete":
      return ["DELETE", "GET"];
    case "hx-patch":
    case "@patch":
      return ["PATCH", "GET"];
    case "href":
    case "redirect":
    case "hx-get":
    case "@get":
    default:
      return ["PAGE"];
  }
}

function normalizeRouteMethod(method) {
  const normalizedMethod = String(method || "PAGE").toUpperCase();
  return normalizedMethod || "PAGE";
}

function getPathContextLabel(context) {
  if (!context) {
    return "PocketPages path";
  }

  if (context.kind === "resolve-path") {
    return "resolve() path";
  }

  if (context.kind === "include-path") {
    return "include() path";
  }

  if (context.kind === "asset-path") {
    return "asset() path";
  }

  if (context.kind === "route-path") {
    return context.routeSource ? `${context.routeSource} path` : "route path";
  }

  return "PocketPages path";
}

function getComparablePathValue(context) {
  if (!context) {
    return "";
  }

  if (context.kind === "route-path") {
    return normalizeRouteRequestPath(context.value) || String(context.value || "").trim();
  }

  if (context.kind === "asset-path") {
    return splitRoutePathSuffix(context.value).basePath;
  }

  if (context.kind === "resolve-path") {
    return String(context.value || "").trim().replace(/^\/+/, "");
  }

  return String(context.value || "").trim();
}

function getPathContextCandidates(projectIndex, filePath, context) {
  if (!context) {
    return [];
  }

  if (context.kind === "resolve-path") {
    return projectIndex.getResolveCandidates(filePath, context.value);
  }

  if (context.kind === "include-path") {
    return projectIndex.getIncludeCandidates(filePath, context.value);
  }

  if (context.kind === "asset-path") {
    return projectIndex.getAssetCandidates(filePath);
  }

  if (context.kind === "route-path") {
    return projectIndex.getRouteCandidates({
      routeSource: context.routeSource,
    });
  }

  return [];
}

function computeLevenshteinDistance(leftText, rightText) {
  const left = String(leftText || "");
  const right = String(rightText || "");
  if (left === right) {
    return 0;
  }

  if (!left.length) {
    return right.length;
  }

  if (!right.length) {
    return left.length;
  }

  const previous = new Array(right.length + 1);
  const current = new Array(right.length + 1);

  for (let index = 0; index <= right.length; index += 1) {
    previous[index] = index;
  }

  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    current[0] = leftIndex;

    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const substitutionCost = left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1;
      current[rightIndex] = Math.min(
        previous[rightIndex] + 1,
        current[rightIndex - 1] + 1,
        previous[rightIndex - 1] + substitutionCost
      );
    }

    for (let index = 0; index <= right.length; index += 1) {
      previous[index] = current[index];
    }
  }

  return previous[right.length];
}

function getBasenameLike(value) {
  return String(value || "")
    .split("/")
    .filter(Boolean)
    .pop() || "";
}

function getSuggestedPathCandidates(context, candidates, limit = 3) {
  const requestValue = getComparablePathValue(context);
  const normalizedRequest = requestValue.toLowerCase();
  if (!normalizedRequest) {
    return [];
  }

  const requestBaseName = getBasenameLike(normalizedRequest);
  const threshold = Math.max(2, Math.ceil(normalizedRequest.length * 0.2));

  return (Array.isArray(candidates) ? candidates : [])
    .map((candidate) => {
      const candidateValue = context.kind === "route-path"
        ? normalizeRouteRequestPath(candidate.value) || String(candidate.value || "").trim()
        : String(candidate.value || "").trim();
      const normalizedCandidate = candidateValue.toLowerCase();
      const candidateBaseName = getBasenameLike(normalizedCandidate);
      let score = computeLevenshteinDistance(normalizedRequest, normalizedCandidate);

      if (candidateBaseName && candidateBaseName === requestBaseName) {
        score -= 2;
      }
      if (normalizedCandidate.includes(normalizedRequest) || normalizedRequest.includes(normalizedCandidate)) {
        score -= 1;
      }

      return {
        ...candidate,
        value: candidateValue,
        score,
      };
    })
    .filter((candidate) => {
      const normalizedCandidate = String(candidate.value || "").toLowerCase();
      const candidateBaseName = getBasenameLike(normalizedCandidate);
      const sharesLeadingCharacter = normalizedCandidate[0] === normalizedRequest[0];
      return (
        (candidate.score <= threshold && sharesLeadingCharacter) ||
        normalizedCandidate.startsWith(normalizedRequest) ||
        normalizedRequest.startsWith(normalizedCandidate) ||
        (candidateBaseName && candidateBaseName === requestBaseName)
      );
    })
    .sort((left, right) => {
      if (left.score !== right.score) {
        return left.score - right.score;
      }

      if (left.value.length !== right.value.length) {
        return left.value.length - right.value.length;
      }

      return String(left.value || "").localeCompare(String(right.value || ""));
    })
    .slice(0, limit);
}

/**
 * include() local 이름 오타 후보를 고른다.
 * @param {string} requestedName
 * @param {string[]} candidateNames
 * @param {number} [limit]
 * @returns {string[]}
 */
function getSuggestedIdentifierCandidates(requestedName, candidateNames, limit = 3) {
  const normalizedRequestedName = String(requestedName || "").trim().toLowerCase();
  if (!normalizedRequestedName) {
    return [];
  }

  const threshold = Math.max(1, Math.ceil(normalizedRequestedName.length * 0.34));

  return [...new Set(Array.isArray(candidateNames) ? candidateNames.filter(Boolean) : [])]
    .map((candidateName) => {
      const normalizedCandidateName = String(candidateName || "").trim().toLowerCase();
      let score = computeLevenshteinDistance(normalizedRequestedName, normalizedCandidateName);

      if (
        normalizedCandidateName.startsWith(normalizedRequestedName) ||
        normalizedRequestedName.startsWith(normalizedCandidateName)
      ) {
        score -= 1;
      }

      return {
        candidateName: String(candidateName),
        normalizedCandidateName,
        score,
      };
    })
    .filter((candidate) => {
      if (!candidate.normalizedCandidateName) {
        return false;
      }

      return (
        candidate.score <= threshold &&
        candidate.normalizedCandidateName[0] === normalizedRequestedName[0]
      ) || candidate.normalizedCandidateName.startsWith(normalizedRequestedName);
    })
    .sort((left, right) => {
      if (left.score !== right.score) {
        return left.score - right.score;
      }

      if (left.candidateName.length !== right.candidateName.length) {
        return left.candidateName.length - right.candidateName.length;
      }

      return left.candidateName.localeCompare(right.candidateName);
    })
    .slice(0, limit)
    .map((candidate) => candidate.candidateName);
}

function createSchemaReplacementFixes(requestedName, candidateNames, start, end) {
  if (typeof start !== "number" || typeof end !== "number" || end < start) {
    return undefined;
  }

  const suggestions = getSuggestedIdentifierCandidates(requestedName, candidateNames);
  if (!suggestions.length) {
    return undefined;
  }

  return suggestions.map((candidateName) => ({
    title: `Replace with "${candidateName}"`,
    edits: [
      {
        start,
        end,
        newText: candidateName,
      },
    ],
  }));
}

function buildSuggestedReplacementValue(context, candidateValue) {
  if (!context) {
    return candidateValue;
  }

  if (context.kind === "route-path" || context.kind === "asset-path") {
    const { suffix } = splitRoutePathSuffix(context.value);
    return `${candidateValue}${suffix}`;
  }

  return candidateValue;
}

/**
 * null/undefined 비교에서 검사하는 식별자 이름을 읽는다.
 * @param {ts.Node | undefined | null} node
 * @returns {string | null}
 */
function getOptionalGuardIdentifierName(node) {
  const target = skipExpressionWrappers(node);
  if (!target) {
    return null;
  }

  if (ts.isIdentifier(target)) {
    return target.text;
  }

  if (ts.isTypeOfExpression(target)) {
    const expressionTarget = skipExpressionWrappers(target.expression);
    return expressionTarget && ts.isIdentifier(expressionTarget) ? expressionTarget.text : null;
  }

  return null;
}

/**
 * optional local guard에 쓰인 이름을 수집한다.
 * @param {ts.SourceFile} sourceFile
 * @returns {Set<string>}
 */
function collectOptionalGuardNames(sourceFile) {
  const names = new Set();

  const isNullishLiteral = (node) => {
    const target = skipExpressionWrappers(node);
    return (
      !!target &&
      ((ts.isIdentifier(target) && target.text === "undefined") || target.kind === ts.SyntaxKind.NullKeyword)
    );
  };

  const rememberGuardedIdentifiers = (node) => {
    const target = skipExpressionWrappers(node);
    if (!target) {
      return;
    }

    if (ts.isIdentifier(target)) {
      names.add(target.text);
      return;
    }

    if (ts.isPrefixUnaryExpression(target) && target.operator === ts.SyntaxKind.ExclamationToken) {
      rememberGuardedIdentifiers(target.operand);
      return;
    }

    if (ts.isBinaryExpression(target)) {
      if (
        target.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        target.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        target.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      ) {
        rememberGuardedIdentifiers(target.left);
        rememberGuardedIdentifiers(target.right);
      }
    }
  };

  const visit = (node) => {
    if (ts.isTypeOfExpression(node)) {
      const guardedName = getOptionalGuardIdentifierName(node.expression);
      if (guardedName) {
        names.add(guardedName);
      }
    }

    if (ts.isBinaryExpression(node)) {
      const leftName = getOptionalGuardIdentifierName(node.left);
      const rightName = getOptionalGuardIdentifierName(node.right);

      if (leftName && isNullishLiteral(node.right)) {
        names.add(leftName);
      }

      if (rightName && isNullishLiteral(node.left)) {
        names.add(rightName);
      }
    }

    if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)) {
      rememberGuardedIdentifiers(node.expression);
    }

    if (ts.isForStatement(node) && node.condition) {
      rememberGuardedIdentifiers(node.condition);
    }

    if (ts.isConditionalExpression(node)) {
      rememberGuardedIdentifiers(node.condition);
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return names;
}

function resolvePathContextTargetWithIndex(projectIndex, filePath, context) {
  if (!context) {
    return null;
  }

  if (context.kind === "resolve-path") {
    return projectIndex.resolveResolveTarget(filePath, context.value);
  }

  if (context.kind === "include-path") {
    return projectIndex.resolveIncludeTarget(filePath, context.value);
  }

  if (context.kind === "asset-path") {
    return projectIndex.resolveAssetTarget(filePath, context.value);
  }

  if (context.kind === "route-path") {
    const routeTarget = projectIndex.resolveRouteTarget(filePath, context.value, {
      routeSource: context.routeSource,
    });
    if (routeTarget) {
      return routeTarget;
    }

    if (shouldRoutePathResolveAsset(context)) {
      return projectIndex.resolveAssetTarget(filePath, splitRoutePathSuffix(context.value).basePath);
    }
  }

  return null;
}

function shouldRoutePathResolveAsset(context) {
  return !!context &&
    context.kind === "route-path" &&
    String(context.routeSource || "").toLowerCase() === "href";
}

function shouldRoutePathUseAssetDiagnostics(context) {
  if (!shouldRoutePathResolveAsset(context)) {
    return false;
  }

  const { basePath } = splitRoutePathSuffix(context.value);
  return String(basePath || "").startsWith("/assets/") || !!path.extname(String(basePath || ""));
}

function getUnresolvedPathDiagnosticKind(context) {
  if (shouldRoutePathUseAssetDiagnostics(context)) {
    return "asset-path";
  }

  return context && context.kind ? context.kind : "";
}

function collectUnresolvedPathDiagnostics(projectIndex, filePath, documentText, options = {}) {
  const diagnostics = [];
  const pathContexts = Array.isArray(options.pathContexts) ? options.pathContexts : collectPathContexts(documentText, { filePath });

  for (const context of pathContexts) {
    if (context.kind === "resolve-path" && /^\/?_private\//.test(context.value)) {
      continue;
    }

    if (context.kind === "route-path" && (context.isDynamic || context.value.startsWith("//"))) {
      continue;
    }

    const targetFilePath = resolvePathContextTargetWithIndex(projectIndex, filePath, context);
    if (targetFilePath) {
      continue;
    }

    const diagnosticKind = getUnresolvedPathDiagnosticKind(context);
    const candidates = diagnosticKind === "asset-path"
      ? projectIndex.getAssetCandidates(filePath)
      : getPathContextCandidates(projectIndex, filePath, context);
    const suggestedCandidates = getSuggestedPathCandidates(context, candidates);
    const fixes = suggestedCandidates.map((candidate) => ({
      title: `Replace with "${candidate.value}"`,
      edits: [
        {
          start: context.start,
          end: context.end,
          newText: buildSuggestedReplacementValue(context, candidate.value),
        },
      ],
    }));

    const label = getPathContextLabel({ ...context, kind: diagnosticKind });
    const message = suggestedCandidates.length
      ? `${label} "${context.value}" was not found. Did you mean "${suggestedCandidates[0].value}"?`
      : `${label} "${context.value}" was not found.`;

    diagnostics.push({
      code:
        diagnosticKind === "resolve-path"
          ? "pp-unresolved-resolve-path"
          : diagnosticKind === "include-path"
            ? "pp-unresolved-include-path"
            : diagnosticKind === "asset-path"
              ? "pp-unresolved-asset-path"
            : "pp-unresolved-route-path",
      category: ts.DiagnosticCategory.Warning,
      message,
      start: context.start,
      end: context.end,
      fixes,
    });
  }

  return diagnostics;
}

function collectAgentsRuleDiagnostics(projectIndex, filePath, documentText, options = {}) {
  const diagnostics = [];
  const analysisText = typeof options.analysisText === "string"
    ? options.analysisText
    : isEjsFile(filePath)
      ? buildTemplateVirtualText(documentText)
      : documentText;
  const analysisSourceFile = options.analysisSourceFile || null;
  const pathContexts = Array.isArray(options.pathContexts) ? options.pathContexts : collectPathContexts(documentText, { filePath });
  const routeParamNames = projectIndex.getRouteParamEntries(filePath).map((entry) => entry.name);

  for (const diagnostic of collectParamsFlowDiagnostics(analysisText, routeParamNames, { sourceFile: analysisSourceFile })) {
    diagnostics.push(diagnostic);
  }

  for (const diagnostic of collectIncludeContextDiagnostics(analysisText, { sourceFile: analysisSourceFile })) {
    diagnostics.push(diagnostic);
  }

  for (const diagnostic of collectUnresolvedPathDiagnostics(projectIndex, filePath, documentText, { pathContexts })) {
    diagnostics.push(diagnostic);
  }

  for (const diagnostic of collectUnsupportedNodeBuiltinRequireDiagnostics(filePath, documentText)) {
    diagnostics.push(diagnostic);
  }

  for (const diagnostic of collectJsvmRuntimeDiagnostics(analysisText, { sourceFile: analysisSourceFile })) {
    diagnostics.push(diagnostic);
  }

  if (isSchemaSupportOnlyHookScriptFile(projectIndex.appRoot, filePath)) {
    for (const diagnostic of collectHookHandlerCaptureDiagnostics(documentText, {
      sourceFile: analysisSourceFile,
    })) {
      diagnostics.push(diagnostic);
    }
  }

  for (const diagnostic of collectRedirectReturnDiagnostics(filePath, analysisText, { sourceFile: analysisSourceFile })) {
    diagnostics.push(diagnostic);
  }

  for (const diagnostic of collectMiddlewareNextDiagnostics(filePath, analysisText, { sourceFile: analysisSourceFile })) {
    diagnostics.push(diagnostic);
  }

  for (const diagnostic of collectTransactionAppDiagnostics(projectIndex, analysisText, { sourceFile: analysisSourceFile })) {
    diagnostics.push(diagnostic);
  }

  for (const context of pathContexts) {
    if (context.kind === "resolve-path" && /^\/?_private\//.test(context.value)) {
      diagnostics.push({
        code: "pp-resolve-private-prefix",
        category: ts.DiagnosticCategory.Warning,
        message: "resolve() paths should be relative to _private. Remove the _private prefix.",
        start: context.start,
        end: context.end,
        fixes: [
          {
            title: "Remove _private prefix",
            edits: [
              {
                start: context.start,
                end: context.end,
                newText: context.value.replace(/^\/?_private\//, ""),
              },
            ],
          },
        ],
      });
    }

    if (context.kind === "route-path" && /(?:\?|&)__flash=/.test(context.value)) {
      const fixedRoutePath = removeManualFlashQuery(context.value);
      diagnostics.push({
        code: "pp-manual-flash-query",
        category: ts.DiagnosticCategory.Warning,
        message: "Do not build __flash in the URL. Use redirect(path, { message }).",
        start: context.start,
        end: context.end,
        fixes: fixedRoutePath === null
          ? undefined
          : [
              {
                title: "Remove __flash query",
                edits: [
                  {
                    start: context.start,
                    end: context.end,
                    newText: fixedRoutePath,
                  },
                ],
              },
            ],
      });
    }
  }

  return diagnostics;
}

function buildSchemaFieldDiagnostic(projectIndex, filePathOrContext, contextOrAnalysisText, analysisTextOrOffsetBase, offsetBase = 0) {
  const hasExplicitFilePath = typeof filePathOrContext === "string";
  const filePath = hasExplicitFilePath ? filePathOrContext : "";
  const context = hasExplicitFilePath ? contextOrAnalysisText : filePathOrContext;
  const analysisText = hasExplicitFilePath ? analysisTextOrOffsetBase : contextOrAnalysisText;
  const effectiveOffsetBase = hasExplicitFilePath
    ? offsetBase
    : typeof analysisTextOrOffsetBase === "number"
      ? analysisTextOrOffsetBase
      : 0;

  if (!context || typeof analysisText !== "string") {
    return null;
  }

  const reference = projectIndex.inferCollectionReference(
    context.receiverExpression,
    analysisText,
    context.start,
    { filePath }
  );

  if (!reference || projectIndex.hasField(reference.collectionName, context.value)) {
    return null;
  }

  // Schema field diagnostics should stay conservative. Medium-confidence
  // collection guesses are useful for completion, but too noisy for editor
  // warnings on generic names like row/item/entry.
  if (reference.confidence !== "high") {
    return null;
  }

  return {
    code: "pp-schema-field",
    category: ts.DiagnosticCategory.Warning,
    message: `Unknown field "${context.value}" for collection "${reference.collectionName}".`,
    start: effectiveOffsetBase + context.start,
    end: effectiveOffsetBase + context.end,
    fixes: createSchemaReplacementFixes(
      context.value,
      projectIndex.getFieldNames(reference.collectionName),
      effectiveOffsetBase + context.start,
      effectiveOffsetBase + context.end
    ),
  };
}

function extractTypedCollectionName(typeText, typeName) {
  if (!typeText || !typeName) {
    return null;
  }

  const escapedTypeName = String(typeName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(typeText).match(new RegExp(`\\b${escapedTypeName}<"([^"]+)"`));
  return match ? match[1] : null;
}

function isPocketPagesAppTypeText(typeText) {
  const text = String(typeText || "");
  return /\bpocketbase\.PocketBase\b/.test(text) || /\bPocketBase\b/.test(text) || /\bcore\.App\b/.test(text);
}

function buildSchemaCollectionDiagnostic(context, offsetBase = 0, options = {}) {
  return {
    code: "pp-schema-collection",
    category: ts.DiagnosticCategory.Warning,
    message: `Unknown PocketBase collection "${context.value}" in ${context.methodName}().`,
    start: offsetBase + context.start,
    end: offsetBase + context.end,
    fixes: createSchemaReplacementFixes(
      context.value,
      options.collectionNames,
      offsetBase + context.start,
      offsetBase + context.end
    ),
  };
}

function dedupeDiagnostics(diagnostics) {
  const uniqueDiagnostics = new Map();

  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.code}:${diagnostic.category}:${diagnostic.start}:${diagnostic.end}:${diagnostic.message}`;
    if (!uniqueDiagnostics.has(key)) {
      uniqueDiagnostics.set(key, diagnostic);
    }
  }

  return [...uniqueDiagnostics.values()];
}

function toDiagnosticRegion(region) {
  if (!region || typeof region !== "object") {
    return null;
  }

  const sourceStart = Number(region.sourceStart);
  const sourceEnd = Number(region.sourceEnd);
  if (!Number.isFinite(sourceStart) || !Number.isFinite(sourceEnd) || sourceEnd < sourceStart) {
    return null;
  }

  return {
    id: String(region.id || `${region.kind || "region"}:${sourceStart}:${sourceEnd}`),
    kind: String(region.kind || "region"),
    contentHash: String(region.contentHash || region.virtualTextHash || ""),
    dirty: region.dirty === true,
    sourceStart,
    sourceEnd,
    fullStart: Number.isFinite(Number(region.fullStart)) ? Number(region.fullStart) : sourceStart,
    fullEnd: Number.isFinite(Number(region.fullEnd)) ? Number(region.fullEnd) : sourceEnd,
  };
}

function createRegionSetIdentity(regions, options = {}) {
  const includeOffsets = options.includeOffsets === true;
  return (Array.isArray(regions) ? regions : [])
    .map(toDiagnosticRegion)
    .filter(Boolean)
    .map((region) => [
      region.kind,
      region.id,
      region.contentHash,
      includeOffsets ? `${region.sourceStart}-${region.sourceEnd}` : "",
    ].join(":"))
    .join("|") || "none";
}

function findContainingRegion(regions, start, end) {
  return (Array.isArray(regions) ? regions : [])
    .map(toDiagnosticRegion)
    .filter(Boolean)
    .find((region) => start >= region.sourceStart && end <= region.sourceEnd) || null;
}

function containsOffset(region, offset) {
  return (
    region &&
    Number.isFinite(Number(offset)) &&
    Number(offset) >= region.sourceStart &&
    Number(offset) <= region.sourceEnd
  );
}

function orderBlocksForPreferredDiagnostics(blocks, getRegion, preferredOffset) {
  const normalizedBlocks = Array.isArray(blocks) ? blocks : [];
  if (!Number.isFinite(Number(preferredOffset))) {
    return normalizedBlocks.map((block) => ({
      block,
      region: typeof getRegion === "function" ? getRegion(block) : null,
    }));
  }

  const offset = Number(preferredOffset);
  return normalizedBlocks
    .map((block, index) => {
      const region = typeof getRegion === "function" ? getRegion(block) : null;
      return {
        block,
        region,
        index,
        preferred:
          containsOffset(region, offset) ||
          (
            block &&
            Number.isFinite(Number(block.contentStart)) &&
            Number.isFinite(Number(block.contentEnd)) &&
            offset >= Number(block.contentStart) &&
            offset <= Number(block.contentEnd)
          ),
      };
    })
    .sort((left, right) => {
      if (left.preferred !== right.preferred) {
        return left.preferred ? -1 : 1;
      }

      return left.index - right.index;
    });
}

function remapDiagnosticRangeByRegions(diagnostic, previousRegions, currentRegions) {
  if (
    !diagnostic ||
    typeof diagnostic.start !== "number" ||
    typeof diagnostic.end !== "number"
  ) {
    return diagnostic;
  }

  const previousRegion = findContainingRegion(previousRegions, diagnostic.start, diagnostic.end);
  if (!previousRegion) {
    return diagnostic;
  }

  const currentRegion = (Array.isArray(currentRegions) ? currentRegions : [])
    .map(toDiagnosticRegion)
    .filter(Boolean)
    .find((region) =>
      region.id === previousRegion.id &&
      region.contentHash === previousRegion.contentHash
    );
  if (!currentRegion) {
    return diagnostic;
  }

  const delta = currentRegion.sourceStart - previousRegion.sourceStart;
  if (!delta) {
    return diagnostic;
  }

  const remapEdit = (edit) => {
    if (
      !edit ||
      typeof edit.start !== "number" ||
      typeof edit.end !== "number" ||
      edit.start < previousRegion.sourceStart ||
      edit.end > previousRegion.sourceEnd
    ) {
      return edit;
    }

    return {
      ...edit,
      start: edit.start + delta,
      end: edit.end + delta,
    };
  };

  return {
    ...diagnostic,
    start: diagnostic.start + delta,
    end: diagnostic.end + delta,
    fixes: Array.isArray(diagnostic.fixes)
      ? diagnostic.fixes.map((fix) => ({
          ...fix,
          edits: Array.isArray(fix.edits) ? fix.edits.map(remapEdit) : fix.edits,
        }))
      : diagnostic.fixes,
  };
}

const completionFeatureHandlers = createCompletionFeatureHandlers({
  createSourceFileForText,
  elapsedMilliseconds,
  getAnalysisContextAtOffset,
  getPathContextAtOffset,
  getScriptCollectionContext,
  getScriptFieldContext,
  getScriptSchemaContextAtOffset,
  ts,
});
const diagnosticsFeatureHandlers = createDiagnosticsFeatureHandlers({
  collectClientScriptSyntacticDiagnostics,
  collectPathContexts,
  collectResolveCallSpansFromScript,
  collectResolveCallSpansFromTemplate,
  collectSchemaContexts,
  createDocumentAnalysis,
  dedupeDiagnostics,
  elapsedMilliseconds,
  normalizePath,
  rangesOverlap,
});
const navigationFeatureHandlers = createNavigationFeatureHandlers({
  collectPathContexts,
  collectStaticRequireCallContexts,
  getPathContextAtOffset,
  getRequirePathContextAtOffset,
  getNewNameError,
  normalizePath,
});

class ProjectLanguageService {
  constructor(appRoot, options = {}) {
    this.appRoot = appRoot;
    this.projectIndex = new PocketPagesProjectIndex(appRoot);
    this.projectVersion = 0;
    this.staticFilesInitialized = false;
    this.documentSnapshotManager = new DocumentSnapshotManager({ normalizePath });
    this.staticFiles = this.documentSnapshotManager.staticFiles;
    this.virtualFiles = this.documentSnapshotManager.virtualFiles;
    this.documentSnapshots = this.documentSnapshotManager.sourceDocuments;
    this.preparedDocumentStates = this.documentSnapshotManager.preparedDocuments;
    this.includePreludeStack = new Set();
    this.externalDependencyRevision = 0;
    this.moduleResolutionsInvalid = false;
    this.documentOverrides = new Map();
    this.includeContractCache = new Map();
    this.includeContractSourceFileCache = new Map();
    this.includeContractSourceFileAmbientKey = null;
    this.includeCallEntriesCache = new Map();
    this.includePreludeCache = new Map();
    this.includeLocalsRevisionByTarget = new Map();
    this.includeCallerCodeSignatures = new Map();
    this.scriptDependencyCache = new Map();
    this.includeModuleRevision = 0;
    this.schemaTypePreludeCache = null;
    this.resolveModuleReturnTypeCache = new Map();
    this.scriptSchemaDiagnosticsCache = new Map();
    this.schemaAppReceiverTypeCache = new Map();

    this.activeCancellationState = null;

    this.documentRegistry = options.documentRegistry || ts.createDocumentRegistry();
    this.languageService = ts.createLanguageService(this.createHost(), this.documentRegistry);
  }

  runWithCancellationProbe(shouldCancel, fn) {
    if (typeof shouldCancel !== "function") {
      return fn();
    }

    const previousState = this.activeCancellationState;
    this.activeCancellationState = {
      shouldCancel,
      lastPollMs: -Infinity,
      lastResult: false,
    };
    try {
      return fn();
    } finally {
      this.activeCancellationState = previousState;
    }
  }

  isTypeScriptCancellationRequested() {
    const state = this.activeCancellationState;
    if (!state || typeof state.shouldCancel !== "function") {
      return false;
    }

    if (state.lastResult) {
      return true;
    }

    const currentMs = nowMilliseconds();
    if (currentMs - state.lastPollMs < CANCELLATION_POLL_INTERVAL_MS) {
      return false;
    }

    state.lastPollMs = currentMs;
    state.lastResult = !!state.shouldCancel();
    return state.lastResult;
  }

  /**
   * 요청 취소 옵션을 확인합니다.
   * @param {{ shouldCancel?: () => boolean }} options 요청 옵션
   * @returns {boolean} 취소 여부
   */
  shouldCancelOperation(options = {}) {
    return !!(options && typeof options.shouldCancel === "function" && options.shouldCancel());
  }

  /**
   * TypeScript 호출에 취소 probe를 연결합니다.
   * @param {{ shouldCancel?: () => boolean }} options 요청 옵션
   * @param {() => any} fn 실행할 작업
   * @param {any} fallback 취소 시 반환값
   * @returns {any} 작업 결과
   */
  runCancellableTypeScriptOperation(options = {}, fn, fallback = null) {
    const shouldCancel =
      options && typeof options.shouldCancel === "function"
        ? options.shouldCancel
        : null;
    try {
      return this.runWithCancellationProbe(shouldCancel, () => fn());
    } catch (error) {
      if (isOperationCanceledException(error)) {
        return fallback;
      }
      throw error;
    }
  }

  upsertDocumentSnapshot(filePath, text, options = {}) {
    return this.documentSnapshotManager.upsertSourceDocument(filePath, text, options);
  }

  getDocumentSnapshot(filePath) {
    return this.documentSnapshotManager.getSourceDocument(filePath);
  }

  getDocumentSnapshotForText(filePath, text) {
    return this.documentSnapshotManager.getSourceDocumentForText(filePath, text);
  }

  getDocumentSnapshotId(filePath, text = null) {
    return this.documentSnapshotManager.getSourceDocumentIdentity(filePath, text);
  }

  getDocumentSnapshotIdentity(filePath, text = null) {
    return this.getDocumentSnapshotId(filePath, text);
  }

  isPreparedDocumentStateCurrent(preparedState, filePath, documentText) {
    if (!preparedState) {
      return false;
    }

    return (
      preparedState.contextIdentity === this.getPreparedContextIdentity(filePath) &&
      this.documentSnapshotManager.isPreparedDocumentStateCurrent(preparedState, filePath, documentText)
    );
  }

  /**
   * 문서 텍스트 밖에서 가상 코드 prelude를 바꾸는 상태를 식별합니다.
   * @param {string} filePath 준비한 문서 경로
   * @returns {string} 문맥 식별자
   */
  getPreparedContextIdentity(filePath) {
    return `structure:${this.projectIndex.pagesStructureVersion}|${this.getIncludeLocalsRevisionIdentity(filePath)}`;
  }

  setDocumentOverride(filePath, text, options = {}) {
    const normalizedFilePath = normalizePath(filePath);
    const currentText = typeof text === "string" ? text : "";
    this.upsertDocumentSnapshot(normalizedFilePath, currentText, options);
    const previousText = this.documentOverrides.get(normalizedFilePath);
    if (isScriptFile(normalizedFilePath)) {
      this.upsertStaticFileText(normalizedFilePath, currentText);
    }
    if (previousText === currentText) {
      return;
    }

    const previousIncludeTargets = this.collectPreviousIncludeTargets(normalizedFilePath);
    this.documentOverrides.set(normalizedFilePath, currentText);
    this.projectIndex.invalidateContentForFile(normalizedFilePath);
    this.includeCallEntriesCache.delete(normalizedFilePath);
    this.bumpIncludeLocalsRevisions(normalizedFilePath, previousIncludeTargets, currentText);
    if (isScriptFile(normalizedFilePath)) {
      this.includeModuleRevision += 1;
    }
    this.includeContractCache.delete(normalizedFilePath);
    this.resolveModuleReturnTypeCache.delete(normalizedFilePath);
    this.schemaAppReceiverTypeCache.clear();
    this.projectVersion += 1;
  }

  clearDocumentOverride(filePath) {
    const normalizedFilePath = normalizePath(filePath);
    let changed = false;
    const override = this.documentOverrides.get(normalizedFilePath);
    if (typeof override === "string" && isEjsFile(normalizedFilePath) && !fileExists(normalizedFilePath)) {
      const targets = this.collectIncludeTargetsFromText(normalizedFilePath, toAnalysisText(normalizedFilePath, override));
      this.bumpIncludeLocalsRevisions(normalizedFilePath, targets, null);
    }
    if (this.documentOverrides.delete(normalizedFilePath)) {
      changed = true;
    }
    if (this.documentSnapshotManager.deleteSourceDocument(normalizedFilePath)) {
      changed = true;
    }
    if (this.documentSnapshotManager.clearPreparedDocumentState(normalizedFilePath)) {
      changed = true;
    }
    if (this.clearVirtualFilesForSource(normalizedFilePath)) {
      changed = true;
    }
    if (!changed) {
      return false;
    }

    this.projectIndex.invalidateContentForFile(normalizedFilePath);
    this.includeCallEntriesCache.delete(normalizedFilePath);
    this.includeContractCache.delete(normalizedFilePath);
    this.includePreludeCache.delete(normalizedFilePath);
    this.resolveModuleReturnTypeCache.delete(normalizedFilePath);
    this.scriptSchemaDiagnosticsCache.delete(normalizedFilePath);
    this.schemaAppReceiverTypeCache.clear();
    if (isScriptFile(normalizedFilePath)) {
      this.ensureStaticFile(normalizedFilePath);
      this.includeModuleRevision += 1;
    }
    this.projectVersion += 1;
    return true;
  }

  resetCaches() {
    // Files outside the app are not part of any other identity, so every reset starts a new revision.
    this.externalDependencyRevision += 1;
    this.moduleResolutionsInvalid = true;
    this.includeContractCache.clear();
    this.includeContractSourceFileCache.clear();
    this.includeContractSourceFileAmbientKey = null;
    this.includeCallEntriesCache.clear();
    this.includePreludeCache.clear();
    this.includePreludeStack.clear();
    this.scriptDependencyCache.clear();
    this.schemaTypePreludeCache = null;
    this.resolveModuleReturnTypeCache.clear();
    this.scriptSchemaDiagnosticsCache.clear();
    this.schemaAppReceiverTypeCache.clear();
    this.staticFilesInitialized = false;
    this.documentSnapshotManager.clearTsFileStates();
    this.documentSnapshotManager.clearSourceDocuments();
    this.documentSnapshotManager.clearPreparedDocumentStates();
    this.projectIndex.resetCaches();
    this.projectVersion += 1;
    // Restore unsaved modules now: documents are resynced one by one, and a partial
    // resynced before an open module would otherwise cache types from the file on disk.
    for (const [filePath, text] of this.documentOverrides) {
      if (isScriptFile(filePath)) {
        this.upsertStaticFileText(filePath, text);
      }
    }
  }

  dispose() {
    this.documentOverrides.clear();
    this.resetCaches();
    if (this.languageService && typeof this.languageService.dispose === "function") {
      this.languageService.dispose();
    }
  }

  clearVirtualFilesForSource(filePath) {
    return this.documentSnapshotManager.deleteVirtualFileStatesForSource(filePath);
  }

  isExternalDependencyChange(change) {
    // A created or deleted file can change module resolution even if TypeScript never read it.
    return change.type !== "change" || this.documentSnapshotManager.hasDiskFileState(change.filePath);
  }

  // TypeScript reuses the old program's module resolution for unchanged files, including failed lookups,
  // so a file that appears or moves is only found again once the resolutions are marked invalid.
  consumeInvalidModuleResolutions() {
    const invalid = this.moduleResolutionsInvalid;
    this.moduleResolutionsInvalid = false;
    return () => invalid;
  }

  invalidateManagedFile(filePath, options = {}) {
    const normalizedFilePath = normalizePath(filePath);
    const changeType = typeof options.type === "string" ? options.type : "change";
    const pagesRootPath = normalizePath(path.join(this.appRoot, "pb_hooks", "pages"));
    const schemaPath = normalizePath(path.join(this.appRoot, "pb_schema.json"));
    const pbTypesPath = normalizePath(path.join(this.appRoot, "pb_data", "types.d.ts"));
    const globalsPath = normalizePath(path.join(this.appRoot, "pocketpages-globals.d.ts"));
    const serviceTypesPath = normalizePath(path.join(this.appRoot, "types.d.ts"));
    const isAppTypeFile =
      normalizedFilePath === schemaPath ||
      normalizedFilePath === pbTypesPath ||
      normalizedFilePath === globalsPath ||
      normalizedFilePath === serviceTypesPath;
    const isPagesPath =
      normalizedFilePath === pagesRootPath ||
      normalizedFilePath.startsWith(`${pagesRootPath}/`);
    const isSchemaOnlyHookScript =
      isSchemaSupportOnlyHookScriptFile(this.appRoot, normalizedFilePath);
    const isPageAssetCandidate =
      isPagesPath &&
      !this.projectIndex.isPagesCodeFile(normalizedFilePath) &&
      this.projectIndex.isAssetCandidateFile(normalizedFilePath);

    if (
      isPageAssetCandidate &&
      (changeType === "create" || changeType === "delete")
    ) {
      const changed = this.projectIndex.invalidateAssetForFile(normalizedFilePath);
      return changed ? "asset" : "noop";
    }

    if (
      isPagesPath &&
      this.projectIndex.isExcludedRouteExposedPagesScriptFile(normalizedFilePath)
    ) {
      return "noop";
    }

    if (
      isPagesPath &&
      changeType === "change" &&
      !this.projectIndex.isPagesCodeFile(normalizedFilePath) &&
      this.projectIndex.isAssetCandidateFile(normalizedFilePath)
    ) {
      return "noop";
    }

    if (isPageAssetCandidate) {
      const changed = this.projectIndex.invalidateAssetForFile(normalizedFilePath);
      return changed ? "asset" : "noop";
    }

    if (isAppTypeFile) {
      this.resetCaches();
      return "reset";
    }

    let changed = isPagesPath || isSchemaOnlyHookScript;
    const isStructureChange =
      (isPagesPath || isSchemaOnlyHookScript) &&
      (changeType === "create" || changeType === "delete");

    if (isStructureChange) {
      this.scriptDependencyCache.clear();
      if (isScriptFile(normalizedFilePath)) {
        this.moduleResolutionsInvalid = true;
      }
    }
    const previousIncludeTargets = isPagesPath ? this.collectPreviousIncludeTargets(normalizedFilePath) : null;
    if (isPagesPath) {
      if (isStructureChange) {
        this.projectIndex.invalidateStructureForFile(normalizedFilePath);
      } else {
        this.projectIndex.invalidateContentForFile(normalizedFilePath);
      }
    }
    if (isPagesPath && isScriptFile(normalizedFilePath) && !this.documentOverrides.has(normalizedFilePath)) {
      this.includeModuleRevision += 1;
    }
    if (previousIncludeTargets && !this.documentOverrides.has(normalizedFilePath)) {
      this.bumpIncludeLocalsRevisions(
        normalizedFilePath,
        previousIncludeTargets,
        changeType === "delete" || !fileExists(normalizedFilePath) ? null : readFileText(normalizedFilePath)
      );
    }

    if (this.documentSnapshotManager.deleteSourceDocument(normalizedFilePath)) {
      changed = true;
    }

    if (this.documentSnapshotManager.clearPreparedDocumentState(normalizedFilePath)) {
      changed = true;
    }

    if (this.staticFiles.has(normalizedFilePath)) {
      this.ensureStaticFile(normalizedFilePath);
      changed = true;
    }

    if (this.documentSnapshotManager.invalidateDiskFileState(normalizedFilePath)) {
      changed = true;
    }

    if (this.clearVirtualFilesForSource(normalizedFilePath)) {
      changed = true;
    }

    if (this.scriptSchemaDiagnosticsCache.delete(normalizedFilePath)) {
      changed = true;
    }

    if (this.includeContractCache.delete(normalizedFilePath)) {
      changed = true;
    }

    if (this.includeCallEntriesCache.delete(normalizedFilePath)) {
      changed = true;
    }

    if (this.resolveModuleReturnTypeCache.delete(normalizedFilePath)) {
      changed = true;
    }

    if (changed) {
      this.schemaAppReceiverTypeCache.clear();
    }

    if (changed) {
      this.projectVersion += 1;
    }

    if (!changed) {
      return "noop";
    }

    return isStructureChange ? "structure" : "partial";
  }

  getDocumentOverride(filePath) {
    return this.documentOverrides.get(normalizePath(filePath));
  }

  getDocumentText(filePath) {
    const normalizedFilePath = normalizePath(filePath);
    if (this.documentOverrides.has(normalizedFilePath)) {
      return this.documentOverrides.get(normalizedFilePath);
    }

    return readFileText(normalizedFilePath);
  }

  getPagesCodeOverrides(extraOverrides = {}) {
    return this.getPagesCodeOverridesExcluding([], extraOverrides);
  }

  getSchemaSupportOnlyHookScriptFiles() {
    const hooksRoot = normalizePath(path.join(this.appRoot, "pb_hooks"));
    const pagesRoot = normalizePath(path.join(hooksRoot, "pages"));
    if (!directoryExists(hooksRoot)) {
      return [];
    }

    const files = [];
    const pendingDirectories = [hooksRoot];
    while (pendingDirectories.length) {
      const dirPath = pendingDirectories.pop();
      if (!dirPath) {
        continue;
      }

      let entries = [];
      try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch (_error) {
        continue;
      }

      for (const entry of entries) {
        const absolutePath = normalizePath(path.join(dirPath, entry.name));
        if (entry.isDirectory()) {
          if (isSameOrChildPath(pagesRoot, absolutePath)) {
            continue;
          }
          pendingDirectories.push(absolutePath);
          continue;
        }

        if (
          entry.isFile() &&
          isSchemaSupportOnlyHookScriptFile(this.appRoot, absolutePath)
        ) {
          files.push({
            filePath: absolutePath,
          });
        }
      }
    }

    return files.sort((left, right) => left.filePath.localeCompare(right.filePath));
  }

  getRequireCallerCodeFiles() {
    const filesByPath = new Map();
    for (const entry of this.projectIndex.getPagesCodeFiles()) {
      if (entry && entry.filePath) {
        filesByPath.set(normalizePath(entry.filePath), {
          filePath: normalizePath(entry.filePath),
        });
      }
    }

    for (const entry of this.getSchemaSupportOnlyHookScriptFiles()) {
      if (entry && entry.filePath) {
        filesByPath.set(normalizePath(entry.filePath), {
          filePath: normalizePath(entry.filePath),
        });
      }
    }

    return [...filesByPath.values()].sort((left, right) => left.filePath.localeCompare(right.filePath));
  }

  getPagesCodeOverridesExcluding(excludedFilePaths = [], extraOverrides = {}) {
    const overrides = {};
    const excludedFilePathSet = new Set(
      (Array.isArray(excludedFilePaths) ? excludedFilePaths : [excludedFilePaths])
        .filter(Boolean)
        .map((filePath) => normalizePath(filePath))
    );

    for (const entry of this.projectIndex.getPagesCodeFiles()) {
      const filePath = normalizePath(entry.filePath);
      if (excludedFilePathSet.has(filePath)) {
        continue;
      }
      if (this.documentOverrides.has(filePath)) {
        overrides[filePath] = this.documentOverrides.get(filePath);
      }
    }

    for (const [filePath, text] of Object.entries(extraOverrides || {})) {
      if (typeof text === "string") {
        overrides[normalizePath(filePath)] = text;
      }
    }

    return overrides;
  }

  getDocumentSnapshotToken(filePath) {
    const normalizedFilePath = normalizePath(filePath);
    if (this.documentOverrides.has(normalizedFilePath)) {
      const documentSnapshot = this.getDocumentSnapshot(normalizedFilePath);
      return documentSnapshot && documentSnapshot.snapshotId
        ? documentSnapshot.snapshotId
        : this.getDocumentTextIdentity(normalizedFilePath, this.documentOverrides.get(normalizedFilePath));
    }

    const identity = readSmallFileIdentity(normalizedFilePath);
    return identity.exists ? `disk:${identity.mtimeMs}:${identity.size}:${identity.hash}` : "missing";
  }

  getDocumentTextIdentity(filePath, documentText) {
    return (
      this.getDocumentSnapshotIdentity(filePath, documentText) ||
      `text:${String(documentText || "").length}:${hashText(documentText)}`
    );
  }

  getVirtualFileIdentity(fileName) {
    const normalizedFileName = normalizePath(fileName);
    const state = this.getFileState(normalizedFileName);
    return state ? `${normalizedFileName}@${state.version}` : `${normalizedFileName}@missing`;
  }

  getPreparedVirtualLaneIdentity(filePath, documentText, lane) {
    const preparedState = this.getPreparedDocumentState(filePath);
    if (!this.isPreparedDocumentStateCurrent(preparedState, filePath, documentText)) {
      return "prepared:missing";
    }

    if (preparedState.kind === "script" && lane === "server") {
      return preparedState.script && preparedState.script.fileName
        ? this.getVirtualFileIdentity(preparedState.script.fileName)
        : "script:missing";
    }

    if (preparedState.kind !== "ejs") {
      return "prepared:not-ejs";
    }

    if (lane === "server") {
      const serverBlocks = Array.isArray(preparedState.serverBlocks)
        ? preparedState.serverBlocks
        : [];
      return serverBlocks.length
        ? serverBlocks.map((block) => this.getVirtualFileIdentity(block.fileName)).join("|")
        : "server:none";
    }

    if (lane === "template") {
      return preparedState.template && preparedState.template.fileName
        ? this.getVirtualFileIdentity(preparedState.template.fileName)
        : "template:missing";
    }

    return "prepared:unknown";
  }

  getPreparedRegionGraph(filePath, documentText) {
    const preparedState = this.getPreparedDocumentState(filePath);
    if (!this.isPreparedDocumentStateCurrent(preparedState, filePath, documentText)) {
      return null;
    }

    return preparedState && preparedState.regionGraph
      ? preparedState.regionGraph
      : null;
  }

  getDiagnosticsLaneMetadata(filePath, documentText, options = {}) {
    return runStatEpoch(() => this.computeDiagnosticsLaneMetadata(filePath, documentText, options));
  }

  computeDiagnosticsLaneMetadata(filePath, documentText, options = {}) {
    const normalizedFilePath = normalizePath(filePath);
    const graph = this.getPreparedRegionGraph(normalizedFilePath, documentText);
    const regions = graph && Array.isArray(graph.regions) ? graph.regions : [];
    const serverRegions = regions.filter((region) => region && region.kind === "server-script");
    const templateRegions = regions.filter((region) => region && region.kind === "template-block");
    const templateDependencyRegions = serverRegions.map(toDiagnosticRegion).filter(Boolean);
    const templateDependencyRegionIdentity = createRegionSetIdentity(templateDependencyRegions, {
      includeOffsets: false,
    });
    const pathRegions = [];
    const semanticMode = options.includeSemanticDiagnostics === false ? "syntactic" : "semantic";
    const typeScriptMode = options.includeTypeScriptDiagnostics === false ? "no-ts" : "ts";
    const tsDependencyIdentity = [
      typeScriptMode,
      semanticMode,
      `schema-type:${this.getSchemaTypeIdentity()}`,
      `structure:${this.projectIndex.pagesStructureVersion}`,
      `ambient:${this.getAmbientSnapshotKey()}`,
      this.getIncludeLocalsRevisionIdentity(normalizedFilePath),
      this.getTypeScriptDependencyIdentity(normalizedFilePath, documentText),
    ].join("|");

    if (options.includeProjectRuleDiagnostics !== false) {
      for (const context of collectPathContexts(documentText, { filePath: normalizedFilePath })) {
        pathRegions.push({
          id: `path:${context.kind}:${context.start}:${context.value}`,
          kind: `path:${context.kind}`,
          contentHash: hashText(`${context.kind}:${context.value}:${context.routeSource || ""}`),
          sourceStart: context.start,
          sourceEnd: context.end,
          fullStart: context.start,
          fullEnd: context.end,
        });
      }
    }

    return {
      server: {
        regions: serverRegions.map(toDiagnosticRegion).filter(Boolean),
        dependencyIdentity: tsDependencyIdentity,
      },
      template: {
        regions: templateRegions.map(toDiagnosticRegion).filter(Boolean),
        dependencyRegions: templateDependencyRegions,
        dependencyIdentity: `${tsDependencyIdentity}|server-regions:${templateDependencyRegionIdentity}`,
      },
      "project-rule:agents": {
        regions: [
          ...serverRegions.map(toDiagnosticRegion).filter(Boolean),
          ...templateRegions.map(toDiagnosticRegion).filter(Boolean),
          ...pathRegions.map(toDiagnosticRegion).filter(Boolean),
        ],
      },
      "project-rule:include-callers": {
        regions: pathRegions
          .filter((region) => region.kind === "path:include-path")
          .map(toDiagnosticRegion)
          .filter(Boolean),
      },
    };
  }

  getDiagnosticsRegionLaneIdentity(metadata, options = {}) {
    if (!metadata || typeof metadata !== "object") {
      return "regions:none";
    }

    const regionIdentity = createRegionSetIdentity(metadata.regions, {
      includeOffsets: options.includeOffsets === true,
    });
    const dependencyIdentity = createRegionSetIdentity(metadata.dependencyRegions, {
      includeOffsets: false,
    });
    return `regions:${regionIdentity}|deps:${dependencyIdentity}`;
  }

  remapReusableLaneDiagnostics(lane, diagnostics, previousMetadata, currentMetadata) {
    const previousRegions = previousMetadata && Array.isArray(previousMetadata.regions)
      ? previousMetadata.regions
      : [];
    const currentRegions = currentMetadata && Array.isArray(currentMetadata.regions)
      ? currentMetadata.regions
      : [];

    if (!previousRegions.length || !currentRegions.length) {
      return Array.isArray(diagnostics) ? diagnostics.slice() : [];
    }

    return (Array.isArray(diagnostics) ? diagnostics : [])
      .map((diagnostic) => remapDiagnosticRangeByRegions(diagnostic, previousRegions, currentRegions));
  }

  getReusableRegionDiagnostics(_lane, currentRegion, previousDiagnostics, previousMetadata, currentMetadata) {
    const normalizedCurrentRegion = toDiagnosticRegion(currentRegion);
    if (!normalizedCurrentRegion) {
      return null;
    }

    if (
      !previousMetadata ||
      !currentMetadata ||
      previousMetadata.dependencyIdentity !== currentMetadata.dependencyIdentity
    ) {
      return null;
    }

    const previousRegions = Array.isArray(previousMetadata.regions)
      ? previousMetadata.regions.map(toDiagnosticRegion).filter(Boolean)
      : [];
    const previousRegion = previousRegions.find((region) =>
      region.id === normalizedCurrentRegion.id &&
      region.contentHash === normalizedCurrentRegion.contentHash
    );
    if (!previousRegion) {
      return null;
    }

    const containedDiagnostics = (Array.isArray(previousDiagnostics) ? previousDiagnostics : [])
      .filter((diagnostic) =>
        findContainingRegion([previousRegion], diagnostic && diagnostic.start, diagnostic && diagnostic.end)
      );
    return containedDiagnostics.map((diagnostic) =>
      remapDiagnosticRangeByRegions(diagnostic, [previousRegion], [normalizedCurrentRegion])
    );
  }

  getSchemaDiagnosticsIdentity() {
    const schemaState = this.projectIndex.getSchemaState();
    return [
      "schema",
      schemaState && schemaState.schemaPath ? normalizePath(schemaState.schemaPath) : "missing",
      schemaState && schemaState.mtimeMs !== undefined ? schemaState.mtimeMs : "0",
      schemaState && schemaState.size !== undefined ? schemaState.size : "0",
      schemaState && schemaState.hash !== undefined ? `hash:${schemaState.hash}` : "hash:0",
      `content:${this.projectIndex.pagesContentVersion}`,
    ].join(":");
  }

  getSchemaTypeIdentity() {
    const schemaState = this.projectIndex.getSchemaState();
    return [
      "schema",
      schemaState && schemaState.schemaPath ? normalizePath(schemaState.schemaPath) : "missing",
      schemaState && schemaState.mtimeMs !== undefined ? schemaState.mtimeMs : "0",
      schemaState && schemaState.size !== undefined ? schemaState.size : "0",
      schemaState && schemaState.hash !== undefined ? `hash:${schemaState.hash}` : "hash:0",
    ].join(":");
  }

  collectScriptDependencies(filePath, analysisText) {
    const normalizedFilePath = normalizePath(filePath);
    const dependencies = [];

    if (!/resolve|require|\\u/.test(analysisText)) {
      return dependencies;
    }
    const sourceFile = createSourceFileForText("pocketpages-dependencies.js", analysisText);
    for (const requestPath of collectResolveRequestPaths(analysisText, { sourceFile })) {
      const targetFilePath = this.projectIndex.resolveResolveTarget(normalizedFilePath, requestPath);
      if (targetFilePath && isScriptFile(targetFilePath)) {
        dependencies.push(normalizePath(targetFilePath));
      }
    }

    for (const requireContext of collectStaticRequireCallContexts(analysisText, { sourceFile })) {
      const targetFilePath = this.projectIndex.resolveRequireTarget(
        normalizedFilePath,
        requireContext.value,
        requireContext
      );
      if (targetFilePath && isScriptFile(targetFilePath)) {
        dependencies.push(normalizePath(targetFilePath));
      }
    }

    return dependencies;
  }

  getDirectScriptDependencies(filePath, token, documentText) {
    const cached = this.scriptDependencyCache.get(filePath);
    const structureVersion = this.projectIndex.pagesStructureVersion;
    if (cached && cached.token === token && cached.structureVersion === structureVersion) {
      return cached.dependencies;
    }

    const text = documentText ?? this.getDocumentOverride(filePath) ?? readSmallFileIdentity(filePath).text;
    const dependencies = this.collectScriptDependencies(filePath, toAnalysisText(filePath, text));
    this.scriptDependencyCache.set(filePath, { token, structureVersion, dependencies });
    return dependencies;
  }

  getScriptDependencyTokens(filePath, token, documentText) {
    const visited = new Set([filePath]);
    const pending = [...this.getDirectScriptDependencies(filePath, token, documentText)];
    const tokens = [];
    while (pending.length) {
      const target = pending.pop();
      if (visited.has(target)) {
        continue;
      }
      visited.add(target);
      const targetToken = this.getDocumentSnapshotToken(target);
      tokens.push(`${target}:${targetToken}`);
      if (targetToken !== "missing" && !/\/(?:node_modules|vendor)\/|\.min\.[cm]?js$/i.test(target)) {
        pending.push(...this.getDirectScriptDependencies(target, targetToken));
      }
    }
    return tokens.sort();
  }

  getIncludeCallerDependencyKey(callerFilePath, callerToken) {
    return this.getScriptDependencyTokens(normalizePath(callerFilePath), callerToken).join(",");
  }

  getTypeScriptDependencyIdentity(filePath, documentText) {
    const normalizedFilePath = normalizePath(filePath);
    const token = this.getDocumentTextIdentity(normalizedFilePath, documentText);
    const dependencyTokens = this.getScriptDependencyTokens(normalizedFilePath, token, documentText);

    if (isEjsFile(normalizedFilePath) && isPrivatePagesFile(normalizedFilePath)) {
      dependencyTokens.push(`include-locals:${this.projectIndex.pagesContentVersion}`);
    }

    return dependencyTokens.length ? `ts-deps:${dependencyTokens.join("|")}` : "ts-deps:none";
  }

  getDiagnosticsLaneResultIds(filePath, documentText, options = {}) {
    return runStatEpoch(() => this.computeDiagnosticsLaneResultIds(filePath, documentText, options));
  }

  computeDiagnosticsLaneResultIds(filePath, documentText, options = {}) {
    const normalizedFilePath = normalizePath(filePath);
    const sourceIdentity = this.getDocumentTextIdentity(normalizedFilePath, documentText);
    const laneMetadata =
      options.laneMetadata && typeof options.laneMetadata === "object"
        ? options.laneMetadata
        : this.getDiagnosticsLaneMetadata(normalizedFilePath, documentText, options);
    const sourceLane = `source:${sourceIdentity}`;
    const schemaIdentity = this.getSchemaDiagnosticsIdentity();
    const schemaLane = `${sourceLane}|${schemaIdentity}`;
    const structureLane = `structure:${this.projectIndex.pagesStructureVersion}`;
    const assetLane = `assets:${this.projectIndex.pagesAssetVersion}`;
    const pagesContentLane = `pages:${this.projectIndex.pagesContentVersion}`;
    const typeScriptDependencyLane = laneMetadata.server.dependencyIdentity;
    const preparedServerLane = `prepared-server:${this.getPreparedVirtualLaneIdentity(normalizedFilePath, documentText, "server")}`;
    const preparedTemplateLane = `prepared-template:${this.getPreparedVirtualLaneIdentity(normalizedFilePath, documentText, "template")}`;
    const serverRegionLane = this.getDiagnosticsRegionLaneIdentity(laneMetadata.server);
    const templateRegionLane = this.getDiagnosticsRegionLaneIdentity(laneMetadata.template);
    const projectRuleAgentsLane = isScriptFile(normalizedFilePath)
      ? sourceLane
      : this.getDiagnosticsRegionLaneIdentity(laneMetadata["project-rule:agents"]);
    const projectRuleIncludeCallersLane = this.getDiagnosticsRegionLaneIdentity(laneMetadata["project-rule:include-callers"]);

    return {
      "client-syntax": sourceLane,
      "private-resolve": `${sourceLane}|${pagesContentLane}`,
      server:
        options.includeServerBlockDiagnostics === false
          ? "disabled"
          : ["server", serverRegionLane, preparedServerLane, typeScriptDependencyLane, assetLane].join("|"),
      template:
        options.includeTemplateDiagnostics === false
          ? "disabled"
          : ["template", templateRegionLane, preparedTemplateLane, typeScriptDependencyLane, assetLane].join("|"),
      "script-schema":
        options.includeScriptSchemaDiagnostics === false
          ? "disabled"
          : schemaLane,
      "project-rule:agents":
        options.includeProjectRuleDiagnostics === false
          ? "disabled"
          : `${projectRuleAgentsLane}|${structureLane}|${assetLane}|${schemaIdentity}`,
      "project-rule:include-callers":
        options.includeProjectRuleDiagnostics === false
          ? "disabled"
          : `${projectRuleIncludeCallersLane}|${pagesContentLane}`,
      "project-rule":
        options.includeProjectRuleDiagnostics === false
          ? "disabled"
          : [
              "project-rule",
              projectRuleAgentsLane,
              projectRuleIncludeCallersLane,
              structureLane,
              assetLane,
              pagesContentLane,
              schemaIdentity,
            ].join("|"),
    };
  }

  getDiagnosticsResultId(filePath, documentText, options = {}) {
    const laneResultIds =
      options.laneResultIds && typeof options.laneResultIds === "object"
        ? options.laneResultIds
        : this.getDiagnosticsLaneResultIds(filePath, documentText, options);
    return crypto.createHash("sha256").update(JSON.stringify(laneResultIds)).digest("base64url");
  }

  getAmbientSnapshotKey() {
    return getStatEpochCachedValue("ambient-snapshot-key", normalizePath(this.appRoot), () => {
      const filePaths = [
        ...getAppAmbientTypeFiles(this.appRoot),
        this.projectIndex.getSchemaState().schemaPath,
      ].filter((filePath, index, items) => filePath && items.indexOf(filePath) === index);

      return filePaths
        .map((filePath) => {
          const normalizedFilePath = normalizePath(filePath);
          const identity = readSmallFileIdentity(normalizedFilePath);
          return identity.exists
            ? `${normalizedFilePath}:${identity.mtimeMs}:${identity.size}:${identity.hash}`
            : `${normalizedFilePath}:missing`;
        })
        .concat(`external:${this.externalDependencyRevision}`)
        .join("|");
    });
  }

  getPreludeSnapshotKey(filePath, analysisText = "", options = {}) {
    const currentAnalysisText = String(analysisText || "");
    const normalizedFilePath = normalizePath(filePath);
    const includeLocalsIdentity =
      !options.skipIncludeLocals && isEjsFile(normalizedFilePath) && isPrivatePagesFile(normalizedFilePath)
        ? `include-locals:content:${this.projectIndex.pagesContentVersion}`
        : options.skipIncludeLocals
          ? "include-locals:skip"
          : "include-locals:none";
    return [
      "prelude",
      normalizedFilePath,
      `analysis:${currentAnalysisText.length}:${hashText(currentAnalysisText)}`,
      `ambient:${this.getAmbientSnapshotKey()}`,
      `structure:${this.projectIndex.pagesStructureVersion}`,
      includeLocalsIdentity,
      options.skipResolveTypePrelude ? "resolve-types:skip" : "resolve-types:on",
    ].join("|");
  }

  getTemplatePreludeSnapshotKey(filePath, metadata = {}) {
    const normalizedFilePath = normalizePath(filePath);
    const serverRegions = (Array.isArray(metadata.serverBlocks) ? metadata.serverBlocks : [])
      .map((block) => `server:${block.index}:${hashText(block.content)}`);
    const templateRegions = (Array.isArray(metadata.templateRegionBlocks) ? metadata.templateRegionBlocks : [])
      .map((region) => `${region.id}:${region.contentHash}`);
    return [
      "template-prelude",
      normalizedFilePath,
      `code:${serverRegions.join("|")}`,
      `template:${templateRegions.join("|")}`,
      `ambient:${this.getAmbientSnapshotKey()}`,
      `structure:${this.projectIndex.pagesStructureVersion}`,
      this.getIncludeLocalsRevisionIdentity(normalizedFilePath),
      "resolve-types:on",
    ].join("|");
  }

  collectIncludeTargetsFromText(filePath, analysisText) {
    const targets = new Set();
    if (typeof analysisText !== "string") {
      return targets;
    }

    for (const entry of this.getIncludeCallEntries(filePath, analysisText)) {
      const targetFilePath = this.projectIndex.resolveIncludeTarget(filePath, entry.requestPath);
      if (targetFilePath) {
        targets.add(normalizePath(targetFilePath));
      }
    }
    return targets;
  }

  collectPreviousIncludeTargets(filePath) {
    const targets = new Set();
    if (!isEjsFile(filePath)) {
      return targets;
    }

    const indexedLocals = this.projectIndex.includeLocalsCache;
    if (indexedLocals && indexedLocals.byTargetFile) {
      for (const [targetFilePath, targetState] of indexedLocals.byTargetFile) {
        if (targetState.callSites.some((callSite) => normalizePath(callSite.callerFilePath) === filePath)) {
          targets.add(targetFilePath);
        }
      }
    }

    const cachedEntries = this.includeCallEntriesCache.get(filePath);
    if (cachedEntries) {
      for (const entry of cachedEntries.entries) {
        const targetFilePath = this.projectIndex.resolveIncludeTarget(filePath, entry.requestPath);
        if (targetFilePath) {
          targets.add(normalizePath(targetFilePath));
        }
      }
    }
    return targets;
  }

  bumpIncludeLocalsRevisions(filePath, previousTargets, nextText) {
    if (!isEjsFile(filePath)) {
      return;
    }

    const analysisText = typeof nextText === "string" ? toAnalysisText(filePath, nextText) : null;
    if (analysisText === null) {
      this.includeCallerCodeSignatures.delete(filePath);
    } else {
      const codeSignature = hashText(analysisText.replace(/\s+/g, " "));
      if (this.includeCallerCodeSignatures.get(filePath) === codeSignature) {
        return;
      }
      this.includeCallerCodeSignatures.set(filePath, codeSignature);
    }

    // Set iteration also visits targets added below, so nested partials are bumped once each.
    const targets = new Set([...previousTargets, ...this.collectIncludeTargetsFromText(filePath, analysisText)]);
    for (const targetFilePath of targets) {
      if (targetFilePath !== filePath && (this.documentOverrides.has(targetFilePath) || fileExists(targetFilePath))) {
        const targetText = toAnalysisText(targetFilePath, this.getDocumentText(targetFilePath));
        for (const nestedTarget of this.collectIncludeTargetsFromText(targetFilePath, targetText)) {
          targets.add(nestedTarget);
        }
      }
      this.includeLocalsRevisionByTarget.set(
        targetFilePath,
        (this.includeLocalsRevisionByTarget.get(targetFilePath) || 0) + 1
      );
    }
  }

  getIncludeLocalsRevisionIdentity(filePath) {
    const normalizedFilePath = normalizePath(filePath);
    if (!isEjsFile(normalizedFilePath) || !isPrivatePagesFile(normalizedFilePath)) {
      return "include-locals:none";
    }

    return `include-locals:${this.includeLocalsRevisionByTarget.get(normalizedFilePath) || 0}:${this.includeModuleRevision}`;
  }

  getIncludeCallEntries(filePath, analysisText) {
    const normalizedFilePath = normalizePath(filePath);
    const cachedEntry = this.includeCallEntriesCache.get(normalizedFilePath);
    if (cachedEntry && cachedEntry.analysisText === analysisText) {
      return cachedEntry.entries;
    }

    const entries = collectIncludeCallEntries(filePath, analysisText);
    this.includeCallEntriesCache.set(normalizedFilePath, {
      analysisText,
      entries,
    });
    return entries;
  }

  getCachedIncludeLocalBindingMap(targetFilePath) {
    if (!this.projectIndex.includeLocalsCache) {
      return null;
    }

    const targetState = this.projectIndex.includeLocalsCache.byTargetFile.get(normalizePath(targetFilePath));
    if (!targetState) {
      return null;
    }

    const localsByName = new Map();
    const callSiteCount = targetState.callSites.length;
    for (const callSite of targetState.callSites) {
      for (const local of callSite.locals || []) {
        let state = localsByName.get(local.name);
        if (!state) {
          state = {
            presenceCount: 0,
            typeTexts: new Set(),
          };
          localsByName.set(local.name, state);
        }

        state.presenceCount += 1;
        state.typeTexts.add(local.typeText || "any");
      }
    }

    const bindingMap = new Map();
    for (const [name, state] of localsByName.entries()) {
      let typeText = mergeTypeTexts([...state.typeTexts]);
      if (state.presenceCount < callSiteCount) {
        typeText = mergeTypeTexts([typeText, "undefined"]);
      }

      bindingMap.set(name, typeText);
    }

    return bindingMap;
  }

  createHost() {
    const consumeInvalidModuleResolutions = () => this.consumeInvalidModuleResolutions();
    return {
      // TypeScript reads this property once each time it synchronizes the program.
      get hasInvalidatedResolutions() {
        return consumeInvalidModuleResolutions();
      },
      getCompilationSettings: () => COMPILER_OPTIONS,
      getCancellationToken: () => ({
        isCancellationRequested: () => this.isTypeScriptCancellationRequested(),
      }),
      getScriptFileNames: () => this.documentSnapshotManager.getTsFileNames(),
      getScriptVersion: (fileName) => this.documentSnapshotManager.getScriptVersion(fileName),
      getScriptSnapshot: (fileName) => this.documentSnapshotManager.getScriptSnapshot(fileName),
      getCurrentDirectory: () => this.appRoot,
      getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
      fileExists: (fileName) => this.hasFile(fileName),
      readFile: (fileName) => this.readFile(fileName),
      directoryExists: (dirPath) => statDirectoryExists(dirPath),
      getDirectories: (dirPath) => ts.sys.getDirectories(dirPath),
      readDirectory: (dirPath, extensions, exclude, include, depth) => ts.sys.readDirectory(dirPath, extensions, exclude, include, depth),
      realpath: (fileName) => (ts.sys.realpath ? ts.sys.realpath(fileName) : fileName),
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      getNewLine: () => ts.sys.newLine,
      getProjectVersion: () => String(this.projectVersion),
    };
  }

  getFileState(fileName) {
    return this.documentSnapshotManager.getManagedTsFileState(fileName);
  }

  hasFile(fileName) {
    return this.documentSnapshotManager.hasFile(fileName);
  }

  readFile(fileName) {
    return this.documentSnapshotManager.readFile(fileName);
  }

  ensureStaticFile(filePath) {
    const resolvedPath = normalizePath(filePath);
    const overrideText = this.documentOverrides.get(resolvedPath);
    if (typeof overrideText === "string") {
      this.upsertStaticFileText(resolvedPath, overrideText);
      return;
    }

    if (!fileExists(resolvedPath)) {
      if (this.documentSnapshotManager.deleteStaticFileState(resolvedPath)) {
        this.projectVersion += 1;
      }
      return;
    }

    const stats = statSyncCached(resolvedPath);
    const text = fs.readFileSync(resolvedPath, "utf8");
    const previous = this.staticFiles.get(resolvedPath);

    if (previous && previous.mtimeMs === stats.mtimeMs && previous.text === text) {
      return;
    }

    this.documentSnapshotManager.setStaticFileState(resolvedPath, {
      text,
      mtimeMs: stats.mtimeMs,
    });
    this.projectVersion += 1;
  }

  upsertStaticFileText(filePath, text) {
    const resolvedPath = normalizePath(filePath);
    const previous = this.staticFiles.get(resolvedPath);

    if (previous && previous.text === text) {
      return;
    }

    this.documentSnapshotManager.setStaticFileState(resolvedPath, {
      text,
      mtimeMs: previous ? previous.mtimeMs : 0,
    });
    this.projectVersion += 1;
  }

  refreshStaticFiles(options = {}) {
    if (options.skipStaticRefresh === true && this.staticFilesInitialized) {
      return;
    }

    for (const filePath of getAppAmbientTypeFiles(this.appRoot)) {
      this.ensureStaticFile(filePath);
    }
    this.staticFilesInitialized = true;
  }

  buildPrelude(filePath, analysisText = "", options = {}) {
    const references = getAppAmbientTypeFiles(this.appRoot)
      .filter((filePath) => fileExists(filePath))
      .map((filePath) => `/// <reference path="${toReferencePath(filePath)}" />`);

    const routeParams = this.projectIndex.getRouteParamEntries(filePath);
    const routeParamLines = routeParams.length
      ? [
          "declare global {",
          "interface PocketPagesRouteParams {",
          ...routeParams.map((entry) => `  ${JSON.stringify(entry.name)}: ${entry.type};`),
          "}",
          "}",
        ]
      : [];

    const parts = [JSVM_RUNTIME_PRELUDE];
    if (references.length) {
      parts.push(references.join("\n"));
    }
    if (routeParamLines.length) {
      parts.push(routeParamLines.join("\n"));
    }

    // PocketPages-specific path and caller analysis stays in custom code.
    // Once those semantics are resolved, we hand ambient declarations to TS so
    // hover/completion/definition/rename/diagnostics come from one type engine.
    const schemaTypePrelude = this.buildSchemaTypePrelude();
    if (schemaTypePrelude) {
      parts.push(schemaTypePrelude);
    }

    const recordGetPrelude = this.buildRecordGetTypePrelude(filePath, analysisText);
    if (recordGetPrelude) {
      parts.push(recordGetPrelude);
    }

    const includeLocalsPrelude =
      !options.skipIncludeLocals && isEjsFile(filePath) && isPrivatePagesFile(filePath)
        ? this.buildIncludeLocalsPrelude(filePath)
        : "";
    if (includeLocalsPrelude) {
      parts.push(includeLocalsPrelude);
    }

    // Force each extracted <script server> block into module scope so top-level
    // bindings from different EJS files do not collide in the shared TS project.
    parts.push("export {};");

    const resolveTypePrelude = options.skipResolveTypePrelude ? "" : this.buildResolveTypePrelude(filePath, analysisText);
    if (resolveTypePrelude) {
      parts.push(resolveTypePrelude);
    }

    const requireTypePrelude = this.buildRequireTypePrelude(analysisText);
    if (requireTypePrelude) {
      parts.push(requireTypePrelude);
    }

    return `${parts.join("\n\n")}\n\n`;
  }

  buildSchemaTypePrelude() {
    const schemaState = this.projectIndex.getSchemaState();
    const snapshotKey = `${normalizePath(schemaState.schemaPath)}:${schemaState.mtimeMs}:${schemaState.size}:${schemaState.hash}`;
    if (this.schemaTypePreludeCache && this.schemaTypePreludeCache.snapshotKey === snapshotKey) {
      return this.schemaTypePreludeCache.preludeText;
    }

    const collectionNames = this.projectIndex.getCollectionNames();
    if (!collectionNames.length) {
      this.schemaTypePreludeCache = {
        snapshotKey,
        preludeText: "",
      };
      return "";
    }

    const collectionUnion = collectionNames.map((collectionName) => JSON.stringify(collectionName)).join(" | ");
    const schemaLines = [
      `type PocketPagesCollectionName = ${collectionUnion};`,
      "interface PocketPagesSchemaByCollection {",
    ];

    for (const collectionName of collectionNames) {
      schemaLines.push(`  ${JSON.stringify(collectionName)}: {`);
      const fields = this.projectIndex.getFields(collectionName);
      for (const field of fields) {
        const typeText = this.projectIndex.getFieldTypeText(collectionName, field.name) || "any";
        schemaLines.push(`    ${JSON.stringify(field.name)}: ${typeText};`);
      }
      schemaLines.push("  };");
    }

    schemaLines.push("}");
    schemaLines.push("type PocketPagesCollectionModel<C extends PocketPagesCollectionName> = core.Collection & { name: C };");
    schemaLines.push("type PocketPagesCollectionRef<C extends PocketPagesCollectionName> = C | PocketPagesCollectionModel<C>;");
    schemaLines.push("type PocketPagesRecordInitData = { [key: string]: any };");
    schemaLines.push("type PocketPagesFieldMap<C extends PocketPagesCollectionName> = PocketPagesSchemaByCollection[C];");
    schemaLines.push("type PocketPagesFieldName<C extends PocketPagesCollectionName> = Extract<keyof PocketPagesFieldMap<C>, string>;");
    schemaLines.push("type PocketPagesFieldValue<C extends PocketPagesCollectionName, K extends PocketPagesFieldName<C>> = PocketPagesFieldMap<C>[K];");
    schemaLines.push(
      "type PocketPagesTypedRecord<C extends PocketPagesCollectionName> = Omit<core.Record, \"get\" | \"set\" | \"tableName\" | \"collection\"> & {"
    );
    schemaLines.push("  get<K extends PocketPagesFieldName<C>>(name: K): PocketPagesFieldValue<C, K>;");
    schemaLines.push("  get(name: string): any;");
    schemaLines.push("  set<K extends PocketPagesFieldName<C>>(name: K, value: PocketPagesFieldValue<C, K>): void;");
    schemaLines.push("  set(name: string, value: any): void;");
    schemaLines.push("  tableName(): C;");
    schemaLines.push("  collection(): PocketPagesCollectionModel<C>;");
    schemaLines.push("};");
    schemaLines.push("type PocketPagesRecord<C extends PocketPagesCollectionName> = PocketPagesTypedRecord<C>;");
    schemaLines.push("type PocketPagesRecordArray<C extends PocketPagesCollectionName> = Array<PocketPagesTypedRecord<C>>;");
    schemaLines.push("type PocketPagesTypedRecordConstructor = {");
    schemaLines.push("  new<C extends PocketPagesCollectionName>(collection?: PocketPagesCollectionModel<C>, data?: PocketPagesRecordInitData): PocketPagesTypedRecord<C>;");
    schemaLines.push("  new(collection?: pocketbase.Collection, data?: PocketPagesRecordInitData): core.Record;");
    schemaLines.push("};");
    const schemaAppMethodLines = [
      "      findCollectionByNameOrId<C extends PocketPagesCollectionName>(nameOrId: C): PocketPagesCollectionModel<C>;",
      "      findCachedCollectionByNameOrId<C extends PocketPagesCollectionName>(nameOrId: C): PocketPagesCollectionModel<C>;",
      "      findRecordById<C extends PocketPagesCollectionName>(collectionModelOrIdentifier: PocketPagesCollectionRef<C>, recordId: string): PocketPagesTypedRecord<C>;",
      "      findRecordsByIds<C extends PocketPagesCollectionName>(collectionModelOrIdentifier: PocketPagesCollectionRef<C>, recordIds: string[]): Array<PocketPagesTypedRecord<C>>;",
      "      findAllRecords<C extends PocketPagesCollectionName>(collectionModelOrIdentifier: PocketPagesCollectionRef<C>): Array<PocketPagesTypedRecord<C>>;",
      "      findFirstRecordByData<C extends PocketPagesCollectionName>(collectionModelOrIdentifier: PocketPagesCollectionRef<C>, key: string, value: any): PocketPagesTypedRecord<C>;",
      "      findRecordsByFilter<C extends PocketPagesCollectionName>(collectionModelOrIdentifier: PocketPagesCollectionRef<C>, filter?: string, sort?: string, limit?: number, offset?: number, params?: Record<string, any>): Array<PocketPagesTypedRecord<C>>;",
      "      findFirstRecordByFilter<C extends PocketPagesCollectionName>(collectionModelOrIdentifier: PocketPagesCollectionRef<C>, filter: string, params?: Record<string, any>): PocketPagesTypedRecord<C>;",
      "      findAuthRecordByEmail<C extends PocketPagesCollectionName>(collectionModelOrIdentifier: PocketPagesCollectionRef<C>, email: string): PocketPagesTypedRecord<C>;",
      "      findRecordByViewFile<C extends PocketPagesCollectionName>(viewCollectionModelOrIdentifier: PocketPagesCollectionRef<C>, fileKey: string): PocketPagesTypedRecord<C>;",
    ];
    schemaLines.push("declare global {");
    schemaLines.push("  namespace pocketbase {");
    schemaLines.push("    interface PocketBase {");
    schemaLines.push(...schemaAppMethodLines);
    schemaLines.push("    }");
    schemaLines.push("  }");
    schemaLines.push("  namespace core {");
    schemaLines.push("    interface App {");
    schemaLines.push(...schemaAppMethodLines);
    schemaLines.push("    }");
    schemaLines.push("  }");
    schemaLines.push("}");
    schemaLines.push("const Record: PocketPagesTypedRecordConstructor = (globalThis as any).Record as PocketPagesTypedRecordConstructor;");

    const preludeText = schemaLines.join("\n");
    this.schemaTypePreludeCache = {
      snapshotKey,
      preludeText,
    };
    return preludeText;
  }

  buildRequireTypePrelude(analysisText) {
    const importSpecifiers = [...new Set(
      collectStaticRequireCallContexts(analysisText)
        .map((context) => toTypedRequireImportSpecifier(context))
        .filter(Boolean)
    )];

    if (!importSpecifiers.length) {
      return "";
    }

    const overloadLines = importSpecifiers.map(
      (importSpecifier) => `  (requestPath: ${JSON.stringify(importSpecifier)}): typeof import(${JSON.stringify(importSpecifier)});`
    );

    return [
      "declare const require: ((requestPath: string) => any) & {",
      ...overloadLines,
      "};",
    ].join("\n");
  }

  buildRecordGetTypePrelude(filePath, analysisText) {
    if (!analysisText) {
      return "";
    }

    const collectRecordGetFieldNames = (schemaAnalysisText) => [...new Set(
      collectSchemaContexts(schemaAnalysisText, {
        collectionMethodNames: this.projectIndex.getCollectionMethodNames(),
      })
        .filter((context) => context.kind === "record-field" && context.accessMethod === "get")
        .map((context) => context.value)
        .filter(Boolean)
    )];
    let fieldNames = collectRecordGetFieldNames(analysisText);
    if (!fieldNames.length && isEjsFile(filePath) && /<%|<script\b/i.test(String(analysisText || ""))) {
      fieldNames = collectRecordGetFieldNames(buildTemplateVirtualText(analysisText));
    }
    const overloadLines = fieldNames
      .map((fieldName) => {
        const typeText = this.projectIndex.getRecordFieldTypeText(fieldName);
        return typeText ? `      get(name: ${JSON.stringify(fieldName)}): ${typeText};` : null;
      })
      .filter(Boolean);

    if (!overloadLines.length) {
      return "";
    }

    return [
      "declare global {",
      "  namespace core {",
      "    interface Record {",
      ...overloadLines,
      "    }",
      "  }",
      "}",
    ].join("\n");
  }

  buildIncludeLocalsPrelude(filePath) {
    const normalizedFilePath = normalizePath(filePath);
    if (!isEjsFile(normalizedFilePath)) {
      return "";
    }

    if (this.includePreludeStack.has(normalizedFilePath)) {
      return "";
    }

    this.includePreludeStack.add(normalizedFilePath);

    try {
      const callSites = this.collectIncludeTargetCallSites(normalizedFilePath);
      if (!callSites.length) {
        this.includePreludeCache.set(normalizedFilePath, {
          snapshotKey: `${this.getAmbientSnapshotKey()}|empty`,
          preludeText: "",
        });
        return "";
      }

      const ambientSnapshotKey = this.getAmbientSnapshotKey();
      const callerKeys = callSites.map((callSite) => {
        const callerFilePath = normalizePath(callSite.callerFilePath);
        const callerToken = this.getDocumentSnapshotToken(callerFilePath);
        return `${callerFilePath}:${callerToken}|${this.getIncludeLocalsRevisionIdentity(callerFilePath)}|deps:${this.getIncludeCallerDependencyKey(callerFilePath, callerToken)}`;
      });
      const snapshotKey = [ambientSnapshotKey, ...callerKeys].join("|");
      const cachedEntry = this.includePreludeCache.get(normalizedFilePath);
      if (cachedEntry && cachedEntry.snapshotKey === snapshotKey) {
        return cachedEntry.preludeText;
      }

      const previousTypeTextsByCaller =
        cachedEntry && cachedEntry.typeTextsByCaller instanceof Map ? cachedEntry.typeTextsByCaller : new Map();
      const typeTextsByCaller = new Map();
      const bindingsByName = new Map();

      for (const [callSiteIndex, callSite] of callSites.entries()) {
        const callerFilePath = normalizePath(callSite.callerFilePath);
        if (!fileExists(callerFilePath)) {
          continue;
        }

        const callerKey = `${ambientSnapshotKey}|${callerKeys[callSiteIndex]}`;
        const callerTypeTexts =
          typeTextsByCaller.get(callerKey) || previousTypeTextsByCaller.get(callerKey) || new Map();
        typeTextsByCaller.set(callerKey, callerTypeTexts);
        let callerDocumentText = null;

        for (const local of callSite.locals || []) {
          let bindingState = bindingsByName.get(local.name);
          if (!bindingState) {
            bindingState = {
              presenceCount: 0,
              typeTexts: new Set(),
            };
            bindingsByName.set(local.name, bindingState);
          }

          const localKey = `${local.name}:${local.typeStrategy}:${local.typeText}:${local.expressionStart}:${local.expressionEnd}`;
          let typeText = callerTypeTexts.get(localKey);
          if (typeText === undefined) {
            if (callerDocumentText === null) {
              callerDocumentText = this.getDocumentText(callerFilePath);
            }
            typeText = this.getIncludeLocalTypeText(callerFilePath, callerDocumentText, local);
            callerTypeTexts.set(localKey, typeText);
          }

          bindingState.presenceCount += 1;
          bindingState.typeTexts.add(typeText);
        }
      }

      const bindingLines = [];
      const callSiteCount = callSites.length;

      for (const [name, bindingState] of [...bindingsByName.entries()].sort((left, right) => left[0].localeCompare(right[0]))) {
        const typeTexts = [...bindingState.typeTexts].filter(Boolean);
        let typeText = typeTexts.length ? [...new Set(typeTexts)].sort().join(" | ") : "any";
        if (typeTexts.includes("any")) {
          typeText = "any";
        }

        if (bindingState.presenceCount < callSiteCount) {
          typeText = typeText === "any" ? "any" : `${typeText} | undefined`;
        }

        bindingLines.push(`declare const ${name}: ${typeText};`);
      }

      const preludeText = bindingLines.join("\n");
      this.includePreludeCache.set(normalizedFilePath, {
        snapshotKey,
        preludeText,
        typeTextsByCaller,
      });
      return preludeText;
    } finally {
      this.includePreludeStack.delete(normalizedFilePath);
    }
  }

  collectIncludeTargetCallSites(targetFilePath) {
    return this.projectIndex.getIncludeTargetCallSites(targetFilePath, {
      overrides: this.getPagesCodeOverridesExcluding([targetFilePath]),
      readFileText: (filePath) => this.getDocumentText(filePath),
    });
  }

  getStaticIncludeLocalExpressionTypeText(filePath, documentText, local) {
    if (!local || typeof local.expressionStart !== "number" || typeof local.expressionEnd !== "number") {
      return null;
    }

    const expressionText = String(documentText || "")
      .slice(local.expressionStart, local.expressionEnd)
      .trim();
    if (/^params\s*\.\s*__flash$/.test(expressionText)) {
      return "string | undefined";
    }

    const analysisText = toAnalysisText(filePath, documentText);
    const sourceFile = ts.createSourceFile(filePath, analysisText, ts.ScriptTarget.Latest, true);
    const expressionNode = findStaticExpressionNodeAtSpan(sourceFile, local.expressionStart, local.expressionEnd);
    return inferSimpleStaticIncludeExpressionTypeText(sourceFile, expressionNode);
  }

  getIncludeLocalTypeText(filePath, documentText, local) {
    if (!local || local.typeStrategy !== "ts-expression") {
      return local && local.typeText ? local.typeText : "any";
    }

    if (typeof local.expressionStart !== "number" || local.expressionStart < 0) {
      return local.typeText || "any";
    }

    const staticTypeText = this.getStaticIncludeLocalExpressionTypeText(filePath, documentText, local);
    if (staticTypeText) {
      return staticTypeText;
    }

    const inferredTypeText = this.getTypeTextAtDocumentSpan(
      filePath,
      documentText,
      local.expressionStart,
      typeof local.expressionEnd === "number" ? local.expressionEnd : null
    );
    return inferredTypeText || local.typeText || "any";
  }

  getTypeTextAtDocumentSpan(filePath, documentText, startOffset, endOffset = null) {
    const virtualState = this.getVirtualStateAtOffset(filePath, documentText, startOffset);
    if (!virtualState) {
      return null;
    }

    const program = this.languageService.getProgram();
    if (!program) {
      return null;
    }

    const sourceFile = program.getSourceFile(virtualState.virtual.fileName);
    if (!sourceFile) {
      return null;
    }

    let targetNode = null;
    if (typeof endOffset === "number" && endOffset > startOffset) {
      targetNode = findNarrowestNodeForSpan(
        sourceFile,
        sourceFile,
        virtualState.virtualOffset,
        virtualState.virtualOffset + (endOffset - startOffset)
      );
    }

    if (!targetNode) {
      targetNode = findNarrowestNodeAtOffset(sourceFile, virtualState.virtualOffset);
    }
    if (!targetNode) {
      return null;
    }

    const checker = program.getTypeChecker();
    const targetType = checker.getTypeAtLocation(targetNode);
    if (!targetType) {
      return null;
    }

    return checker.typeToString(targetType, targetNode, ts.TypeFormatFlags.NoTruncation);
  }

  /** Virtual files are TypeScript, where JSDoc parameter types are ignored, so they are read here. */
  /** Finds the identifier at a document offset and the function parameter it refers to. */
  getReceiverParameterAtOffset(filePath, documentText, offset) {
    const virtualState = this.getVirtualStateAtOffset(filePath, documentText, offset);
    const program = virtualState && this.languageService.getProgram();
    const sourceFile = program && program.getSourceFile(virtualState.virtual.fileName);
    const receiver = sourceFile && findNarrowestNodeAtOffset(sourceFile, virtualState.virtualOffset);
    return receiver ? this.getReceiverParameter(program.getTypeChecker(), receiver) : null;
  }

  getReceiverParameter(checker, node) {
    const target = skipExpressionWrappers(node);
    if (!target || !ts.isIdentifier(target)) {
      return null;
    }
    const symbol = checker.getSymbolAtLocation(target);
    const declaration = symbol && symbol.valueDeclaration;
    return {
      checker,
      target,
      parameter: declaration && ts.isParameter(declaration) ? declaration : null,
    };
  }

  isAppParameterAtOffset(filePath, documentText, offset) {
    const appTypeNames = this.projectIndex.getPocketBaseTypeNames().app;
    const isAppReceiver = (receiver) => {
      if (!receiver) {
        return false;
      }
      const { checker, target, parameter } = receiver;
      if (isPocketPagesAppTypeText(checker.typeToString(checker.getTypeAtLocation(target)))) {
        return true;
      }
      if (!parameter) {
        return false;
      }
      return (
        isParameterOfType(parameter, appTypeNames) ||
        // The callback of `app.runInTransaction()` receives an app as well.
        (isTransactionAppParameter(parameter) &&
          isAppReceiver(this.getReceiverParameter(checker, parameter.parent.parent.expression.expression)))
      );
    };
    return isAppReceiver(this.getReceiverParameterAtOffset(filePath, documentText, offset));
  }

  isRecordParameterAtOffset(filePath, documentText, offset) {
    const receiver = this.getReceiverParameterAtOffset(filePath, documentText, offset);
    return (
      !!receiver &&
      !!receiver.parameter &&
      isParameterOfType(receiver.parameter, this.projectIndex.getPocketBaseTypeNames().record)
    );
  }

  /** Reads the declared members of the PocketBase app, which its `[key: string]: any` hides from TypeScript. */
  getAppMembers() {
    const program = this.languageService.getProgram();
    const typesPath = normalizePath(path.join(this.appRoot, "pb_data", "types.d.ts"));
    const typesFile = program && program.getSourceFile(typesPath);
    if (!typesFile) {
      return null;
    }
    if (this.appMembersCache && this.appMembersCache.program === program) {
      return this.appMembersCache.members;
    }

    const checker = program.getTypeChecker();
    const names = new Set();
    let isOpen = false;
    const addMembers = (node) => {
      const type = checker.getTypeAtLocation(node);
      checker.getPropertiesOfType(type).forEach((property) => names.add(property.name));
      isOpen = isOpen || !!type.getStringIndexType();
    };
    let hasAppType = false;
    for (const statement of typesFile.statements) {
      if (ts.isInterfaceDeclaration(statement) && statement.name.text === "PocketBase") {
        addMembers(statement);
      }
      if (!ts.isModuleDeclaration(statement) || !statement.body || !ts.isModuleBlock(statement.body)) {
        continue;
      }
      const typeName = { core: "App", pocketbase: "PocketBase" }[statement.name.text];
      // Merged declarations share one type, so the first one is enough.
      const declaration =
        typeName &&
        statement.body.statements.find((node) => ts.isInterfaceDeclaration(node) && node.name.text === typeName);
      if (declaration) {
        hasAppType = hasAppType || typeName === "App";
        addMembers(declaration);
      }
    }
    const members = hasAppType ? { names, isOpen } : null;
    this.appMembersCache = { program, members };
    return members;
  }

  collectAppMethodDiagnostics(filePath, documentText, sourceFile, options = {}) {
    const calls = collectAppMethodCalls(sourceFile, this.projectIndex.getPocketBaseTypeNames().app);
    const members = calls.length ? this.getAppMembers() : null;
    // Without the index signature TypeScript itself reports the typo in EJS.
    if (!members || (!members.isOpen && !isScriptFile(filePath))) {
      return [];
    }

    const analysisStart = typeof options.analysisStart === "number" ? options.analysisStart : 0;
    return calls
      .filter(
        (call) =>
          !members.names.has(call.value) &&
          !(call.value in Object.prototype) &&
          (!options.includes || options.includes(call)) &&
          this.isSchemaAppReceiverContext(filePath, documentText, call, { analysisStart })
      )
      .map((call) => ({
        code: "pp-app-method",
        category: ts.DiagnosticCategory.Warning,
        message: `Unknown PocketBase app method "${call.value}()".`,
        start: analysisStart + call.start,
        end: analysisStart + call.end,
        fixes: createSchemaReplacementFixes(
          call.value,
          [...members.names],
          analysisStart + call.start,
          analysisStart + call.end
        ),
      }));
  }

  isSchemaAppReceiverContext(filePath, documentText, context, options = {}) {
    if (!context || !context.receiverExpression) {
      return false;
    }

    if (context.receiverIsDollarApp === true || String(context.receiverExpression || "").trim() === "$app") {
      return true;
    }

    if (typeof context.receiverStart !== "number") {
      return false;
    }

    const analysisStart = typeof options.analysisStart === "number" ? options.analysisStart : 0;
    const receiverStart = analysisStart + context.receiverStart;
    const receiverEnd =
      analysisStart +
      (typeof context.receiverEnd === "number"
        ? context.receiverEnd
        : context.receiverStart + String(context.receiverExpression || "").length);
    if (receiverEnd <= receiverStart) {
      return false;
    }

    const normalizedFilePath = normalizePath(filePath);
    const documentTextValue = String(documentText || "");
    const snapshotKey =
      this.getDocumentSnapshotIdentity(normalizedFilePath, documentTextValue) ||
      `text:${documentTextValue.length}:${hashText(documentTextValue)}`;
    const cacheKey = `${normalizedFilePath}:${snapshotKey}:project:${this.projectVersion}:${receiverStart}:${receiverEnd}`;
    if (this.schemaAppReceiverTypeCache.has(cacheKey)) {
      return this.schemaAppReceiverTypeCache.get(cacheKey);
    }

    const receiverTypeText = this.getTypeTextAtDocumentSpan(
      normalizedFilePath,
      documentTextValue,
      receiverStart,
      receiverEnd
    );
    const isSchemaAppReceiver =
      isPocketPagesAppTypeText(receiverTypeText) ||
      // An alias such as `types.BooklogApp` reads as `any` in JavaScript and as its own name in EJS.
      this.isAppParameterAtOffset(normalizedFilePath, documentTextValue, receiverStart);
    this.schemaAppReceiverTypeCache.set(cacheKey, isSchemaAppReceiver);
    while (this.schemaAppReceiverTypeCache.size > 200) {
      this.schemaAppReceiverTypeCache.delete(this.schemaAppReceiverTypeCache.keys().next().value);
    }
    return isSchemaAppReceiver;
  }

  resolveSchemaFieldCollectionReference(filePath, documentText, context, options = {}) {
    if (!context || !context.receiverExpression) {
      return null;
    }

    const normalizedFilePath = normalizePath(filePath);
    const analysisText = typeof options.analysisText === "string" ? options.analysisText : documentText;
    const analysisStart = typeof options.analysisStart === "number" ? options.analysisStart : 0;
    const analysisSourceFile = options.analysisSourceFile || options.sourceFile || null;

    if (typeof context.receiverStart === "number") {
      const receiverStart = analysisStart + context.receiverStart;
      const receiverEnd =
        analysisStart +
        (typeof context.receiverEnd === "number"
          ? context.receiverEnd
          : context.receiverStart + String(context.receiverExpression || "").length);
      const receiverTypeText = this.getTypeTextAtDocumentSpan(
        normalizedFilePath,
        documentText,
        receiverStart,
        receiverEnd
      );
      const typedCollectionName = extractTypedCollectionName(receiverTypeText, "PocketPagesTypedRecord");
      if (typedCollectionName && this.projectIndex.hasCollection(typedCollectionName)) {
        return {
          collectionName: typedCollectionName,
          confidence: "high",
          strategy: "typed-record",
        };
      }
    }

    return this.projectIndex.inferCollectionReference(
      context.receiverExpression,
      analysisText,
      context.start,
      {
        filePath: normalizedFilePath,
        sourceFile: analysisSourceFile,
      }
    );
  }

  buildDocumentSchemaCollectionDiagnostic(filePath, documentText, context, options = {}) {
    const analysisStart = typeof options.analysisStart === "number" ? options.analysisStart : 0;
    if (
      !this.isSchemaAppReceiverContext(filePath, documentText, context, {
        analysisStart,
      })
    ) {
      return null;
    }

    if (this.projectIndex.hasCollection(context.value)) {
      return null;
    }

    return buildSchemaCollectionDiagnostic(context, analysisStart, {
      collectionNames: this.projectIndex.getCollectionNames(),
    });
  }

  buildDocumentSchemaFieldDiagnostic(filePath, documentText, context, options = {}) {
    const analysisText = typeof options.analysisText === "string" ? options.analysisText : documentText;
    const analysisStart = typeof options.analysisStart === "number" ? options.analysisStart : 0;
    const reference = this.resolveSchemaFieldCollectionReference(filePath, documentText, context, {
      analysisText,
      analysisStart,
      analysisSourceFile: options.analysisSourceFile || options.sourceFile || null,
    });

    if (!reference || reference.confidence !== "high") {
      return this.buildRecordParameterFieldDiagnostic(filePath, documentText, context, analysisStart);
    }

    if (this.projectIndex.hasField(reference.collectionName, context.value)) {
      return null;
    }

    return {
      code: "pp-schema-field",
      category: ts.DiagnosticCategory.Warning,
      message: `Unknown field "${context.value}" for collection "${reference.collectionName}".`,
      start: analysisStart + context.start,
      end: analysisStart + context.end,
      fixes: createSchemaReplacementFixes(
        context.value,
        this.projectIndex.getFieldNames(reference.collectionName),
        analysisStart + context.start,
        analysisStart + context.end
      ),
    };
  }

  /** Reports a field that no collection has on a `core.Record` parameter, whose collection is unknown. */
  buildRecordParameterFieldDiagnostic(filePath, documentText, context, analysisStart) {
    if (
      typeof context.receiverStart !== "number" ||
      !/^\w+$/.test(context.value) ||
      !this.projectIndex.getCollectionNames().length ||
      this.projectIndex.hasFieldInAnyCollection(context.value) ||
      !this.isRecordParameterAtOffset(filePath, documentText, analysisStart + context.receiverStart)
    ) {
      return null;
    }

    const start = analysisStart + context.start;
    const end = analysisStart + context.end;
    const fieldNames = new Set(
      this.projectIndex.getCollectionNames().flatMap((name) => this.projectIndex.getFieldNames(name))
    );
    return {
      code: "pp-schema-field",
      category: ts.DiagnosticCategory.Warning,
      message: `Unknown field "${context.value}". No collection has this field.`,
      start,
      end,
      fixes: createSchemaReplacementFixes(context.value, [...fieldNames], start, end),
    };
  }

  resolveSchemaCollectionArgumentReference(filePath, documentText, context, options = {}) {
    if (!context) {
      return null;
    }

    if (!this.isSchemaAppReceiverContext(filePath, documentText, context, options)) {
      return null;
    }

    if (context.collectionName && this.projectIndex.hasCollection(context.collectionName)) {
      return {
        collectionName: context.collectionName,
        confidence: "high",
        strategy: "filter-literal-collection",
      };
    }

    const normalizedFilePath = normalizePath(filePath);
    const analysisText = typeof options.analysisText === "string" ? options.analysisText : documentText;
    const analysisStart = typeof options.analysisStart === "number" ? options.analysisStart : 0;
    const analysisSourceFile = options.analysisSourceFile || options.sourceFile || null;

    if (typeof context.collectionStart === "number") {
      const collectionStart = analysisStart + context.collectionStart;
      const collectionEnd =
        analysisStart +
        (typeof context.collectionEnd === "number"
          ? context.collectionEnd
          : context.collectionStart + String(context.collectionExpression || "").length);
      const collectionTypeText = this.getTypeTextAtDocumentSpan(
        normalizedFilePath,
        documentText,
        collectionStart,
        collectionEnd
      );
      const typedCollectionName = extractTypedCollectionName(collectionTypeText, "PocketPagesCollectionModel");
      if (typedCollectionName && this.projectIndex.hasCollection(typedCollectionName)) {
        return {
          collectionName: typedCollectionName,
          confidence: "high",
          strategy: "filter-typed-collection",
        };
      }
    }

    return this.projectIndex.inferCollectionArgumentReference(
      context.collectionExpression,
      analysisText,
      context.start,
      {
        filePath: normalizedFilePath,
        sourceFile: analysisSourceFile,
      }
    );
  }

  buildDocumentSchemaFilterFieldDiagnostic(filePath, documentText, context, options = {}) {
    const analysisText = typeof options.analysisText === "string" ? options.analysisText : documentText;
    const analysisStart = typeof options.analysisStart === "number" ? options.analysisStart : 0;
    const reference = this.resolveSchemaCollectionArgumentReference(filePath, documentText, context, {
      analysisText,
      analysisStart,
      analysisSourceFile: options.analysisSourceFile || options.sourceFile || null,
    });

    if (!reference || reference.confidence !== "high") {
      return null;
    }

    const field = this.projectIndex
      .resolveFieldPath(reference.collectionName, context.value)
      .find((entry) => !entry.exists);
    if (!field) {
      return null;
    }

    const start = analysisStart + context.start + field.start;
    const end = analysisStart + context.start + field.end;

    return {
      code: "pp-schema-field",
      category: ts.DiagnosticCategory.Warning,
      message: `Unknown field "${field.fieldName}" for collection "${field.collectionName}" in ${context.methodName}() filter.`,
      start,
      end,
      fixes: createSchemaReplacementFixes(
        field.fieldName,
        this.projectIndex.getFieldNames(field.collectionName),
        start,
        end
      ),
    };
  }

  buildDocumentSchemaFilterParamDiagnostics(filePath, documentText, context, options = {}) {
    const analysisStart = typeof options.analysisStart === "number" ? options.analysisStart : 0;
    if (
      !context ||
      context.kind !== "filter-param" ||
      !this.isSchemaAppReceiverContext(filePath, documentText, context, {
        analysisStart,
      })
    ) {
      return [];
    }

    const placeholders = Array.isArray(context.placeholders) ? context.placeholders : [];
    const params = Array.isArray(context.params) ? context.params : [];
    if (!placeholders.length && !params.length) {
      return [];
    }

    const diagnostics = [];
    const paramNames = new Set(params.map((entry) => entry && entry.name).filter(Boolean));
    const placeholderNames = new Set(placeholders.map((entry) => entry && entry.name).filter(Boolean));
    const reportedMissingNames = new Set();
    const methodName = context.methodName || "findRecordsByFilter";

    for (const placeholder of placeholders) {
      if (!placeholder || !placeholder.name || paramNames.has(placeholder.name) || reportedMissingNames.has(placeholder.name)) {
        continue;
      }

      reportedMissingNames.add(placeholder.name);
      diagnostics.push({
        code: "pp-schema-filter-param",
        category: ts.DiagnosticCategory.Warning,
        message: `Missing filter param "${placeholder.name}" for ${methodName}() placeholder.`,
        start: analysisStart + placeholder.start,
        end: analysisStart + placeholder.end,
      });
    }

    const reportedUnusedNames = new Set();
    for (const param of params) {
      if (!param || !param.name || placeholderNames.has(param.name) || reportedUnusedNames.has(param.name)) {
        continue;
      }

      reportedUnusedNames.add(param.name);
      diagnostics.push({
        code: "pp-schema-filter-param",
        category: ts.DiagnosticCategory.Suggestion,
        message: `Unused filter param "${param.name}" for ${methodName}() filter.`,
        start: analysisStart + param.start,
        end: analysisStart + param.end,
      });
    }

    return diagnostics;
  }

  buildDocumentSchemaSortFieldDiagnostic(filePath, documentText, context, options = {}) {
    const analysisText = typeof options.analysisText === "string" ? options.analysisText : documentText;
    const analysisStart = typeof options.analysisStart === "number" ? options.analysisStart : 0;
    const reference = this.resolveSchemaCollectionArgumentReference(filePath, documentText, context, {
      analysisText,
      analysisStart,
      analysisSourceFile: options.analysisSourceFile || options.sourceFile || null,
    });

    if (!reference || reference.confidence !== "high") {
      return null;
    }

    const field = this.projectIndex
      .resolveFieldPath(reference.collectionName, context.value)
      .find((entry) => !entry.exists);
    if (!field) {
      return null;
    }

    const start = analysisStart + context.start + field.start;
    const end = analysisStart + context.start + field.end;

    return {
      code: "pp-schema-field",
      category: ts.DiagnosticCategory.Warning,
      message: `Unknown field "${field.fieldName}" for collection "${field.collectionName}" in ${context.methodName}() sort.`,
      start,
      end,
      fixes: createSchemaReplacementFixes(
        field.fieldName,
        this.projectIndex.getFieldNames(field.collectionName),
        start,
        end
      ),
    };
  }

  getIncludeContractSourceFile(normalizedFileName, languageVersion, createSourceFile, shouldCreateNewSourceFile) {
    if (shouldCreateNewSourceFile) {
      return createSourceFile();
    }

    let stats = null;
    try {
      stats = fs.statSync(normalizedFileName);
    } catch (_error) {
      return createSourceFile();
    }

    const versionKey = languageVersion && typeof languageVersion === "object"
      ? `${languageVersion.languageVersion}:${languageVersion.impliedNodeFormat}:${languageVersion.jsDocParsingMode}`
      : String(languageVersion);
    const cacheKey = `${normalizedFileName}|${versionKey}`;
    const cached = this.includeContractSourceFileCache.get(cacheKey);
    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
      return cached.sourceFile;
    }

    const sourceFile = createSourceFile();
    if (sourceFile) {
      this.includeContractSourceFileCache.set(cacheKey, { mtimeMs: stats.mtimeMs, size: stats.size, sourceFile });
    }
    return sourceFile;
  }

  getIncludeContractLocals(targetFilePath, options = {}) {
    const normalizedTargetFilePath = normalizePath(targetFilePath);
    if (!isEjsFile(normalizedTargetFilePath) || !fileExists(normalizedTargetFilePath)) {
      return [];
    }

    const documentText = this.getDocumentText(normalizedTargetFilePath);
    const analysisText = buildTemplateVirtualText(documentText);
    if (!analysisText.trim()) {
      return [];
    }

    const ambientSnapshotKey = this.getAmbientSnapshotKey();
    const cachedEntry = this.includeContractCache.get(normalizedTargetFilePath);
    let baseLocals = null;
    if (cachedEntry && cachedEntry.documentText === documentText && cachedEntry.ambientSnapshotKey === ambientSnapshotKey) {
      baseLocals = cachedEntry.locals;
    }

    if (!baseLocals) {
      if (this.includeContractSourceFileAmbientKey !== ambientSnapshotKey) {
        this.includeContractSourceFileCache.clear();
        this.includeContractSourceFileAmbientKey = ambientSnapshotKey;
      }
      const preludeText = this.buildPrelude(normalizedTargetFilePath, analysisText, {
        skipIncludeLocals: true,
        skipResolveTypePrelude: true,
      });
      const tempText = `${preludeText}${analysisText}`;
      const tempFilePath = getSourceAdjacentVirtualFilePath(normalizedTargetFilePath, "include_contract");
      const ambientFiles = getAppAmbientTypeFiles(this.appRoot).filter((filePath) => fileExists(filePath)).map((filePath) => normalizePath(filePath));
      const compilerHost = ts.createCompilerHost(COMPILER_OPTIONS, true);
      const defaultReadFile = compilerHost.readFile.bind(compilerHost);
      const defaultFileExists = compilerHost.fileExists.bind(compilerHost);
      const defaultGetSourceFile = compilerHost.getSourceFile.bind(compilerHost);

      compilerHost.readFile = (fileName) => {
        const normalizedFileName = normalizePath(fileName);
        if (normalizedFileName === tempFilePath) {
          return tempText;
        }

        return defaultReadFile(fileName);
      };

      compilerHost.fileExists = (fileName) => {
        const normalizedFileName = normalizePath(fileName);
        if (normalizedFileName === tempFilePath) {
          return true;
        }

        return defaultFileExists(fileName);
      };

      compilerHost.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
        const normalizedFileName = normalizePath(fileName);
        if (normalizedFileName === tempFilePath) {
          return ts.createSourceFile(fileName, tempText, languageVersion, true);
        }

        return this.getIncludeContractSourceFile(
          normalizedFileName,
          languageVersion,
          () => defaultGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile),
          shouldCreateNewSourceFile
        );
      };

      const program = ts.createProgram([...ambientFiles, tempFilePath], COMPILER_OPTIONS, compilerHost);
      const tempSourceFile = program.getSourceFile(tempFilePath);
      if (!tempSourceFile) {
        return [];
      }

      const optionalGuardNames = collectOptionalGuardNames(tempSourceFile);
      const expectedNames = new Set();
      const diagnostics = [
        ...program.getSyntacticDiagnostics(tempSourceFile),
        ...program.getSemanticDiagnostics(tempSourceFile),
      ];

      for (const diagnostic of diagnostics) {
        // 18004: `{ name }` shorthand whose value is not declared.
        if (![2304, 2552, 18004].includes(diagnostic.code)) {
          continue;
        }

        if (typeof diagnostic.start !== "number" || typeof diagnostic.length !== "number" || diagnostic.length <= 0) {
          continue;
        }

        if (diagnostic.start < preludeText.length) {
          continue;
        }

        const identifierName = tempText.slice(diagnostic.start, diagnostic.start + diagnostic.length);
        if (!isValidIdentifierName(identifierName) || identifierName === "undefined") {
          continue;
        }

        expectedNames.add(identifierName);
      }

      baseLocals = [...expectedNames]
        .sort((left, right) => left.localeCompare(right))
        .map((name) => ({
          name,
          optional: optionalGuardNames.has(name),
        }));
      this.includeContractCache.set(normalizedTargetFilePath, {
        ambientSnapshotKey,
        documentText,
        locals: baseLocals,
      });
    }

    if (!options.includeBindingTypes) {
      return baseLocals.map((local) => ({
        ...local,
        typeText: "any",
      }));
    }

    const bindingByName = this.getCachedIncludeLocalBindingMap(normalizedTargetFilePath);
    return baseLocals.map((local) => {
      const bindingTypeText = bindingByName ? bindingByName.get(local.name) : null;
      return {
        ...local,
        typeText: local.optional
          ? bindingTypeText || "any"
          : stripUndefinedFromTypeText(bindingTypeText || "any"),
      };
    });
  }

  getIncludeCallContextAtOffset(filePath, documentText, offset) {
    const analysisContext = getAnalysisContextAtOffset(filePath, documentText, offset);
    if (!analysisContext) {
      return null;
    }

    const includeCall = this.getIncludeCallEntries(filePath, analysisContext.analysisText).find(
      (entry) => analysisContext.analysisOffset >= entry.callStart && analysisContext.analysisOffset <= entry.callEnd
    );
    if (!includeCall) {
      return null;
    }

    const targetFilePath = this.projectIndex.resolveIncludeTarget(filePath, includeCall.requestPath);
    if (!targetFilePath) {
      return null;
    }

    return {
      ...analysisContext,
      includeCall,
      targetFilePath,
    };
  }

  getIncludeLocalCompletionData(filePath, documentText, offset) {
    const includeContext = this.getIncludeCallContextAtOffset(filePath, documentText, offset);
    if (!includeContext || includeContext.includeCall.localsMode !== "object") {
      return null;
    }

    const { analysisStart, analysisOffset, includeCall } = includeContext;
    if (
      typeof includeCall.localsObjectStart !== "number" ||
      typeof includeCall.localsObjectEnd !== "number" ||
      analysisOffset < includeCall.localsObjectStart ||
      analysisOffset > includeCall.localsObjectEnd
    ) {
      return null;
    }

    let activeLocal = null;
    for (const local of includeCall.locals || []) {
      if (typeof local.nameStart === "number" && typeof local.nameEnd === "number") {
        if (analysisOffset >= local.nameStart && analysisOffset <= local.nameEnd) {
          activeLocal = local;
          break;
        }
      }
    }

    const isShorthandLikeInsertionPoint =
      !activeLocal &&
      /\b[A-Za-z_$][\w$]*$/.test(includeContext.analysisText.slice(includeCall.localsObjectStart, analysisOffset));

    if (!activeLocal && !isShorthandLikeInsertionPoint) {
      for (const local of includeCall.locals || []) {
        if (
          typeof local.propertyStart === "number" &&
          typeof local.propertyEnd === "number" &&
          analysisOffset >= local.propertyStart &&
          analysisOffset <= local.propertyEnd
        ) {
          return null;
        }
      }
    }

    const contractLocals = this.getIncludeContractLocals(includeContext.targetFilePath, {
      includeBindingTypes: true,
    });
    if (!contractLocals.length) {
      return null;
    }

    const providedNames = new Set(
      (includeCall.locals || [])
        .map((local) => local.name)
        .filter((name) => name && (!activeLocal || name !== activeLocal.name))
    );
    const items = contractLocals
      .filter((local) => !providedNames.has(local.name) || (activeLocal && local.name === activeLocal.name))
      .map((local, index) => ({
        label: local.name,
        insertText: activeLocal ? local.name : `${local.name}: `,
        detail: local.optional ? "Optional include local" : "Required include local",
        documentation: [
          `Partial: ${toPortablePath(path.relative(this.appRoot, includeContext.targetFilePath))}`,
          `Type: ${local.typeText || "any"}`,
        ].join("\n"),
        category: "include-local",
        sortText: `${local.optional ? "1" : "0"}-${String(index).padStart(4, "0")}-${local.name}`,
      }));

    if (!items.length) {
      return null;
    }

    return {
      start: analysisStart + (activeLocal ? activeLocal.nameStart : analysisOffset),
      end: analysisStart + (activeLocal ? activeLocal.nameEnd : analysisOffset),
      items,
    };
  }

  getIncludeSignatureHelp(filePath, documentText, offset) {
    const includeContext = this.getIncludeCallContextAtOffset(filePath, documentText, offset);
    if (!includeContext) {
      return null;
    }

    const contractLocals = this.getIncludeContractLocals(includeContext.targetFilePath, {
      includeBindingTypes: true,
    });
    if (!contractLocals.length) {
      return null;
    }

    const { analysisOffset, includeCall } = includeContext;
    const localsLabel = contractLocals.length
      ? contractLocals
          .map((local) => `${local.name}${local.optional ? "?" : ""}: ${local.typeText || "any"}`)
          .join("; ")
      : "Record<string, any>";
    const activeParameter =
      typeof includeCall.localsStart === "number"
        ? analysisOffset >= includeCall.localsStart
          ? 1
          : 0
        : analysisOffset > includeCall.requestEnd + 1
          ? 1
          : 0;

    return {
      selectedItemIndex: 0,
      argumentIndex: activeParameter,
      items: [
        {
          prefixDisplayParts: toDisplayParts("include("),
          separatorDisplayParts: toDisplayParts(", "),
          suffixDisplayParts: toDisplayParts(")"),
          documentation: toDisplayParts(
            `Partial ${toPortablePath(path.relative(this.appRoot, includeContext.targetFilePath))}`
          ),
          parameters: [
            {
              displayParts: toDisplayParts(`path: ${JSON.stringify(includeCall.requestPath)}`),
              documentation: toDisplayParts("include() target partial path"),
            },
            {
              displayParts: toDisplayParts(`locals: { ${localsLabel} }`),
              documentation: toDisplayParts(
                contractLocals.length
                  ? `Required: ${contractLocals.filter((local) => !local.optional).map((local) => local.name).join(", ") || "none"}\nOptional: ${contractLocals
                      .filter((local) => local.optional)
                      .map((local) => local.name)
                      .join(", ") || "none"}`
                  : "No include locals inferred."
              ),
            },
          ],
        },
      ],
    };
  }

  buildIncludeMissingLocalFix(includeCall, missingNames, documentText) {
    if (!Array.isArray(missingNames) || !missingNames.length || includeCall.hasDynamicLocals) {
      return null;
    }

    const stubText = missingNames.map((name) => `${name}: undefined`).join(", ");
    if (
      includeCall.localsMode === "object" &&
      typeof includeCall.localsObjectEnd === "number"
    ) {
      const objectBodyText = String(documentText || "").slice(includeCall.localsObjectStart, includeCall.localsObjectEnd);
      const hasTrailingComma = /,\s*$/.test(objectBodyText);
      return {
        title: missingNames.length === 1 ? `Add local "${missingNames[0]}"` : "Add missing locals",
        edits: [
          {
            start: includeCall.localsObjectEnd,
            end: includeCall.localsObjectEnd,
            newText:
              includeCall.locals && includeCall.locals.length
                ? `${hasTrailingComma ? " " : ", "}${stubText}`
                : stubText,
          },
        ],
      };
    }

    if (includeCall.localsMode === "none") {
      return {
        title: missingNames.length === 1 ? `Add local "${missingNames[0]}"` : "Add missing locals",
        edits: [
          {
            start: includeCall.callEnd - 1,
            end: includeCall.callEnd - 1,
            newText: `, { ${stubText} }`,
          },
        ],
      };
    }

    return null;
  }

  getIncludeCallerDiagnostics(filePath, documentText) {
    const analysisText = toAnalysisText(filePath, documentText);
    const includeCalls = this.getIncludeCallEntries(filePath, analysisText);
    if (!includeCalls.length) {
      return [];
    }

    const diagnostics = [];
    const contractCache = new Map();

    for (const includeCall of includeCalls) {
      const targetFilePath = this.projectIndex.resolveIncludeTarget(filePath, includeCall.requestPath);
      if (!targetFilePath) {
        continue;
      }

      let contractLocals = contractCache.get(targetFilePath);
      if (!contractLocals) {
        contractLocals = this.getIncludeContractLocals(targetFilePath);
        contractCache.set(targetFilePath, contractLocals);
      }

      if (!contractLocals.length) {
        continue;
      }

      const expectedNames = contractLocals.map((entry) => entry.name);
      const expectedNameSet = new Set(expectedNames);
      const coveredMissingNames = new Set();

      if (includeCall.localsMode === "object") {
        for (const local of includeCall.locals || []) {
          if (POCKETPAGES_GLOBAL_NAMES.has(local.name)) {
            continue;
          }

          if (expectedNameSet.has(local.name)) {
            continue;
          }

          const suggestions = getSuggestedIdentifierCandidates(local.name, expectedNames);
          if (suggestions.length) {
            coveredMissingNames.add(suggestions[0]);
          }

          diagnostics.push({
            code: "pp-include-unknown-local",
            category: ts.DiagnosticCategory.Warning,
            message: suggestions.length
              ? `Unknown local "${local.name}" in include("${includeCall.requestPath}"). Did you mean "${suggestions[0]}"?`
              : `Unknown local "${local.name}" in include("${includeCall.requestPath}").`,
            start: typeof local.nameStart === "number" ? local.nameStart : includeCall.requestStart,
            end: typeof local.nameEnd === "number" ? local.nameEnd : includeCall.requestEnd,
            fixes: suggestions.map((candidateName) => ({
              title: `Rename to "${candidateName}"`,
              edits: [
                {
                  start: typeof local.nameStart === "number" ? local.nameStart : includeCall.requestStart,
                  end: typeof local.nameEnd === "number" ? local.nameEnd : includeCall.requestEnd,
                  newText: candidateName,
                },
              ],
            })),
          });
        }
      }

      if (includeCall.localsMode === "dynamic" || includeCall.hasDynamicLocals) {
        continue;
      }

      const providedNames = new Set((includeCall.locals || []).map((local) => local.name));
      const missingNames = contractLocals
        .filter((entry) => !entry.optional && !providedNames.has(entry.name) && !coveredMissingNames.has(entry.name))
        .map((entry) => entry.name);

      if (!missingNames.length) {
        continue;
      }

      const missingLocalFix = this.buildIncludeMissingLocalFix(includeCall, missingNames, documentText);
      diagnostics.push({
        code: "pp-include-missing-local",
        category: ts.DiagnosticCategory.Warning,
        message:
          missingNames.length === 1
            ? `Missing local "${missingNames[0]}" in include("${includeCall.requestPath}").`
            : `Missing locals in include("${includeCall.requestPath}"): ${missingNames.join(", ")}.`,
        start: includeCall.requestStart,
        end: includeCall.requestEnd,
        fixes: missingLocalFix ? [missingLocalFix] : undefined,
      });
    }

    return diagnostics;
  }

  getInferredModuleExportReturnTypes(targetFilePath) {
    const normalizedTargetFilePath = normalizePath(targetFilePath);
    if (!isScriptFile(normalizedTargetFilePath)) {
      return new Map();
    }

    const hasOverride = this.documentOverrides.has(normalizedTargetFilePath);
    if (!hasOverride && !fileExists(normalizedTargetFilePath)) {
      return new Map();
    }

    const schemaState = this.projectIndex.getSchemaState();
    const cacheKey = [
      normalizedTargetFilePath,
      this.getDocumentSnapshotToken(normalizedTargetFilePath),
      schemaState.mtimeMs,
      schemaState.size,
      schemaState.hash,
      this.projectIndex.pagesStructureVersion,
    ].join(":");
    const cached = this.resolveModuleReturnTypeCache.get(normalizedTargetFilePath);
    if (cached && cached.cacheKey === cacheKey) {
      return cached.returnTypes;
    }

    const text = this.getDocumentText(normalizedTargetFilePath);
    const sourceFile = ts.createSourceFile(normalizedTargetFilePath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const functionsByName = new Map();
    const inferredInlineExports = new Map();

    const addFunction = (name, functionNode, jsDocOwner) => {
      if (!name || !functionNode || hasJSDocReturnType(functionNode, sourceFile) || hasJSDocReturnType(jsDocOwner, sourceFile)) {
        return;
      }

      const returnType = inferSchemaReturnTypeFromFunctionLike(functionNode, this.projectIndex);
      if (returnType) {
        functionsByName.set(name, returnType);
      }
    };

    const addInlineExport = (name, functionNode, jsDocOwner) => {
      if (!name || !functionNode || hasJSDocReturnType(functionNode, sourceFile) || hasJSDocReturnType(jsDocOwner, sourceFile)) {
        return;
      }

      const returnType = inferSchemaReturnTypeFromFunctionLike(functionNode, this.projectIndex);
      if (returnType) {
        inferredInlineExports.set(name, returnType);
      }
    };

    const propertyNameText = (nameNode) => {
      if (!nameNode) {
        return "";
      }
      if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode)) {
        return nameNode.text;
      }
      return "";
    };

    const isModuleExportsExpression = (expression) =>
      expression &&
      ts.isPropertyAccessExpression(expression) &&
      expression.name.text === "exports" &&
      ts.isIdentifier(expression.expression) &&
      expression.expression.text === "module";

    const isExportsPropertyExpression = (expression) =>
      expression &&
      ts.isPropertyAccessExpression(expression) &&
      (
        isModuleExportsExpression(expression.expression) ||
        (ts.isIdentifier(expression.expression) && expression.expression.text === "exports")
      );

    const collectExportObject = (objectLiteral) => {
      const exportedNames = new Map();
      for (const property of objectLiteral.properties || []) {
        if (ts.isShorthandPropertyAssignment(property)) {
          exportedNames.set(property.name.text, property.name.text);
          continue;
        }

        if (ts.isPropertyAssignment(property)) {
          const exportName = propertyNameText(property.name);
          if (!exportName) {
            continue;
          }

          if (ts.isIdentifier(property.initializer)) {
            exportedNames.set(exportName, property.initializer.text);
            continue;
          }

          if (ts.isFunctionExpression(property.initializer) || ts.isArrowFunction(property.initializer)) {
            addInlineExport(exportName, property.initializer, property);
          }
          continue;
        }

        if (ts.isMethodDeclaration(property)) {
          const exportName = propertyNameText(property.name);
          addInlineExport(exportName, property, property);
        }
      }

      return exportedNames;
    };

    const exportedNameToLocalName = new Map();
    const visit = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name) {
        addFunction(node.name.text, node, node);
      } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        if (node.initializer && (ts.isFunctionExpression(node.initializer) || ts.isArrowFunction(node.initializer))) {
          addFunction(node.name.text, node.initializer, node);
        }
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        if (isModuleExportsExpression(node.left) && ts.isObjectLiteralExpression(node.right)) {
          for (const [exportName, localName] of collectExportObject(node.right).entries()) {
            exportedNameToLocalName.set(exportName, localName);
          }
        } else if (isExportsPropertyExpression(node.left)) {
          const exportName = node.left.name.text;
          if (ts.isIdentifier(node.right)) {
            exportedNameToLocalName.set(exportName, node.right.text);
          } else if (ts.isFunctionExpression(node.right) || ts.isArrowFunction(node.right)) {
            addInlineExport(exportName, node.right, node);
          }
        }
      }

      ts.forEachChild(node, visit);
    };
    visit(sourceFile);

    const returnTypes = new Map(inferredInlineExports);
    for (const [exportName, localName] of exportedNameToLocalName.entries()) {
      const returnType = functionsByName.get(localName);
      if (returnType) {
        returnTypes.set(exportName, returnType);
      }
    }

    this.resolveModuleReturnTypeCache.set(normalizedTargetFilePath, {
      cacheKey,
      returnTypes,
    });
    return returnTypes;
  }

  buildResolveTargetType(targetFilePath) {
    const normalizedTargetFilePath = normalizePath(targetFilePath);
    const importType = `typeof import(${JSON.stringify(normalizedTargetFilePath)})`;
    const inferredReturnTypes = this.getInferredModuleExportReturnTypes(normalizedTargetFilePath);
    if (!inferredReturnTypes.size) {
      return importType;
    }

    const inferredItems = [...inferredReturnTypes.entries()]
      .filter(([name]) => isValidObjectPropertyName(name));
    const inferredEntries = inferredItems
      .map(([name, returnType]) =>
        `    ${JSON.stringify(name)}: (...args: Parameters<${importType}[${JSON.stringify(name)}]>) => ${returnType};`
      );
    if (!inferredEntries.length) {
      return importType;
    }

    const omittedKeys = inferredItems.length === 1
      ? JSON.stringify(inferredItems[0][0])
      : inferredItems.map(([name]) => JSON.stringify(name)).join(" | ");
    return [
      `Omit<${importType}, ${omittedKeys}> & {`,
      ...inferredEntries,
      "  }",
    ].join("\n");
  }

  buildResolveTypePrelude(filePath, analysisText) {
    if (!analysisText) {
      return "";
    }

    const requestPaths = collectResolveRequestPaths(analysisText);
    if (!requestPaths.length) {
      return "";
    }
    const overloadLines = [];

    for (const requestPath of requestPaths) {
      const targetFilePath = this.projectIndex.resolveResolveTarget(filePath, requestPath);
      if (!targetFilePath || !isScriptFile(targetFilePath)) {
        continue;
      }

      const targetType = this.buildResolveTargetType(targetFilePath);
      overloadLines.push(
        `  (requestPath: ${JSON.stringify(requestPath)}, options: { mode: 'raw' | 'script' | 'style' }): string;`,
        `  (requestPath: ${JSON.stringify(requestPath)}, options?: { mode?: 'require' }): ${targetType};`,
        `  (requestPath: ${JSON.stringify(requestPath)}, options: { mode?: 'require' | 'raw' | 'script' | 'style' }): (${targetType}) | string;`
      );
    }

    return [
      "declare const resolve: {",
      "  (requestPath: string, options: { mode: 'raw' | 'script' | 'style' }): string;",
      ...overloadLines,
      "  (requestPath: string, options?: { mode?: 'require' | 'raw' | 'script' | 'style' }): any;",
      "};",
    ].join("\n");
  }

  setPreparedDocumentState(filePath, preparedState) {
    this.documentSnapshotManager.setPreparedDocumentState(filePath, preparedState);
  }

  clearPreparedDocumentState(filePath) {
    return this.documentSnapshotManager.clearPreparedDocumentState(filePath);
  }

  getPreparedDocumentState(filePath) {
    return this.documentSnapshotManager.getPreparedDocumentState(filePath);
  }

  upsertVirtualFile(filePath, block, options = {}) {
    this.refreshStaticFiles(options);

    const resolvedPath = normalizePath(filePath);
    const virtualBlockId =
      block && block.stableId !== undefined && block.stableId !== null
        ? String(block.stableId).replace(/[^a-zA-Z0-9_-]/g, "_")
        : String(block.index);
    const virtualFileName = getSourceAdjacentVirtualFilePath(resolvedPath, `block_${virtualBlockId}`);
    let previous = this.virtualFiles.get(virtualFileName);
    const preludeSnapshotKey = this.getPreludeSnapshotKey(resolvedPath, block.content);

    if (
      options.dirty === false &&
      previous &&
      previous.preludeSnapshotKey === preludeSnapshotKey
    ) {
      const sourceMappings = Array.isArray(options.mappings)
        ? options.mappings
        : createDefaultVirtualMappings(block.contentStart, block.content.length);
      const transformedBlock = transformJSDocTypedDeclarationsForTypeScript(
        block.content,
        block.contentStart,
        sourceMappings,
        { includeFunctionTypes: true }
      );
      previous.block = block;
      previous.mappings = transformedBlock.mappings;
      previous.associatedScriptMappings =
        options.associatedScriptMappings instanceof Map
          ? options.associatedScriptMappings
          : previous.associatedScriptMappings instanceof Map
            ? previous.associatedScriptMappings
            : new Map();
      return {
        fileName: virtualFileName,
        preludeLength: previous.preludeLength,
        block,
        reused: true,
      };
    }

    const sourceMappings = Array.isArray(options.mappings)
      ? options.mappings
      : createDefaultVirtualMappings(block.contentStart, block.content.length);
    const transformedBlock = transformJSDocTypedDeclarationsForTypeScript(
      block.content,
      block.contentStart,
      sourceMappings,
      { includeFunctionTypes: true }
    );
    const prelude = this.buildPrelude(resolvedPath, block.content);
    // Recursive includes can rewrite this virtual file while its prelude is being built.
    previous = this.virtualFiles.get(virtualFileName);
    const text = `${prelude}${transformedBlock.text}`;

    if (!previous || previous.text !== text) {
      this.documentSnapshotManager.setVirtualFileState(virtualFileName, {
        text,
        filePath: resolvedPath,
        blockIndex: block.index,
        preludeLength: prelude.length,
        preludeSnapshotKey,
        block,
        mappings: transformedBlock.mappings,
        associatedScriptMappings:
          options.associatedScriptMappings instanceof Map ? options.associatedScriptMappings : new Map(),
      });
      this.projectVersion += 1;
    } else {
      previous.block = block;
      previous.preludeLength = prelude.length;
      previous.preludeSnapshotKey = preludeSnapshotKey;
      previous.mappings = transformedBlock.mappings;
      previous.associatedScriptMappings =
        options.associatedScriptMappings instanceof Map
          ? options.associatedScriptMappings
          : previous.associatedScriptMappings instanceof Map
            ? previous.associatedScriptMappings
            : new Map();
    }

    return {
      fileName: virtualFileName,
      preludeLength: prelude.length,
      block,
    };
  }

  upsertTemplateVirtualFileState(filePath, templateVirtualText, documentLength, options = {}) {
    this.refreshStaticFiles(options);

    const resolvedPath = normalizePath(filePath);
    const virtualFileName = getSourceAdjacentVirtualFilePath(resolvedPath, "template");
    let previous = this.virtualFiles.get(virtualFileName);
    const preludeSnapshotKey =
      typeof options.preludeSnapshotKey === "string"
        ? options.preludeSnapshotKey
        : this.getPreludeSnapshotKey(resolvedPath, templateVirtualText);

    if (
      options.dirty === false &&
      previous &&
      previous.preludeSnapshotKey === preludeSnapshotKey
    ) {
      previous.documentLength = documentLength;
      previous.mappings = Array.isArray(options.mappings)
        ? options.mappings
        : previous.mappings;
      previous.associatedScriptMappings =
        options.associatedScriptMappings instanceof Map
          ? options.associatedScriptMappings
          : previous.associatedScriptMappings instanceof Map
            ? previous.associatedScriptMappings
            : new Map();
      return {
        fileName: virtualFileName,
        preludeLength: previous.preludeLength,
        reused: true,
      };
    }

    const prelude =
      previous && previous.preludeSnapshotKey === preludeSnapshotKey
        ? previous.text.slice(0, previous.preludeLength)
        : this.buildPrelude(resolvedPath, templateVirtualText);
    // Recursive includes can rewrite this virtual file while its prelude is being built.
    previous = this.virtualFiles.get(virtualFileName);
    const text = `${prelude}${templateVirtualText}`;

    if (!previous || previous.text !== text) {
      this.documentSnapshotManager.setVirtualFileState(virtualFileName, {
        text,
        filePath: resolvedPath,
        preludeLength: prelude.length,
        preludeSnapshotKey,
        templateRegionBlocks: Array.isArray(options.templateRegionBlocks)
          ? options.templateRegionBlocks
          : [],
        kind: "template-document",
        documentLength,
        mappings: Array.isArray(options.mappings)
          ? options.mappings
          : [
              {
                sourceOffsets: [0],
                generatedOffsets: [0],
                lengths: [documentLength],
              },
            ],
        associatedScriptMappings:
          options.associatedScriptMappings instanceof Map ? options.associatedScriptMappings : new Map(),
      });
      this.projectVersion += 1;
    } else {
      previous.preludeLength = prelude.length;
      previous.preludeSnapshotKey = preludeSnapshotKey;
      previous.templateRegionBlocks = Array.isArray(options.templateRegionBlocks)
        ? options.templateRegionBlocks
        : previous.templateRegionBlocks;
      previous.documentLength = documentLength;
      previous.mappings = Array.isArray(options.mappings)
        ? options.mappings
        : previous.mappings;
      previous.associatedScriptMappings =
        options.associatedScriptMappings instanceof Map
          ? options.associatedScriptMappings
          : previous.associatedScriptMappings instanceof Map
            ? previous.associatedScriptMappings
            : new Map();
    }

    return {
      fileName: virtualFileName,
      preludeLength: prelude.length,
    };
  }

  upsertTemplateVirtualFile(filePath, documentText, options = {}) {
    const templateVirtualText = buildTemplateVirtualText(documentText);
    return this.upsertTemplateVirtualFileState(
      filePath,
      templateVirtualText,
      documentText.length,
      options
    );
  }

  upsertScriptVirtualFile(filePath, documentText, options = {}) {
    this.refreshStaticFiles(options);

    const resolvedPath = normalizePath(filePath);
    const virtualFileName = getSourceAdjacentVirtualFilePath(resolvedPath, "script");

    const sourceMappings = Array.isArray(options.mappings)
      ? options.mappings
      : createDefaultVirtualMappings(0, documentText.length);
    const transformedDocument = transformJSDocTypedDeclarationsForTypeScript(
      documentText,
      0,
      sourceMappings
    );
    const prelude = this.buildPrelude(resolvedPath, documentText);
    const text = `${prelude}${transformedDocument.text}`;
    const previous = this.virtualFiles.get(virtualFileName);

    if (!previous || previous.text !== text) {
      this.documentSnapshotManager.setVirtualFileState(virtualFileName, {
        text,
        filePath: resolvedPath,
        preludeLength: prelude.length,
        kind: "script-document",
        documentLength: documentText.length,
        mappings: transformedDocument.mappings,
        associatedScriptMappings:
          options.associatedScriptMappings instanceof Map ? options.associatedScriptMappings : new Map(),
      });
      this.projectVersion += 1;
    } else {
      previous.preludeLength = prelude.length;
      previous.documentLength = documentText.length;
      previous.mappings = transformedDocument.mappings;
      previous.associatedScriptMappings =
        options.associatedScriptMappings instanceof Map
          ? options.associatedScriptMappings
          : previous.associatedScriptMappings instanceof Map
            ? previous.associatedScriptMappings
            : new Map();
    }

    return {
      fileName: virtualFileName,
      preludeLength: prelude.length,
    };
  }

  syncPreparedDocumentVirtualCode(filePath, documentText, virtualCode, options = {}) {
    // Preludes look up the schema and ambient types repeatedly, so read each file once per preparation.
    return runStatEpoch(() =>
      this.computePreparedDocumentVirtualCode(filePath, documentText, virtualCode, options)
    );
  }

  computePreparedDocumentVirtualCode(filePath, documentText, virtualCode, options = {}) {
    const normalizedFilePath = normalizePath(filePath);
    const currentDocumentText = String(documentText || "");
    if (!virtualCode || typeof virtualCode.getEmbeddedCodes !== "function") {
      this.clearPreparedDocumentState(normalizedFilePath);
      return null;
    }

    const documentSnapshot = this.upsertDocumentSnapshot(normalizedFilePath, currentDocumentText, options);
    const snapshotFields = {
      snapshotId: documentSnapshot.snapshotId,
      contentVersion: documentSnapshot.contentVersion,
      lspVersion: documentSnapshot.lspVersion,
      contextIdentity: this.getPreparedContextIdentity(normalizedFilePath),
    };

    if (isScriptFile(normalizedFilePath)) {
      const scriptVirtual = this.upsertScriptVirtualFile(normalizedFilePath, currentDocumentText, {
        skipStaticRefresh: options.skipStaticRefresh === true,
        mappings: Array.isArray(virtualCode.mappings) ? virtualCode.mappings : undefined,
        associatedScriptMappings:
          virtualCode.associatedScriptMappings instanceof Map
            ? virtualCode.associatedScriptMappings
            : undefined,
      });
      const preparedState = {
        kind: "script",
        filePath: normalizedFilePath,
        ...snapshotFields,
        documentText: currentDocumentText,
        documentLength: currentDocumentText.length,
        script: {
          fileName: scriptVirtual.fileName,
          preludeLength: scriptVirtual.preludeLength,
        },
      };
      this.setPreparedDocumentState(normalizedFilePath, preparedState);
      return preparedState;
    }

    if (!isEjsFile(normalizedFilePath)) {
      this.clearPreparedDocumentState(normalizedFilePath);
      return null;
    }

    const preparedState = {
      kind: "ejs",
      filePath: normalizedFilePath,
      ...snapshotFields,
      documentText: currentDocumentText,
      documentLength: currentDocumentText.length,
      partial: Number.isFinite(Number(options.preferredOffset)) && options.skipUnrelatedRegions === true,
      operation: options.operation || null,
      regionGraph:
        virtualCode && typeof virtualCode.getRegionGraph === "function"
          ? virtualCode.getRegionGraph()
          : null,
      serverBlocks: [],
      template: null,
    };
    const preferredOffset = Number(options.preferredOffset);
    const shouldSkipUnrelatedRegions =
      Number.isFinite(preferredOffset) && options.skipUnrelatedRegions === true;
    const isOffsetInsideBlock = (block) =>
      block &&
      Number.isFinite(block.contentStart) &&
      Number.isFinite(block.contentEnd) &&
      preferredOffset >= block.contentStart &&
      preferredOffset <= block.contentEnd;
    const shouldPrepareEmbeddedCode = (embeddedCode) => {
      if (!shouldSkipUnrelatedRegions) {
        return true;
      }

      const metadata = embeddedCode && embeddedCode.metadata ? embeddedCode.metadata : {};
      if (embeddedCode.kind === "server-script") {
        return (
          Number.isFinite(metadata.sourceStart) &&
          Number.isFinite(metadata.sourceEnd) &&
          preferredOffset >= metadata.sourceStart &&
          preferredOffset <= metadata.sourceEnd
        );
      }

      if (embeddedCode.kind === "template") {
        const templateBlocks = Array.isArray(metadata.templateBlocks)
          ? metadata.templateBlocks
          : [];
        const serverBlocks = options.preferTemplateDocument && Array.isArray(metadata.serverBlocks)
          ? metadata.serverBlocks
          : [];
        return [...templateBlocks, ...serverBlocks].some(isOffsetInsideBlock);
      }

      return true;
    };

    // Partial preparation skips live regions, so track membership before filtering.
    const liveServerIds = new Set();
    let hasTemplate = false;
    for (const embeddedCode of virtualCode.getEmbeddedCodes()) {
      if (!embeddedCode || !embeddedCode.metadata) {
        continue;
      }
      const { stableId, blockIndex = liveServerIds.size } = embeddedCode.metadata;
      if (embeddedCode.kind === "server-script") {
        liveServerIds.add(stableId ?? blockIndex);
      } else if (embeddedCode.kind === "template") {
        hasTemplate = true;
      }
      if (!shouldPrepareEmbeddedCode(embeddedCode)) {
        continue;
      }

      const embeddedText = embeddedCode.snapshot.getText(0, embeddedCode.snapshot.getLength());
      if (embeddedCode.kind === "server-script") {
        const block = {
          index: blockIndex,
          fullStart: embeddedCode.metadata.fullStart,
          fullEnd: embeddedCode.metadata.fullEnd,
          contentStart: embeddedCode.metadata.sourceStart,
          contentEnd: embeddedCode.metadata.sourceEnd,
          content: embeddedText,
          stableId,
        };
        const serverVirtual = this.upsertVirtualFile(normalizedFilePath, block, {
          dirty: embeddedCode.metadata.dirty,
          skipStaticRefresh: options.skipStaticRefresh === true,
          mappings: Array.isArray(embeddedCode.mappings) ? embeddedCode.mappings : undefined,
          associatedScriptMappings:
            embeddedCode.associatedScriptMappings instanceof Map
              ? embeddedCode.associatedScriptMappings
              : undefined,
        });
        preparedState.serverBlocks.push({
          index: block.index,
          contentStart: block.contentStart,
          contentEnd: block.contentEnd,
          fileName: serverVirtual.fileName,
          preludeLength: serverVirtual.preludeLength,
        });
        continue;
      }

      if (embeddedCode.kind === "template") {
        const templateVirtual = this.upsertTemplateVirtualFileState(
          normalizedFilePath,
          embeddedText,
          currentDocumentText.length,
          {
            dirty: embeddedCode.metadata.dirty,
            preludeSnapshotKey: this.getTemplatePreludeSnapshotKey(
              normalizedFilePath,
              embeddedCode.metadata
            ),
            templateRegionBlocks: Array.isArray(embeddedCode.metadata.templateRegionBlocks)
              ? embeddedCode.metadata.templateRegionBlocks
              : [],
            skipStaticRefresh: options.skipStaticRefresh === true,
            mappings: Array.isArray(embeddedCode.mappings) ? embeddedCode.mappings : undefined,
            associatedScriptMappings:
              embeddedCode.associatedScriptMappings instanceof Map
                ? embeddedCode.associatedScriptMappings
                : undefined,
          }
        );
        preparedState.template = {
          fileName: templateVirtual.fileName,
          preludeLength: templateVirtual.preludeLength,
          blocks: Array.isArray(embeddedCode.metadata.templateBlocks) ? embeddedCode.metadata.templateBlocks : [],
          regionBlocks: Array.isArray(embeddedCode.metadata.templateRegionBlocks)
            ? embeddedCode.metadata.templateRegionBlocks
            : [],
        };
      }
    }

    let removed = false;
    for (const [fileName, state] of this.virtualFiles) {
      if (state.filePath !== normalizedFilePath) {
        continue;
      }
      const stale = state.block
        ? !liveServerIds.has(state.block.stableId ?? state.block.index)
        : state.kind === "template-document" && !hasTemplate;
      if (stale) {
        this.documentSnapshotManager.deleteVirtualFileState(fileName);
        removed = true;
      }
    }
    if (removed) {
      this.projectVersion += 1;
    }

    this.setPreparedDocumentState(normalizedFilePath, preparedState);
    return preparedState;
  }

  prepareDiagnosticsVirtualState(filePath, documentText, options = {}) {
    const normalizedFilePath = normalizePath(filePath);
    const currentDocumentText = String(documentText || "");
    const preparedState = this.getPreparedDocumentState(normalizedFilePath);

    if (this.isPreparedDocumentStateCurrent(preparedState, normalizedFilePath, currentDocumentText)) {
      return {
        kind: "prepared",
        state: preparedState,
      };
    }

    if (options.requirePreparedVirtualState === true) {
      return {
        kind: preparedState ? "stale-prepared" : "missing-prepared",
        state: null,
      };
    }

    if (!isEjsFile(normalizedFilePath) && !isScriptFile(normalizedFilePath)) {
      return {
        kind: "not-applicable",
        state: null,
      };
    }

    const virtualCode = createVirtualCode(
      URI.file(normalizedFilePath).toString(),
      isEjsFile(normalizedFilePath) ? "ejs" : "javascript",
      1,
      currentDocumentText
    );
    const state = this.syncPreparedDocumentVirtualCode(
      normalizedFilePath,
      currentDocumentText,
      virtualCode,
      options
    );

    return {
      kind: state ? "fallback-prepared" : "missing-prepared",
      state,
    };
  }

  getPreparedServerBlockVirtual(filePath, documentText, block, preparedState = null) {
    if (!block) {
      return null;
    }

    const state = preparedState || this.getPreparedDocumentState(filePath);
    if (
      !state ||
      state.kind !== "ejs" ||
      !this.isPreparedDocumentStateCurrent(state, filePath, documentText)
    ) {
      return null;
    }

    const preparedBlock = (state.serverBlocks || []).find((entry) =>
      entry &&
      entry.index === block.index &&
      entry.contentStart === block.contentStart &&
      entry.contentEnd === block.contentEnd
    );
    if (!preparedBlock || !preparedBlock.fileName) {
      return null;
    }

    if (!this.virtualFiles.has(preparedBlock.fileName)) {
      return null;
    }

    return {
      fileName: preparedBlock.fileName,
      preludeLength: preparedBlock.preludeLength,
      block,
    };
  }

  getPreparedTemplateVirtual(filePath, documentText, preparedState = null) {
    const state = preparedState || this.getPreparedDocumentState(filePath);
    if (
      !state ||
      state.kind !== "ejs" ||
      !this.isPreparedDocumentStateCurrent(state, filePath, documentText) ||
      !state.template ||
      !state.template.fileName
    ) {
      return null;
    }

    if (!this.virtualFiles.has(state.template.fileName)) {
      return null;
    }

    return {
      fileName: state.template.fileName,
      preludeLength: state.template.preludeLength,
    };
  }

  getPreparedVirtualStateAtOffset(filePath, documentText, offset, options = {}) {
    const preparedState = this.getPreparedDocumentState(filePath);
    if (!preparedState) {
      return null;
    }

    if (!this.isPreparedDocumentStateCurrent(preparedState, filePath, documentText)) {
      return null;
    }

    const preferTemplateDocument = !!(options && options.preferTemplateDocument);

    if (preparedState.kind === "script" && preparedState.script) {
      const virtualOffset = this.mapDocumentOffsetToVirtualOffset(
        preparedState.script.fileName,
        offset,
        offset
      );
      return {
        block: null,
        virtual: {
          fileName: preparedState.script.fileName,
          preludeLength: preparedState.script.preludeLength,
        },
        virtualOffset,
      };
    }

    if (preparedState.kind !== "ejs") {
      return null;
    }

    const isServerOffset = (preparedState.serverBlocks || []).some(
      (block) => offset >= block.contentStart && offset <= block.contentEnd
    );
    const isTemplateOffset =
      !!preparedState.template &&
      (preparedState.template.blocks || []).some(
        (block) => offset >= block.contentStart && offset <= block.contentEnd
      );

    if (preferTemplateDocument && preparedState.template && (isServerOffset || isTemplateOffset)) {
      return {
        block: null,
        virtual: {
          fileName: preparedState.template.fileName,
          preludeLength: preparedState.template.preludeLength,
        },
        virtualOffset: preparedState.template.preludeLength + offset,
      };
    }

    for (const block of preparedState.serverBlocks || []) {
      if (offset >= block.contentStart && offset <= block.contentEnd) {
        const virtualOffset = this.mapDocumentOffsetToVirtualOffset(
          block.fileName,
          offset,
          offset - block.contentStart
        );
        return {
          block,
          virtual: {
            fileName: block.fileName,
            preludeLength: block.preludeLength,
          },
          virtualOffset,
        };
      }
    }

    if (
      preparedState.template &&
      (preparedState.template.blocks || []).some((block) => offset >= block.contentStart && offset <= block.contentEnd)
    ) {
      return {
        block: null,
        virtual: {
          fileName: preparedState.template.fileName,
          preludeLength: preparedState.template.preludeLength,
        },
        virtualOffset: preparedState.template.preludeLength + offset,
      };
    }

    return null;
  }

  mapVirtualStateOffsetToDocumentOffset(state, offset, isSpanStart = false) {
    if (!state || typeof offset !== "number") {
      return null;
    }

    if (offset < state.preludeLength) {
      return null;
    }

    const relativeOffset = offset - state.preludeLength;
    // state.mappings accounts for inserted JSDoc types; the linked "root" mappings describe the text before that.
    const mappedOffset = mapGeneratedOffsetToSourceOffset(state.mappings, relativeOffset, isSpanStart);
    if (mappedOffset !== null) {
      return mappedOffset;
    }

    if (state.kind !== "template-document") {
      const precedingSegment = getMappingSegments(state.mappings)
        .filter((segment) => !segment.generatedOnly && segment.generatedEnd < relativeOffset)
        .pop();
      if (precedingSegment && getMappingSegments(state.mappings).some((segment) => segment.generatedStart > relativeOffset)) {
        return precedingSegment.sourceEnd;
      }
    }

    if (state.kind === "template-document" || state.kind === "script-document") {
      if (relativeOffset < 0 || relativeOffset > state.documentLength) {
        return null;
      }

      return relativeOffset;
    }

    const block = state.block;
    const blockContentLength = block && typeof block.content === "string"
      ? block.content.length
      : null;
    if (
      !block ||
      !Number.isFinite(block.contentStart) ||
      !Number.isFinite(blockContentLength) ||
      relativeOffset < 0 ||
      relativeOffset > blockContentLength
    ) {
      return null;
    }

    return state.block.contentStart + relativeOffset;
  }

  mapVirtualOffsetToDocumentOffset(virtualFileName, offset, isSpanStart = false) {
    const state = this.virtualFiles.get(virtualFileName);
    if (!state) {
      return null;
    }

    return this.mapVirtualStateOffsetToDocumentOffset(state, offset, isSpanStart);
  }

  mapVirtualSpanToDocumentSpan(virtualFileName, spanStart, spanLength) {
    const start = this.mapVirtualOffsetToDocumentOffset(virtualFileName, spanStart, true);
    const end = this.mapVirtualOffsetToDocumentOffset(virtualFileName, spanStart + spanLength);
    return start === null || end === null ? null : { start, end: Math.max(start, end) };
  }

  mapDocumentOffsetToVirtualOffset(virtualFileName, documentOffset, fallbackRelativeOffset) {
    const state = this.virtualFiles.get(virtualFileName);
    if (!state || typeof state.preludeLength !== "number") {
      return null;
    }

    const mappedRelativeOffset = mapSourceOffsetToGeneratedOffset(state.mappings, documentOffset);
    if (mappedRelativeOffset !== null) {
      return state.preludeLength + mappedRelativeOffset;
    }

    return state.preludeLength + fallbackRelativeOffset;
  }

  getDocumentTextForTarget(filePath, currentFilePath, currentDocumentText) {
    if (normalizePath(filePath) === normalizePath(currentFilePath)) {
      return currentDocumentText;
    }

    const text = this.readFile(filePath);
    return typeof text === "string" ? text : null;
  }

  toOffsetDefinitionTarget(filePath, documentText, offset) {
    if (typeof documentText !== "string" || typeof offset !== "number" || offset < 0) {
      return null;
    }

    const { line, character } = getLineAndCharacterFromText(documentText, offset);
    return {
      filePath: normalizePath(filePath),
      line,
      character,
    };
  }

  mapTypeScriptDefinitionToTarget(currentFilePath, currentDocumentText, definitionInfo) {
    if (!definitionInfo || !definitionInfo.fileName || !definitionInfo.textSpan) {
      return null;
    }

    const definitionFileName = normalizePath(definitionInfo.fileName);
    const virtualState = this.virtualFiles.get(definitionFileName);

    if (virtualState) {
      const targetOffset = this.mapVirtualOffsetToDocumentOffset(definitionFileName, definitionInfo.textSpan.start, true);
      if (targetOffset === null) {
        return null;
      }

      const targetDocumentText = this.getDocumentTextForTarget(
        virtualState.filePath,
        currentFilePath,
        currentDocumentText
      );
      if (targetDocumentText === null) {
        return null;
      }

      return this.toOffsetDefinitionTarget(virtualState.filePath, targetDocumentText, targetOffset);
    }

    const targetDocumentText = this.getDocumentTextForTarget(definitionFileName, currentFilePath, currentDocumentText);
    if (targetDocumentText === null) {
      return null;
    }

    return this.toOffsetDefinitionTarget(definitionFileName, targetDocumentText, definitionInfo.textSpan.start);
  }

  getTypeScriptDefinitionTarget(filePath, documentText, offset, options = {}) {
    return this.runCancellableTypeScriptOperation(options, () => {
      if (this.shouldCancelOperation(options)) {
        return null;
      }

      const virtualState = this.getVirtualStateAtOffset(filePath, documentText, offset, {
        preferTemplateDocument: true,
        requirePreparedVirtualState: options.requirePreparedVirtualState === true,
      });
      if (!virtualState || this.shouldCancelOperation(options)) {
        return null;
      }

      const definitions =
        this.languageService.getDefinitionAtPosition(virtualState.virtual.fileName, virtualState.virtualOffset) || [];

      if (!definitions.length || this.shouldCancelOperation(options)) {
        return null;
      }

      const currentFilePath = normalizePath(filePath);
      const rankedDefinitions = definitions.slice().sort((left, right) => {
        const leftIsCurrent = normalizePath(left.fileName) === currentFilePath ? 0 : 1;
        const rightIsCurrent = normalizePath(right.fileName) === currentFilePath ? 0 : 1;

        if (leftIsCurrent !== rightIsCurrent) {
          return leftIsCurrent - rightIsCurrent;
        }

        return left.textSpan.start - right.textSpan.start;
      });

      for (const definition of rankedDefinitions) {
        if (this.shouldCancelOperation(options)) {
          return null;
        }

        const target = this.mapTypeScriptDefinitionToTarget(filePath, documentText, definition);
        if (target) {
          return target;
        }
      }

      return null;
    });
  }

  mapTypeScriptReferenceToLocation(referenceEntry, isDefinition = false) {
    if (!referenceEntry || !referenceEntry.fileName || !referenceEntry.textSpan) {
      return null;
    }

    const referenceFileName = normalizePath(referenceEntry.fileName);
    const virtualState = this.virtualFiles.get(referenceFileName);
    if (virtualState) {
      const span = this.mapVirtualSpanToDocumentSpan(
        referenceFileName,
        referenceEntry.textSpan.start,
        referenceEntry.textSpan.length
      );
      if (!span) {
        return null;
      }

      return {
        filePath: normalizePath(virtualState.filePath),
        start: span.start,
        end: span.end,
        isDefinition,
      };
    }

    return {
      filePath: referenceFileName,
      start: referenceEntry.textSpan.start,
      end: referenceEntry.textSpan.start + referenceEntry.textSpan.length,
      isDefinition,
    };
  }

  getTypeScriptReferenceTargets(filePath, documentText, offset, options = {}) {
    return this.runCancellableTypeScriptOperation(options, () => {
      if (this.shouldCancelOperation(options)) {
        return null;
      }

      const virtualState = this.getVirtualStateAtOffset(filePath, documentText, offset, {
        preferTemplateDocument: true,
        requirePreparedVirtualState: options.requirePreparedVirtualState === true,
      });
      if (!virtualState || this.shouldCancelOperation(options)) {
        return null;
      }

      const referencedSymbols = this.languageService.findReferences(virtualState.virtual.fileName, virtualState.virtualOffset) || [];
      if (!referencedSymbols.length || this.shouldCancelOperation(options)) {
        return null;
      }

      const uniqueLocations = new Map();
      let hasMappedDefinition = false;
      let hasExternalReference = false;
      for (const referencedSymbol of referencedSymbols) {
        if (this.shouldCancelOperation(options)) {
          return null;
        }

        const definition = this.mapTypeScriptReferenceToLocation(referencedSymbol.definition, true);
        const definitionKey = definition ? `${definition.filePath}:${definition.start}:${definition.end}` : null;
        if (definition) {
          hasMappedDefinition = true;
          if (normalizePath(definition.filePath) !== normalizePath(filePath)) {
            hasExternalReference = true;
          }

          if (options.includeDeclaration && !uniqueLocations.has(definitionKey)) {
            uniqueLocations.set(definitionKey, {
              filePath: definition.filePath,
              start: definition.start,
              end: definition.end,
            });
          }
        }

        for (const reference of referencedSymbol.references || []) {
          if (this.shouldCancelOperation(options)) {
            return null;
          }

          const location = this.mapTypeScriptReferenceToLocation(reference, false);
          if (!location) {
            continue;
          }

          if (normalizePath(location.filePath) !== normalizePath(filePath)) {
            hasExternalReference = true;
          }

          const locationKey = `${location.filePath}:${location.start}:${location.end}`;
          if (locationKey === definitionKey && !options.includeDeclaration) {
            continue;
          }

          if (!uniqueLocations.has(locationKey)) {
            uniqueLocations.set(locationKey, {
              filePath: location.filePath,
              start: location.start,
              end: location.end,
            });
          }
        }
      }

      return {
        locations: [...uniqueLocations.values()],
        hasMappedDefinition,
        hasExternalReference,
      };
    });
  }

  getVirtualStateAtOffset(filePath, documentText, offset, options = {}) {
    const profile = options && typeof options === "object" ? options.profile : null;
    const preferTemplateDocument = !!(options && options.preferTemplateDocument);
    const startedAt = profile ? process.hrtime.bigint() : null;
    const preparedVirtualState = this.getPreparedVirtualStateAtOffset(filePath, documentText, offset, options);
    if (preparedVirtualState) {
      if (profile && startedAt) {
        profile.upsertKind =
          preparedVirtualState.block && typeof preparedVirtualState.block.index === "number"
            ? "server-block-prepared"
            : isScriptFile(filePath)
              ? "script-prepared"
              : "template-prepared";
        profile.upsertMs = 0;
        profile.getVirtualStateAtOffsetMs = elapsedMilliseconds(startedAt);
      }

      return preparedVirtualState;
    }

    if (options.requirePreparedVirtualState === true) {
      if (profile && startedAt) {
        profile.upsertKind = "missing-prepared";
        profile.upsertMs = 0;
        profile.getVirtualStateAtOffsetMs = elapsedMilliseconds(startedAt);
      }

      return null;
    }

    if (isScriptFile(filePath)) {
      const upsertStartedAt = profile ? process.hrtime.bigint() : null;
      const virtual = this.upsertScriptVirtualFile(filePath, documentText);
      const virtualOffset = this.mapDocumentOffsetToVirtualOffset(virtual.fileName, offset, offset);
      if (profile && upsertStartedAt) {
        profile.upsertKind = "script";
        profile.upsertMs = elapsedMilliseconds(upsertStartedAt);
        profile.getVirtualStateAtOffsetMs = elapsedMilliseconds(startedAt);
      }

      return {
        block: null,
        virtual,
        virtualOffset,
      };
    }

    const block = getServerBlockAtOffset(documentText, offset);
    const templateCodeBlock = getTemplateCodeBlockAtOffset(documentText, offset);
    const upsertStartedAt = profile ? process.hrtime.bigint() : null;
    const shouldUseTemplateVirtual = preferTemplateDocument && (block || templateCodeBlock);
    const virtual = shouldUseTemplateVirtual
      ? this.upsertTemplateVirtualFile(filePath, documentText)
      : block
        ? this.upsertVirtualFile(filePath, block)
        : templateCodeBlock
          ? this.upsertTemplateVirtualFile(filePath, documentText)
          : null;

    if (!virtual) {
      if (profile && startedAt) {
        profile.upsertKind = "none";
        profile.upsertMs = upsertStartedAt ? elapsedMilliseconds(upsertStartedAt) : 0;
        profile.getVirtualStateAtOffsetMs = elapsedMilliseconds(startedAt);
      }
      return null;
    }

    if (profile && startedAt) {
      profile.upsertKind = shouldUseTemplateVirtual ? "template" : block ? "server-block" : "template";
      profile.upsertMs = upsertStartedAt ? elapsedMilliseconds(upsertStartedAt) : 0;
      profile.getVirtualStateAtOffsetMs = elapsedMilliseconds(startedAt);
    }

    const virtualOffset =
      shouldUseTemplateVirtual || !block
        ? virtual.preludeLength + offset
        : this.mapDocumentOffsetToVirtualOffset(
            virtual.fileName,
            offset,
            offset - block.contentStart
          );

    return {
      block: shouldUseTemplateVirtual ? null : block,
      virtual,
      virtualOffset,
    };
  }

  getModuleMemberContextForNavigation(filePath, documentText, offset) {
    let analysisText = documentText;
    let offsetBase = 0;
    if (isEjsFile(filePath)) {
      const block = getServerBlockAtOffset(documentText, offset);
      if (!block && !getTemplateCodeBlockAtOffset(documentText, offset)) {
        return null;
      }
      analysisText = block ? block.content : buildTemplateVirtualText(documentText);
      offsetBase = block ? block.contentStart : 0;
    } else if (!isScriptFile(filePath)) {
      return null;
    }

    const analysisOffset = offset - offsetBase;
    const context = collectModuleMemberContexts(analysisText).find((entry) =>
      analysisOffset >= entry.start && analysisOffset <= entry.end
    );
    return context ? { ...context, start: context.start + offsetBase, end: context.end + offsetBase } : null;
  }

  resolveModuleMemberFile(filePath, context) {
    return context.kind === "required-module-member"
      ? this.projectIndex.resolveRequireTarget(filePath, context.modulePath, context)
      : this.projectIndex.resolveResolveTarget(filePath, context.modulePath);
  }

  getModuleMemberDefinitionInfo(filePath, context) {
    const moduleFilePath = context && this.resolveModuleMemberFile(filePath, context);
    if (!moduleFilePath) {
      return null;
    }

    return this.projectIndex
      .getModuleExportedMembers(moduleFilePath, this.getDocumentOverride(moduleFilePath))
      .find((entry) => entry.memberName === context.memberName) || null;
  }

  getModuleExportRenameContext(filePath, documentText, offset, options = {}) {
    if (!isScriptFile(filePath)) {
      return null;
    }

    let exportedMembers = this.projectIndex.getModuleExportedMembers(filePath, documentText);
    if (!options.includeModuleAliases) {
      for (const exportedMember of exportedMembers) {
        const key = collectExportKeys(documentText, exportedMember.memberName).ranges.find(
          (range) => offset >= range.start && offset <= range.end
        );
        if (key) {
          return {
            source: "module-export",
            start: key.start,
            end: key.end,
            placeholder: exportedMember.memberName,
            moduleDefinitionInfo: exportedMember,
          };
        }
      }
      // A local exported under another name is renamed on its own; callers only know the export name.
      exportedMembers = exportedMembers.filter(
        (exportedMember) => documentText.slice(exportedMember.start, exportedMember.end) === exportedMember.memberName
      );
    }
    if (!exportedMembers.length) {
      return null;
    }

    for (const exportedMember of exportedMembers) {
      if (offset >= exportedMember.start && offset <= exportedMember.end) {
        return {
          source: "module-export",
          start: exportedMember.start,
          end: exportedMember.end,
          placeholder: exportedMember.memberName,
          moduleDefinitionInfo: exportedMember,
        };
      }
    }

    this.upsertStaticFileText(filePath, documentText);

    const renameInfo = this.languageService.getRenameInfo(filePath, offset, {
      allowRenameOfImportPath: false,
    });
    if (!renameInfo || !renameInfo.canRename) {
      return null;
    }

    const locations =
      this.languageService.findRenameLocations(filePath, offset, false, false, {
        providePrefixAndSuffixTextForRename: !options.includeModuleAliases,
      }) || [];
    for (const exportedMember of exportedMembers) {
      const hasDefinitionLocation = locations.some(
        (location) =>
          normalizePath(location.fileName) === normalizePath(filePath) &&
          location.textSpan.start <= exportedMember.start &&
          location.textSpan.start + location.textSpan.length >= exportedMember.end
      );

      if (hasDefinitionLocation) {
        return {
          source: "module-export",
          start: exportedMember.start,
          end: exportedMember.end,
          placeholder: exportedMember.memberName,
          moduleDefinitionInfo: exportedMember,
        };
      }
    }

    return null;
  }

  getModuleRenameLocations(moduleDefinitionInfo, overrides = {}, options = {}) {
    return this.runCancellableTypeScriptOperation(options, () => {
      if (!moduleDefinitionInfo || !moduleDefinitionInfo.filePath || this.shouldCancelOperation(options)) {
        return {
          canRename: false,
          localizedErrorMessage: null,
          locations: [],
        };
      }

      const overrideText = overrides[normalizePath(moduleDefinitionInfo.filePath)];
      if (typeof overrideText === "string") {
        this.upsertStaticFileText(moduleDefinitionInfo.filePath, overrideText);
      } else {
        this.ensureStaticFile(moduleDefinitionInfo.filePath);
      }

      if (this.shouldCancelOperation(options)) {
        return {
          canRename: false,
          localizedErrorMessage: null,
          locations: [],
        };
      }

      const renameInfo = this.languageService.getRenameInfo(moduleDefinitionInfo.filePath, moduleDefinitionInfo.start, {
        allowRenameOfImportPath: false,
      });
      if (!renameInfo || !renameInfo.canRename || this.shouldCancelOperation(options)) {
        return {
          canRename: false,
          localizedErrorMessage: renameInfo && renameInfo.localizedErrorMessage,
          locations: [],
        };
      }

      const locations =
        this.languageService.findRenameLocations(
          moduleDefinitionInfo.filePath,
          moduleDefinitionInfo.start,
          false,
          false,
          {}
        ) || [];

      return {
        canRename: true,
        locations,
      };
    }, {
      canRename: false,
      localizedErrorMessage: null,
      locations: [],
    });
  }

  /** Collects the edits that rename an exported key and its same-named local inside the module file. */
  getModuleDefinitionRenameEdits(moduleDefinitionInfo, newName, overrides = {}, options = {}) {
    const filePath = normalizePath(moduleDefinitionInfo.filePath);
    const documentText = this.readRenameText(filePath, overrides);
    const { ranges, localStart } = collectExportKeys(documentText, moduleDefinitionInfo.memberName);
    const edits = new Map();
    if (localStart !== null) {
      this.upsertStaticFileText(filePath, documentText);
      const locations = this.runCancellableTypeScriptOperation(
        options,
        () =>
          this.languageService.findRenameLocations(filePath, localStart, false, false, {
            providePrefixAndSuffixTextForRename: true,
          }),
        []
      );
      for (const location of locations || []) {
        const target = this.mapTypeScriptReferenceToLocation(location, false);
        if (target) {
          edits.set(`${normalizePath(target.filePath)}:${target.start}`, {
            filePath: normalizePath(target.filePath),
            start: target.start,
            end: target.end,
            newText: `${location.prefixText || ""}${newName}${location.suffixText || ""}`,
          });
        }
      }
    }
    // The exported key itself changes, so it replaces a shorthand that would keep the old key.
    for (const range of ranges) {
      edits.set(`${filePath}:${range.start}`, { filePath, ...range, newText: newName });
    }
    return ranges.length ? [...edits.values()] : [];
  }

  /** Explains why callers of a module member can't all be found, or returns null. */
  getUntrackedModuleUseMessage(targetModuleFilePath, memberName, edits, overrides = {}, options = {}) {
    if (collectExportKeys(this.readRenameText(targetModuleFilePath, overrides), memberName).hasUnknownUse) {
      return `${path.basename(targetModuleFilePath)} may read "${memberName}" through \`this\` or an alias of its exports. Renaming could miss it.`;
    }

    const moduleName = path.basename(targetModuleFilePath, path.extname(targetModuleFilePath));
    // `resolve('name')` spells the file name, except for index files and escaped strings.
    const mayLoadModule = (text) => moduleName === "index" || text.includes(moduleName) || text.includes("\\");
    const filePaths = this.getRequireCallerCodeFiles().map((entry) => normalizePath(entry.filePath));
    let escapedFilePath = null;
    for (const filePath of filePaths) {
      if (this.shouldCancelOperation(options)) {
        return null;
      }
      const documentText = this.readRenameText(filePath, overrides);
      if (!mayLoadModule(documentText)) {
        continue;
      }
      let dynamicAccess = false;
      collectModuleMemberContexts(toAnalysisText(filePath, documentText), {
        onModuleEscape: (binding) => {
          const target = this.resolveModuleMemberFile(filePath, binding);
          if (target && normalizePath(target) === targetModuleFilePath) {
            escapedFilePath = escapedFilePath || filePath;
            dynamicAccess = dynamicAccess || binding.isDynamicAccess;
          }
        },
      });
      if (dynamicAccess) {
        return `${path.basename(filePath)} reads members of this module by a computed name. Renaming could miss them.`;
      }
    }
    if (!escapedFilePath) {
      return null;
    }

    const editedPositions = new Set(edits.map((edit) => `${edit.filePath}:${edit.start}`));
    for (const filePath of filePaths) {
      if (this.shouldCancelOperation(options)) {
        return null;
      }
      const documentText = this.readRenameText(filePath, overrides);
      if (!documentText.includes(memberName) && !documentText.includes("\\")) {
        continue;
      }
      const analysisText = toAnalysisText(filePath, documentText);
      const knownPositions = new Set(collectModuleMemberContexts(analysisText).map((context) => context.start));
      const hasUnknownRead = collectMemberReads(analysisText, memberName).some(
        ({ start }) => !knownPositions.has(start) && !editedPositions.has(`${filePath}:${start}`)
      );
      if (hasUnknownRead) {
        return `This module is used indirectly in ${path.basename(escapedFilePath)}, so "${memberName}" in ${path.basename(filePath)} may belong to it. Renaming could miss it.`;
      }
    }
    return null;
  }

  /** Reads a file once per rename; later steps of the same rename reuse the text kept in overrides. */
  readRenameText(filePath, overrides) {
    overrides[filePath] = overrides[filePath] ?? this.getDocumentText(filePath);
    return overrides[filePath];
  }

  /** Explains why applying the edits would change what the code means, or returns null. */
  getRenameConflictMessage(edits, oldName, newName, overrides = {}) {
    if (oldName === newName) {
      return null;
    }
    const editsByFile = new Map();
    for (const edit of edits) {
      const filePath = normalizePath(edit.filePath);
      editsByFile.set(filePath, (editsByFile.get(filePath) || []).concat(edit));
    }
    for (const [filePath, fileEdits] of editsByFile) {
      if (!isEjsFile(filePath) && !isScriptFile(filePath)) {
        continue;
      }
      const documentText = this.readRenameText(filePath, overrides);
      fileEdits.sort((left, right) => left.start - right.start);
      let renamedText = "";
      let position = 0;
      for (const edit of fileEdits) {
        renamedText += documentText.slice(position, edit.start) + edit.newText;
        position = edit.end;
      }
      renamedText += documentText.slice(position);
      if (
        changesVariableBindings(
          toAnalysisText(filePath, documentText),
          toAnalysisText(filePath, renamedText),
          fileEdits,
          oldName,
          newName
        )
      ) {
        return `Renaming "${oldName}" to "${newName}" would conflict with another name in ${path.basename(filePath)}.`;
      }
    }
    return null;
  }

  resolvePathContextTarget(filePath, pathContext) {
    if (!pathContext) {
      return null;
    }

    if (pathContext.kind === "resolve-path") {
      return this.projectIndex.resolveResolveTarget(filePath, pathContext.value);
    }

    if (pathContext.kind === "include-path") {
      return this.projectIndex.resolveIncludeTarget(filePath, pathContext.value);
    }

    if (pathContext.kind === "asset-path") {
      return this.projectIndex.resolveAssetTarget(filePath, pathContext.value);
    }

    if (pathContext.kind === "route-path") {
      const routeTarget = this.projectIndex.resolveRouteTarget(filePath, pathContext.value, {
        routeSource: pathContext.routeSource,
      });
      if (routeTarget) {
        return routeTarget;
      }

      if (shouldRoutePathResolveAsset(pathContext)) {
        return this.projectIndex.resolveAssetTarget(filePath, splitRoutePathSuffix(pathContext.value).basePath);
      }
    }

    return null;
  }

  isRoutePathAssetFallback(filePath, pathContext, targetFilePath = null) {
    if (!shouldRoutePathResolveAsset(pathContext)) {
      return false;
    }

    const routeTarget = this.projectIndex.resolveRouteTarget(filePath, pathContext.value, {
      routeSource: pathContext.routeSource,
    });
    if (routeTarget) {
      return false;
    }

    const assetTarget = this.projectIndex.resolveAssetTarget(
      filePath,
      splitRoutePathSuffix(pathContext.value).basePath
    );
    if (!assetTarget) {
      return false;
    }

    return !targetFilePath || normalizePath(assetTarget) === normalizePath(targetFilePath);
  }

  getPathReferenceContext(filePath, documentText, offset) {
    const pathContext = getPathContextAtOffset(documentText, offset, { filePath });
    if (!pathContext) {
      return null;
    }

    const targetFilePath = this.resolvePathContextTarget(filePath, pathContext);
    if (!targetFilePath) {
      return null;
    }

    const result = {
      ...pathContext,
      targetFilePath: normalizePath(targetFilePath),
    };

    if (this.isRoutePathAssetFallback(filePath, pathContext, targetFilePath)) {
      result.kind = "asset-path";
      result.routeSource = "";
    }

    if (pathContext.kind === "route-path") {
      const routeDescriptor = this.getBestRouteDescriptorForRequestPath(
        pathContext.value,
        pathContext.routeSource
      );
      if (routeDescriptor) {
        result.routeMethod = normalizeRouteMethod(routeDescriptor.method);
        result.routePath = routeDescriptor.routePath;
        result.routeSource = pathContext.routeSource || "";
      }
    }

    if (pathContext.kind === "include-path") {
      const includeLocals = this.getIncludeContractLocals(targetFilePath);
      result.includeLocals = includeLocals;
      result.includeLocalsSummary = formatIncludeLocalsSummary(includeLocals);
    }

    return result;
  }

  getPathTargetInfo(filePath, documentText, offset) {
    const pathReferenceContext = this.getPathReferenceContext(filePath, documentText, offset);
    if (pathReferenceContext) {
      return pathReferenceContext;
    }

    return this.getRequirePathTargetInfo(filePath, documentText, offset);
  }

  isPocketPagesPathLiteralAtOffset(filePath, documentText, offset) {
    return !!(
      getPathContextAtOffset(documentText, offset, { filePath }) ||
      getRequirePathContextAtOffset(documentText, offset, { filePath })
    );
  }

  getSchemaHoverInfo(filePath, documentText, offset) {
    return runStatEpoch(() => this.computeSchemaHoverInfo(filePath, documentText, offset));
  }

  computeSchemaHoverInfo(filePath, documentText, offset) {
    const analysisContext = getAnalysisContextAtOffset(filePath, documentText, offset);
    if (!analysisContext) {
      return null;
    }

    const { analysisText, analysisOffset, analysisStart } = analysisContext;
    const schemaContext = getScriptSchemaContextAtOffset(analysisText, analysisOffset, {
      collectionMethodNames: this.projectIndex.getCollectionMethodNames(),
      sourceFile: createSourceFileForText(`${filePath}.__schema_hover__.js`, analysisText),
    });
    if (!schemaContext) {
      return null;
    }

    if (schemaContext.kind === "collection-name") {
      if (
        !this.isSchemaAppReceiverContext(filePath, documentText, schemaContext, {
          analysisStart,
        }) ||
        !this.projectIndex.hasCollection(schemaContext.value)
      ) {
        return null;
      }

      const fields = this.projectIndex.getFields(schemaContext.value).map((field) => ({
        name: field.name,
        fieldType: field.type || "",
        typeText: this.projectIndex.getFieldTypeText(schemaContext.value, field.name) || "",
        required: typeof field.required === "boolean" ? field.required : null,
        isSystem: field.isSystem === true,
        relationCollectionName: field.relationCollectionName || "",
        values: Array.isArray(field.values) ? field.values : [],
        maxSelect: typeof field.maxSelect === "number" ? field.maxSelect : null,
      }));

      return {
        kind: "schema-collection",
        collectionName: schemaContext.value,
        methodName: schemaContext.methodName || "",
        fieldCount: fields.length,
        fields,
        schemaPath: this.projectIndex.getSchemaState().schemaPath,
        start: analysisStart + schemaContext.start,
        end: analysisStart + schemaContext.end,
      };
    }

    let collectionReference = null;
    if (schemaContext.kind === "record-field") {
      collectionReference = this.resolveSchemaFieldCollectionReference(filePath, documentText, schemaContext, {
        analysisText,
        analysisStart,
        analysisSourceFile: createSourceFileForText(`${filePath}.__schema_hover_field__.js`, analysisText),
      });
    } else if (schemaContext.kind === "filter-field" || schemaContext.kind === "sort-field") {
      collectionReference = this.resolveSchemaCollectionArgumentReference(filePath, documentText, schemaContext, {
        analysisText,
        analysisStart,
        analysisSourceFile: createSourceFileForText(`${filePath}.__schema_hover_field__.js`, analysisText),
      });
    }

    if (!collectionReference || !this.projectIndex.hasField(collectionReference.collectionName, schemaContext.value)) {
      return null;
    }

    const field = this.projectIndex.getFields(collectionReference.collectionName)
      .find((entry) => entry.name === schemaContext.value);
    return {
      kind: "schema-field",
      collectionName: collectionReference.collectionName,
      fieldName: schemaContext.value,
      fieldType: field && field.type ? field.type : "",
      typeText: this.projectIndex.getFieldTypeText(collectionReference.collectionName, schemaContext.value) || "",
      required: field && typeof field.required === "boolean" ? field.required : null,
      isSystem: !!(field && field.isSystem),
      relationCollectionName: field && field.relationCollectionName ? field.relationCollectionName : "",
      values: field && Array.isArray(field.values) ? field.values : [],
      maxSelect: field && typeof field.maxSelect === "number" ? field.maxSelect : null,
      source:
        schemaContext.kind === "filter-field"
          ? "filter"
          : schemaContext.kind === "sort-field"
            ? "sort"
            : schemaContext.accessMethod || "record",
      schemaPath: this.projectIndex.getSchemaState().schemaPath,
      start: analysisStart + schemaContext.start,
      end: analysisStart + schemaContext.end,
    };
  }

  getRequirePathTargetInfo(filePath, documentText, offset) {
    const requireContext = getRequirePathContextAtOffset(documentText, offset, { filePath });
    if (!requireContext) {
      return null;
    }

    const targetFilePath = this.projectIndex.resolveRequireTarget(filePath, requireContext.value, requireContext);
    if (!targetFilePath) {
      return null;
    }

    return {
      ...requireContext,
      targetFilePath: normalizePath(targetFilePath),
    };
  }

  getPrivateIncludeReferenceContext(filePath) {
    if (!isEjsFile(filePath) || !isPrivatePagesFile(filePath)) {
      return null;
    }

    return {
      kind: "include-path",
      targetFilePath: normalizePath(filePath),
    };
  }

  getFileReferenceQuery(filePath) {
    const normalizedFilePath = normalizePath(filePath);

    if (isPrivatePagesFile(normalizedFilePath)) {
      if (isEjsFile(normalizedFilePath)) {
        return {
          kind: "private-partial",
          targetFilePath: normalizedFilePath,
          command: "pocketpagesServerScript.allFileReferences",
          title: "PocketPages: All File References",
          emptyMessage: "No include() callers found for this partial.",
        };
      }

      if (isScriptFile(normalizedFilePath)) {
        return {
          kind: "private-module",
          targetFilePath: normalizedFilePath,
          command: "pocketpagesServerScript.allFileReferences",
          title: "PocketPages: All File References",
          emptyMessage: "No resolve() or require() callers found for this module.",
        };
      }
    }

    if (isSchemaSupportOnlyHookScriptFile(this.appRoot, normalizedFilePath)) {
      return {
        kind: "hook-script-module",
        targetFilePath: normalizedFilePath,
        command: "pocketpagesServerScript.allFileReferences",
        title: "PocketPages: All File References",
        emptyMessage: "No require() callers found for this hook script.",
      };
    }

    const assetDescriptor = this.projectIndex.getAssetDescriptorByFilePath(normalizedFilePath);
    if (assetDescriptor) {
      return {
        kind: "asset-file",
        targetFilePath: normalizedFilePath,
        command: "pocketpagesServerScript.allFileReferences",
        title: "PocketPages: All File References",
        emptyMessage: `No asset() callers found for ${assetDescriptor.relativePath}.`,
        assetPath: `/${assetDescriptor.relativePath}`,
      };
    }

    const routeEntry = this.projectIndex.getStaticRouteEntryByFilePath(normalizedFilePath);
    if (routeEntry) {
      return {
        kind: "route-file",
        targetFilePath: normalizedFilePath,
        command: "pocketpagesServerScript.allFileReferences",
        title: "PocketPages: All File References",
        emptyMessage: `No callers found for route ${routeEntry.routePath}.`,
        routePath: routeEntry.routePath,
        routeMethod: routeEntry.method || "PAGE",
      };
    }

    const routeDescriptor = this.projectIndex.describeRouteFilePath(normalizedFilePath);
    if (!routeDescriptor) {
      return null;
    }

    return {
      kind: "route-file",
      targetFilePath: normalizedFilePath,
      command: "pocketpagesServerScript.allFileReferences",
      title: "PocketPages: All File References",
      emptyMessage: `No callers found for route ${routeDescriptor.routePath}.`,
      routePath: routeDescriptor.routePath,
      routeMethod: routeDescriptor.method || "PAGE",
    };
  }

  collectPathReferenceLocations(pathKind, targetFilePath, overrides = {}, options = {}) {
    const normalizedTargetFilePath = normalizePath(targetFilePath);
    const uniqueLocations = new Map();
    const callerFiles = pathKind === "route-path"
      ? this.projectIndex.getRoutePathCallerFiles()
      : this.projectIndex.getPagesCodeFiles();

    for (const entry of callerFiles) {
      if (this.shouldCancelOperation(options)) {
        return [];
      }

      const codeFilePath = normalizePath(entry.filePath);
      const documentText =
        Object.prototype.hasOwnProperty.call(overrides, codeFilePath) ? overrides[codeFilePath] : this.getDocumentText(codeFilePath);

      for (const pathContext of collectPathContexts(documentText, { filePath: codeFilePath })) {
        if (this.shouldCancelOperation(options)) {
          return [];
        }

        if (pathContext.kind !== pathKind) {
          continue;
        }

        if (
          pathKind === "route-path" &&
          this.projectIndex.isRoutePathAssetScriptFile(codeFilePath) &&
          !String(pathContext.routeSource || "").startsWith("fetch-")
        ) {
          continue;
        }

        const resolvedTargetFilePath = this.resolvePathContextTarget(codeFilePath, pathContext);
        if (!resolvedTargetFilePath || normalizePath(resolvedTargetFilePath) !== normalizedTargetFilePath) {
          continue;
        }

        const locationKey = `${codeFilePath}:${pathContext.start}:${pathContext.end}`;
        if (!uniqueLocations.has(locationKey)) {
          uniqueLocations.set(locationKey, {
            filePath: codeFilePath,
            start: pathContext.start,
            end: pathContext.end,
          });
        }
      }
    }

    return [...uniqueLocations.values()];
  }

  collectRequireReferenceLocations(targetFilePath, overrides = {}, options = {}) {
    const normalizedTargetFilePath = normalizePath(targetFilePath);
    const uniqueLocations = new Map();

    for (const entry of this.getRequireCallerCodeFiles()) {
      if (this.shouldCancelOperation(options)) {
        return [];
      }

      const codeFilePath = normalizePath(entry.filePath);
      const documentText =
        Object.prototype.hasOwnProperty.call(overrides, codeFilePath) ? overrides[codeFilePath] : this.getDocumentText(codeFilePath);

      for (const requireContext of collectStaticRequireCallContexts(documentText, { filePath: codeFilePath })) {
        if (this.shouldCancelOperation(options)) {
          return [];
        }

        const resolvedTargetFilePath = this.projectIndex.resolveRequireTarget(codeFilePath, requireContext.value, requireContext);
        if (!resolvedTargetFilePath || normalizePath(resolvedTargetFilePath) !== normalizedTargetFilePath) {
          continue;
        }

        const locationKey = `${codeFilePath}:${requireContext.start}:${requireContext.end}`;
        if (!uniqueLocations.has(locationKey)) {
          uniqueLocations.set(locationKey, {
            filePath: codeFilePath,
            start: requireContext.start,
            end: requireContext.end,
          });
        }
      }
    }

    return [...uniqueLocations.values()];
  }

  mergeReferenceLocations(...referenceGroups) {
    const uniqueLocations = new Map();

    for (const group of referenceGroups) {
      for (const location of group || []) {
        const locationKey = `${normalizePath(location.filePath)}:${location.start}:${location.end}`;
        if (!uniqueLocations.has(locationKey)) {
          uniqueLocations.set(locationKey, {
            filePath: normalizePath(location.filePath),
            start: location.start,
            end: location.end,
          });
        }
      }
    }

    return [...uniqueLocations.values()];
  }

  getFileReferenceTargets(filePath, documentText, options = {}) {
    const referenceQuery = this.getFileReferenceQuery(filePath);
    if (!referenceQuery) {
      return null;
    }

    const overrides = this.getPagesCodeOverrides({
      ...(options.documentOverrides || {}),
      [normalizePath(filePath)]: documentText,
    });

    if (referenceQuery.kind === "private-partial") {
      return this.collectPathReferenceLocations("include-path", referenceQuery.targetFilePath, overrides, options);
    }

    if (referenceQuery.kind === "private-module") {
      return this.mergeReferenceLocations(
        this.collectPathReferenceLocations("resolve-path", referenceQuery.targetFilePath, overrides, options),
        this.collectRequireReferenceLocations(referenceQuery.targetFilePath, overrides, options)
      );
    }

    if (referenceQuery.kind === "hook-script-module") {
      return this.collectRequireReferenceLocations(referenceQuery.targetFilePath, overrides, options);
    }

    if (referenceQuery.kind === "asset-file") {
      return this.mergeReferenceLocations(
        this.collectPathReferenceLocations("asset-path", referenceQuery.targetFilePath, overrides, options),
        this.collectPathReferenceLocations("route-path", referenceQuery.targetFilePath, overrides, options)
      );
    }

    if (referenceQuery.kind === "route-file") {
      return this.collectPathReferenceLocations("route-path", referenceQuery.targetFilePath, overrides, options);
    }

    return null;
  }

  getFileRenameEdits(oldFilePath, newFilePath, documentOverrides = {}) {
    const normalizedOldFilePath = normalizePath(oldFilePath);
    const normalizedNewFilePath = normalizePath(newFilePath);
    const overrides = this.getPagesCodeOverrides(documentOverrides);
    const uniqueEdits = new Map();

    for (const edit of this.getRouteParamFileRenameEdits(normalizedOldFilePath, normalizedNewFilePath, overrides)) {
      setUniqueTextEdit(uniqueEdits, edit);
    }

    for (const edit of this.getRouteDirectoryRenameEdits(normalizedOldFilePath, normalizedNewFilePath, overrides)) {
      setUniqueTextEdit(uniqueEdits, edit);
    }

    for (const edit of this.getDirectoryReferenceRenameEdits(normalizedOldFilePath, normalizedNewFilePath, overrides)) {
      setUniqueTextEdit(uniqueEdits, edit);
    }

    if (isChildPath(path.join(this.appRoot, "pb_hooks"), normalizedOldFilePath)) {
      for (const edit of this.getRequireFileRenameEdits(normalizedOldFilePath, normalizedNewFilePath, overrides)) {
        setUniqueTextEdit(uniqueEdits, edit);
      }
    }

    const referenceQuery = this.getFileReferenceQuery(normalizedOldFilePath);
    if (!referenceQuery) {
      if (uniqueEdits.size > 0) {
        this.projectIndex.invalidateStructureForFile(normalizedOldFilePath);
        this.projectIndex.invalidateStructureForFile(normalizedNewFilePath);
      }

      return [...uniqueEdits.values()];
    }

    if (referenceQuery.kind === "private-partial") {
      for (const edit of this.getIncludeFileRenameEdits(normalizedOldFilePath, normalizedNewFilePath, overrides)) {
        setUniqueTextEdit(uniqueEdits, edit);
      }
    }

    if (referenceQuery.kind === "private-module") {
      for (const edit of this.getResolveFileRenameEdits(normalizedOldFilePath, normalizedNewFilePath, overrides)) {
        setUniqueTextEdit(uniqueEdits, edit);
      }
    }

    if (referenceQuery.kind === "asset-file") {
      for (const edit of this.getAssetFileRenameEdits(normalizedOldFilePath, normalizedNewFilePath, overrides)) {
        setUniqueTextEdit(uniqueEdits, edit);
      }
    }

    if (referenceQuery.kind === "route-file") {
      const oldRouteDescriptor = this.projectIndex.describeRouteFilePath(normalizedOldFilePath);
      const newRouteDescriptor = this.projectIndex.describeRouteFilePath(normalizedNewFilePath);
      const oldRouteMethod = normalizeRouteMethod(referenceQuery.routeMethod);
      if (
        oldRouteDescriptor &&
        newRouteDescriptor &&
        normalizeRouteMethod(oldRouteDescriptor.method) === oldRouteMethod &&
        normalizeRouteMethod(newRouteDescriptor.method) === oldRouteMethod
      ) {
        for (const edit of this.getRouteFileRenameEdits({
          oldFilePath: normalizedOldFilePath,
          oldRouteDescriptor,
          oldRoutePath: referenceQuery.routePath,
          oldRouteMethod,
          newRouteDescriptor,
          newRoutePath: newRouteDescriptor.routePath,
        }, overrides)) {
          setUniqueTextEdit(uniqueEdits, edit);
        }
      }
    }

    this.projectIndex.invalidateStructureForFile(normalizedOldFilePath);
    this.projectIndex.invalidateStructureForFile(normalizedNewFilePath);

    return [...uniqueEdits.values()];
  }

  getFileSymbolMetadata(filePath) {
    const normalizedFilePath = normalizePath(filePath);
    const appRelativePath = toPortablePath(path.relative(this.appRoot, normalizedFilePath));
    const routeDescriptor = this.projectIndex.getRouteDescriptorByFilePath(normalizedFilePath);
    if (routeDescriptor) {
      return {
        containerName: "Routes",
        detail: appRelativePath,
        kind: "file",
        name:
          routeDescriptor.method && routeDescriptor.method !== "PAGE"
            ? `Route ${routeDescriptor.method} ${routeDescriptor.routePath}`
            : `Route ${routeDescriptor.routePath}`,
      };
    }

    const assetDescriptor = this.projectIndex.getAssetDescriptorByFilePath(normalizedFilePath);
    if (assetDescriptor) {
      return {
        containerName: "Assets",
        detail: assetDescriptor.relativePath,
        kind: "file",
        name: `Asset /${assetDescriptor.relativePath}`,
      };
    }

    if (isPrivatePagesFile(normalizedFilePath)) {
      const baseName = path.basename(normalizedFilePath);
      return {
        containerName: isEjsFile(normalizedFilePath) ? "Partials" : "Modules",
        detail: appRelativePath,
        kind: isEjsFile(normalizedFilePath) ? "file" : "module",
        name: isEjsFile(normalizedFilePath)
          ? `Partial ${baseName}`
          : `Module ${baseName}`,
      };
    }

    if (isScriptFile(normalizedFilePath) && path.basename(normalizedFilePath).startsWith("+")) {
      return {
        containerName: "Hooks",
        detail: appRelativePath,
        kind: "module",
        name: `Hook ${path.basename(normalizedFilePath)}`,
      };
    }

    return null;
  }

  getTemplateDocumentSymbolEntry(documentText, serverBlocks = []) {
    const exclusionRanges = (Array.isArray(serverBlocks) ? serverBlocks : [])
      .map((block) => ({
        start: Math.max(0, Number(block && block.fullStart) || 0),
        end: Math.max(0, Number(block && block.fullEnd) || 0),
      }))
      .filter((range) => range.end > range.start)
      .sort((left, right) => left.start - right.start);
    const sourceText = String(documentText || "");
    let exclusionIndex = 0;
    let templateStart = null;
    let templateEnd = null;

    for (let index = 0; index < sourceText.length; index += 1) {
      while (
        exclusionIndex < exclusionRanges.length &&
        index >= exclusionRanges[exclusionIndex].end
      ) {
        exclusionIndex += 1;
      }

      if (
        exclusionIndex < exclusionRanges.length &&
        index >= exclusionRanges[exclusionIndex].start &&
        index < exclusionRanges[exclusionIndex].end
      ) {
        continue;
      }

      if (!/\S/.test(sourceText[index])) {
        continue;
      }

      if (templateStart === null) {
        templateStart = index;
      }
      templateEnd = index + 1;
    }

    if (templateStart === null || templateEnd === null) {
      return null;
    }

    return {
      children: [],
      detail: "HTML / EJS template",
      end: templateEnd,
      kind: "namespace",
      name: "Template",
      selectionEnd: templateStart + 1,
      selectionStart: templateStart,
      start: templateStart,
    };
  }

  getDocumentSymbolEntries(filePath, documentText) {
    if (!isEjsFile(filePath)) {
      return [];
    }

    const symbolMetadata = this.getFileSymbolMetadata(filePath) || {
      containerName: "Documents",
      detail: toPortablePath(path.relative(this.appRoot, filePath)),
      kind: "file",
      name: path.basename(filePath),
    };
    const sourceText = String(documentText || "");
    const serverBlocks = _extractServerBlocks(sourceText);
    const childSymbols = [];

    for (const block of serverBlocks) {
      const contentSelectionStart =
        typeof block.contentStart === "number" && block.contentStart < sourceText.length
          ? block.contentStart
          : Math.max(0, Number(block.fullStart) || 0);
      childSymbols.push({
        children: [],
        detail: "<script server>",
        end: Math.max(contentSelectionStart + 1, Number(block.fullEnd) || contentSelectionStart + 1),
        kind: "namespace",
        name: serverBlocks.length > 1 ? `Server ${block.index + 1}` : "Server",
        selectionEnd: contentSelectionStart + 1,
        selectionStart: contentSelectionStart,
        start: Math.max(0, Number(block.fullStart) || 0),
      });
    }

    const templateSymbolEntry = this.getTemplateDocumentSymbolEntry(sourceText, serverBlocks);
    if (templateSymbolEntry) {
      childSymbols.push(templateSymbolEntry);
    }

    for (const pathContext of collectPathContexts(sourceText, { filePath })) {
      if (pathContext.kind !== "include-path") {
        continue;
      }

      const targetFilePath = this.projectIndex.resolveIncludeTarget(filePath, pathContext.value);
      childSymbols.push({
        children: [],
        detail: targetFilePath
          ? toPortablePath(path.relative(this.appRoot, targetFilePath))
          : pathContext.value,
        end: pathContext.end,
        kind: "string",
        name: `Include ${path.basename(pathContext.value) || pathContext.value}`,
        selectionEnd: pathContext.end,
        selectionStart: pathContext.start,
        start: pathContext.start,
      });
    }

    childSymbols.sort((left, right) => {
      if (left.start !== right.start) {
        return left.start - right.start;
      }

      return left.end - right.end;
    });

    return [
      {
        children: childSymbols,
        detail: symbolMetadata.detail,
        end: Math.max(sourceText.length, 1),
        kind: symbolMetadata.kind,
        name: symbolMetadata.name,
        selectionEnd: Math.min(Math.max(sourceText.length, 1), 1),
        selectionStart: 0,
        start: 0,
      },
    ];
  }

  getWorkspaceSymbolEntries(query = "", options = {}) {
    if (this.shouldCancelOperation(options)) {
      return [];
    }

    const normalizedQuery = String(query || "").trim().toLowerCase();
    const uniqueEntries = new Map();
    const graphState = this.projectIndex.getPagesGraphState();
    if (this.shouldCancelOperation(options)) {
      return [];
    }

    let visitedCount = 0;
    for (const entry of graphState.allFiles) {
      visitedCount += 1;
      if (visitedCount % 32 === 0 && this.shouldCancelOperation(options)) {
        return [];
      }

      const symbolMetadata = this.getFileSymbolMetadata(entry.filePath);
      if (!symbolMetadata) {
        continue;
      }

      const searchableText = [
        symbolMetadata.name,
        symbolMetadata.detail,
        symbolMetadata.containerName,
        toPortablePath(path.relative(this.appRoot, entry.filePath)),
      ]
        .filter(Boolean)
        .join("\n")
        .toLowerCase();
      if (normalizedQuery && !searchableText.includes(normalizedQuery)) {
        continue;
      }

      const entryKey = `${normalizePath(entry.filePath)}:${symbolMetadata.name}`;
      if (uniqueEntries.has(entryKey)) {
        continue;
      }

      uniqueEntries.set(entryKey, {
        containerName: symbolMetadata.containerName,
        detail: symbolMetadata.detail,
        end: 0,
        filePath: normalizePath(entry.filePath),
        kind: symbolMetadata.kind,
        name: symbolMetadata.name,
        selectionEnd: 0,
        selectionStart: 0,
        start: 0,
      });
    }

    if (this.shouldCancelOperation(options)) {
      return [];
    }

    return [...uniqueEntries.values()].sort((left, right) => {
      if (left.name !== right.name) {
        return left.name.localeCompare(right.name);
      }

      return left.filePath.localeCompare(right.filePath);
    });
  }

  getCallerDocumentText(filePath, overrides = {}) {
    const normalizedFilePath = normalizePath(filePath);
    if (Object.prototype.hasOwnProperty.call(overrides, normalizedFilePath)) {
      return overrides[normalizedFilePath];
    }

    const documentText = this.getDocumentText(normalizedFilePath);
    overrides[normalizedFilePath] = documentText;
    return documentText;
  }

  getRenameDocumentText(oldFilePath, newFilePath, overrides = {}) {
    const normalizedOldFilePath = normalizePath(oldFilePath);
    const normalizedNewFilePath = normalizePath(newFilePath);

    if (Object.prototype.hasOwnProperty.call(overrides, normalizedNewFilePath)) {
      return overrides[normalizedNewFilePath];
    }

    if (Object.prototype.hasOwnProperty.call(overrides, normalizedOldFilePath)) {
      return overrides[normalizedOldFilePath];
    }

    if (fileExists(normalizedNewFilePath)) {
      const documentText = readFileText(normalizedNewFilePath);
      overrides[normalizedNewFilePath] = documentText;
      return documentText;
    }

    return this.getCallerDocumentText(normalizedOldFilePath, overrides);
  }

  getRouteParamRenamePairsForPath(oldFilePath, newFilePath) {
    return routeParamRenamePairs(
      this.projectIndex.getRouteParamEntries(oldFilePath),
      this.projectIndex.getRouteParamEntries(newFilePath)
    );
  }

  getRouteParamRenameTargetFiles(oldPath, newPath) {
    const normalizedOldPath = normalizePath(oldPath);
    const normalizedNewPath = normalizePath(newPath);
    const extension = path.extname(normalizedOldPath).toLowerCase();
    const oldRelativeSegments = toPortablePath(path.relative(this.projectIndex.pagesRoot, normalizedOldPath))
      .split("/")
      .filter(Boolean);

    if (
      normalizedOldPath === this.projectIndex.pagesRoot ||
      !isChildPath(this.projectIndex.pagesRoot, normalizedOldPath) ||
      oldRelativeSegments.includes("_private") ||
      oldRelativeSegments.includes("assets")
    ) {
      return [];
    }

    if (ROUTE_PARAM_CODE_EXTENSIONS.has(extension)) {
      return [{
        oldFilePath: normalizedOldPath,
        newFilePath: normalizedNewPath,
      }];
    }

    if (
      normalizedOldPath === normalizedNewPath ||
      !isChildPath(this.projectIndex.pagesRoot, normalizedOldPath)
    ) {
      return [];
    }

    return this.projectIndex.getPagesCodeFiles()
      .map((entry) => normalizePath(entry.filePath))
      .filter((filePath) => isChildPath(normalizedOldPath, filePath) || filePath === normalizedOldPath)
      .filter((filePath) => ROUTE_PARAM_CODE_EXTENSIONS.has(path.extname(filePath).toLowerCase()))
      .map((filePath) => ({
        oldFilePath: filePath,
        newFilePath: rewriteDirectoryChildPath(filePath, normalizedOldPath, normalizedNewPath),
      }));
  }

  getRouteParamFileRenameEdits(oldPath, newPath, overrides = {}) {
    const uniqueEdits = new Map();

    for (const target of this.getRouteParamRenameTargetFiles(oldPath, newPath)) {
      const pairs = this.getRouteParamRenamePairsForPath(target.oldFilePath, target.newFilePath);
      if (!pairs.length) {
        continue;
      }

      const sourceText = this.getRenameDocumentText(target.oldFilePath, target.newFilePath, overrides);
      const analysisText = isEjsFile(target.oldFilePath)
        ? buildTemplateVirtualText(sourceText)
        : sourceText;
      const edits = collectRouteParamReferenceEdits(analysisText, pairs, {
        filePath: target.oldFilePath,
      });

      for (const edit of edits) {
        const normalizedEdit = {
          filePath: target.newFilePath,
          start: edit.start,
          end: edit.end,
          newText: edit.newText,
        };
        uniqueEdits.set(
          `${normalizedEdit.filePath}:${normalizedEdit.start}:${normalizedEdit.end}:${normalizedEdit.newText}`,
          normalizedEdit
        );
      }
    }

    return [...uniqueEdits.values()];
  }

  getExtractPartialEdits(filePath, documentText, range, partialName) {
    const normalizedFilePath = normalizePath(filePath);
    if (!isEjsFile(normalizedFilePath)) {
      return {
        ok: false,
        message: "Extract Partial is only available in EJS files.",
      };
    }

    const sourceText = String(documentText || "");
    const start = Math.max(0, Math.min(sourceText.length, Number(range && range.start) || 0));
    const end = Math.max(0, Math.min(sourceText.length, Number(range && range.end) || 0));
    if (end <= start) {
      return {
        ok: false,
        message: "Select template markup before extracting a partial.",
      };
    }

    if (hasServerBlockOverlap(sourceText, start, end)) {
      return {
        ok: false,
        message: "Extract Partial cannot move <script server> content.",
      };
    }

    const requestPath = normalizePartialRequestPath(partialName);
    if (!requestPath) {
      return {
        ok: false,
        message: "Use a relative EJS partial name, for example card or cards/card.ejs.",
      };
    }

    const currentDirectory = normalizePath(path.dirname(normalizedFilePath));
    const privateDirectory = isPrivatePagesFile(normalizedFilePath)
      ? currentDirectory
      : normalizePath(path.join(currentDirectory, "_private"));
    const partialFilePath = normalizePath(path.join(privateDirectory, requestPath));
    if (!isChildPath(privateDirectory, partialFilePath) && privateDirectory !== partialFilePath) {
      return {
        ok: false,
        message: "Partial output must stay under the route _private directory.",
      };
    }
    if (fileExists(partialFilePath)) {
      return {
        ok: false,
        message: "Partial file already exists.",
      };
    }

    if (this.projectIndex.resolveIncludeTarget(normalizedFilePath, requestPath)) {
      return {
        ok: false,
        message: "A parent _private directory already has a partial with this name.",
      };
    }

    const selectedText = sourceText.slice(start, end);
    const { message, localNames } = analyzeExtractSelection(sourceText, start, end, EXTRACT_PARTIAL_GLOBAL_NAMES);
    if (message) {
      return { ok: false, message };
    }

    const localsText = localNames.length ? `, { ${localNames.join(", ")} }` : "";
    const replacementText = `<%- include('${requestPath}'${localsText}) %>`;
    const partialText = selectedText.endsWith("\n") ? selectedText : `${selectedText}\n`;

    return {
      ok: true,
      partialFilePath,
      requestPath,
      locals: localNames,
      edits: [{
        filePath: normalizedFilePath,
        start,
        end,
        newText: replacementText,
      }],
      creates: [{
        filePath: partialFilePath,
        text: partialText,
      }],
    };
  }

  getIncludeFileRenameEdits(oldTargetFilePath, newTargetFilePath, overrides = {}) {
    const edits = [];
    for (const entry of this.projectIndex.getPagesCodeFiles()) {
      const filePath = normalizePath(entry.filePath);
      const documentText = this.getCallerDocumentText(filePath, overrides);
      const pathContexts = collectPathContexts(documentText, { filePath });

      for (const pathContext of pathContexts) {
        if (pathContext.kind !== "include-path") {
          continue;
        }

        if (!this.isIncludeRequestForTarget(filePath, pathContext.value, oldTargetFilePath)) {
          continue;
        }

        const newValue = this.buildUpdatedIncludeRequestPath(filePath, pathContext.value, oldTargetFilePath, newTargetFilePath);
        if (!newValue || newValue === pathContext.value) {
          continue;
        }

        edits.push({
          filePath,
          start: pathContext.start,
          end: pathContext.end,
          newText: newValue,
        });
      }
    }

    return edits;
  }

  getResolveFileRenameEdits(oldTargetFilePath, newTargetFilePath, overrides = {}) {
    const edits = [];
    for (const entry of this.projectIndex.getPagesCodeFiles()) {
      const filePath = normalizePath(entry.filePath);
      const documentText = this.getCallerDocumentText(filePath, overrides);
      const pathContexts = collectPathContexts(documentText, { filePath });

      for (const pathContext of pathContexts) {
        if (pathContext.kind !== "resolve-path") {
          continue;
        }

        if (!this.isResolveRequestForTarget(filePath, pathContext.value, oldTargetFilePath)) {
          continue;
        }

        const newValue = this.buildUpdatedResolveRequestPath(filePath, pathContext.value, oldTargetFilePath, newTargetFilePath);
        if (!newValue || newValue === pathContext.value) {
          continue;
        }

        edits.push({
          filePath,
          start: pathContext.start,
          end: pathContext.end,
          newText: newValue,
        });
      }
    }

    return edits;
  }

  /** Updates static require() paths between moved and unmoved files, including the moved files' own paths. */
  getRequireFileRenameEdits(oldPath, newPath, overrides = {}) {
    const edits = [];
    const toNewPath = (filePath) => rewriteDirectoryChildPath(filePath, oldPath, newPath);
    const moveFile = (filePath) => (normalizePath(filePath) === oldPath ? newPath : toNewPath(filePath));
    const toOldPath = (filePath) => (filePath === newPath ? oldPath : rewriteDirectoryChildPath(filePath, newPath, oldPath));

    for (const entry of this.getRequireCallerCodeFiles()) {
      const filePath = normalizePath(entry.filePath);
      // The files may already have moved on disk. Then the paths in them still belong to the old location.
      const pathBeforeMove = toOldPath(filePath);
      const oldCallerPath = fileExists(pathBeforeMove) ? filePath : pathBeforeMove;
      const newCallerPath = moveFile(oldCallerPath);
      const isCallerMoved = newCallerPath !== oldCallerPath;
      const documentText = this.getCallerDocumentText(filePath, overrides);

      for (const requireContext of collectStaticRequireCallContexts(documentText, { filePath })) {
        const oldTargetPath = this.projectIndex
          .getRequireCandidatePaths(oldCallerPath, requireContext.value, requireContext)
          .map((candidatePath) => normalizePath(candidatePath))
          .find((candidatePath) =>
            candidatePath === oldPath ||
            fileExists(candidatePath) ||
            (isChildPath(oldPath, candidatePath) && fileExists(moveFile(candidatePath)))
          );
        const newTargetPath = oldTargetPath ? moveFile(oldTargetPath) : null;
        if (!newTargetPath || (!isCallerMoved && newTargetPath === oldTargetPath)) {
          continue;
        }

        const isStillResolved = isCallerMoved && this.projectIndex
          .getRequireCandidatePaths(newCallerPath, requireContext.value, requireContext)
          .some((candidatePath) => normalizePath(candidatePath) === newTargetPath);
        const newValue = isStillResolved
          ? null
          : this.buildUpdatedRequireRequestPath(newCallerPath, requireContext.value, newTargetPath, requireContext);
        if (!newValue || newValue === requireContext.value) {
          continue;
        }

        edits.push({
          filePath: newCallerPath,
          start: requireContext.start,
          end: requireContext.end,
          newText: newValue,
        });
      }
    }

    return edits;
  }

  isAssetRequestForTarget(filePath, requestPath, targetFilePath) {
    const resolvedTargetFilePath = this.projectIndex.resolveAssetTarget(filePath, requestPath);
    return !!resolvedTargetFilePath && normalizePath(resolvedTargetFilePath) === normalizePath(targetFilePath);
  }

  buildUpdatedAssetRequestPath(filePath, currentRequestPath, _oldTargetFilePath, newTargetFilePath) {
    const normalizedCurrentRequestPath = String(currentRequestPath || "").trim();
    const currentDir = normalizePath(path.dirname(filePath));
    const assetDescriptor = this.projectIndex.getAssetDescriptorByFilePath(newTargetFilePath);
    if (!assetDescriptor) {
      return null;
    }

    if (normalizedCurrentRequestPath.startsWith("/")) {
      return `/${assetDescriptor.relativePath}`;
    }

    if (
      normalizedCurrentRequestPath.startsWith("./") ||
      normalizedCurrentRequestPath.startsWith("../")
    ) {
      return toRelativeSpecifier(path.relative(currentDir, assetDescriptor.filePath), {
        leadingDot: true,
      });
    }

    return toRelativeSpecifier(path.relative(currentDir, assetDescriptor.filePath));
  }

  getAssetFileRenameEdits(oldTargetFilePath, newTargetFilePath, overrides = {}) {
    const edits = [];
    for (const entry of this.projectIndex.getPagesCodeFiles()) {
      const filePath = normalizePath(entry.filePath);
      const documentText = this.getCallerDocumentText(filePath, overrides);
      const pathContexts = collectPathContexts(documentText, { filePath });

      for (const pathContext of pathContexts) {
        if (pathContext.kind !== "asset-path" && !shouldRoutePathResolveAsset(pathContext)) {
          continue;
        }

        const pathParts = splitRoutePathSuffix(pathContext.value);
        const requestPath = pathParts.basePath;

        if (!this.isAssetRequestForTarget(filePath, requestPath, oldTargetFilePath)) {
          continue;
        }

        const newValue = this.buildUpdatedAssetRequestPath(
          filePath,
          requestPath,
          oldTargetFilePath,
          newTargetFilePath
        );
        const newRequestValue = newValue ? `${newValue}${pathParts.suffix}` : null;
        if (!newRequestValue || newRequestValue === pathContext.value) {
          continue;
        }

        edits.push({
          filePath,
          start: pathContext.start,
          end: pathContext.end,
          newText: newRequestValue,
        });
      }
    }

    return edits;
  }

  getBestRouteDescriptorForRequestPath(requestPath, routeSource, options = {}) {
    const normalizedRequestPath = normalizeRouteRequestPath(requestPath);
    if (!normalizedRequestPath) {
      return null;
    }

    const preferredMethods = getPreferredRouteMethods(routeSource);
    const requestSegments = splitNormalizedRouteRequestPath(normalizedRequestPath);
    const excludedFilePaths = new Set(
      [
        options.excludeFilePath,
        ...(Array.isArray(options.excludeFilePaths) ? options.excludeFilePaths : []),
      ]
        .filter(Boolean)
        .map((filePath) => normalizePath(filePath))
    );
    const matchingEntries = [];

    for (const descriptor of this.projectIndex.getRouteState().descriptors) {
      if (excludedFilePaths.has(normalizePath(descriptor.filePath))) {
        continue;
      }

      const matchState = getRouteRequestMatchState(descriptor.routeSegments, requestSegments);
      if (!matchState) {
        continue;
      }

      matchingEntries.push({
        ...descriptor,
        ...matchState,
      });
    }

    const syntheticDescriptor = options.syntheticDescriptor || null;
    if (
      syntheticDescriptor &&
      !excludedFilePaths.has(normalizePath(syntheticDescriptor.filePath))
    ) {
      const matchState = getRouteRequestMatchState(
        syntheticDescriptor.routeSegments,
        requestSegments
      );
      if (matchState) {
        const normalizedSyntheticFilePath = normalizePath(syntheticDescriptor.filePath);
        const hasMatchingEntry = matchingEntries.some(
          (entry) =>
            normalizePath(entry.filePath) === normalizedSyntheticFilePath &&
            normalizeRouteMethod(entry.method) ===
              normalizeRouteMethod(syntheticDescriptor.method)
        );
        if (!hasMatchingEntry) {
          matchingEntries.push({
            ...syntheticDescriptor,
            filePath: normalizedSyntheticFilePath,
            ...matchState,
          });
        }
      }
    }

    if (!matchingEntries.length) {
      return null;
    }

    matchingEntries.sort((left, right) => {
      const leftRank = this.projectIndex.getRouteEntryRank(left, preferredMethods);
      const rightRank = this.projectIndex.getRouteEntryRank(right, preferredMethods);
      if (leftRank !== rightRank) {
        return leftRank - rightRank;
      }

      if (left.dynamicSegmentCount !== right.dynamicSegmentCount) {
        return left.dynamicSegmentCount - right.dynamicSegmentCount;
      }

      if (left.segmentCount !== right.segmentCount) {
        return right.segmentCount - left.segmentCount;
      }

      return left.filePath.localeCompare(right.filePath);
    });

    const bestEntry = matchingEntries[0];
    return Number.isFinite(this.projectIndex.getRouteEntryRank(bestEntry, preferredMethods))
      ? bestEntry
      : null;
  }

  getBestStaticRouteEntryForPath(routePath, routeSource, options = {}) {
    const normalizedRoutePath = normalizeRouteRequestPath(routePath);
    if (!normalizedRoutePath) {
      return null;
    }

    const excludedFilePath = options.excludeFilePath ? normalizePath(options.excludeFilePath) : "";
    const preferredMethods = getPreferredRouteMethods(routeSource);
    const entries = [];

    for (const entry of this.projectIndex.getStaticRouteEntries()) {
      if (entry.routePath !== normalizedRoutePath) {
        continue;
      }

      if (excludedFilePath && normalizePath(entry.filePath) === excludedFilePath) {
        continue;
      }

      entries.push(entry);
    }

    const syntheticEntry = options.syntheticEntry || null;
    if (syntheticEntry && syntheticEntry.routePath === normalizedRoutePath) {
      const normalizedSyntheticFilePath = normalizePath(syntheticEntry.filePath);
      if (!excludedFilePath || normalizedSyntheticFilePath !== excludedFilePath) {
        const alreadyIncluded = entries.some(
          (entry) =>
            normalizePath(entry.filePath) === normalizedSyntheticFilePath &&
            normalizeRouteMethod(entry.method) === normalizeRouteMethod(syntheticEntry.method)
        );
        if (!alreadyIncluded) {
          entries.push({
            filePath: normalizedSyntheticFilePath,
            method: normalizeRouteMethod(syntheticEntry.method) === "PAGE" ? null : normalizeRouteMethod(syntheticEntry.method),
            routePath: normalizedRoutePath,
          });
        }
      }
    }

    if (!entries.length) {
      return null;
    }

    entries.sort((left, right) => {
      const leftRank = this.projectIndex.getRouteEntryRank(left, preferredMethods);
      const rightRank = this.projectIndex.getRouteEntryRank(right, preferredMethods);
      if (leftRank !== rightRank) {
        return leftRank - rightRank;
      }

      return left.filePath.localeCompare(right.filePath);
    });

    const bestEntry = entries[0];
    return Number.isFinite(this.projectIndex.getRouteEntryRank(bestEntry, preferredMethods))
      ? bestEntry
      : null;
  }

  shouldRenameRoutePathContext(pathContext, routeRenameContext) {
    if (!pathContext || pathContext.kind !== "route-path") {
      return false;
    }

    const normalizedCurrentRequestPath = normalizeRouteRequestPath(
      splitRoutePathSuffix(pathContext.value).basePath
    );
    if (!normalizedCurrentRequestPath) {
      return false;
    }

    const bestEntryWithOld = this.getBestRouteDescriptorForRequestPath(
      normalizedCurrentRequestPath,
      pathContext.routeSource,
      {
        syntheticDescriptor: routeRenameContext.oldRouteDescriptor,
      }
    );
    if (!bestEntryWithOld || normalizePath(bestEntryWithOld.filePath) !== routeRenameContext.oldFilePath) {
      return false;
    }

    const excludeFilePaths = [
      routeRenameContext.oldFilePath,
      ...(Array.isArray(routeRenameContext.excludeFilePaths) ? routeRenameContext.excludeFilePaths : []),
    ];
    const bestEntryWithoutOld = this.getBestRouteDescriptorForRequestPath(
      normalizedCurrentRequestPath,
      pathContext.routeSource,
      { excludeFilePaths }
    );
    // Links stay only when another file serves the same route. A broader dynamic route such as
    // [id].ejs would open a different page.
    return !bestEntryWithoutOld || bestEntryWithoutOld.dynamicSegmentCount > bestEntryWithOld.dynamicSegmentCount;
  }

  getRouteFileRenameEdits(routeRenameContext, overrides = {}) {
    const edits = [];
    for (const entry of this.projectIndex.getRoutePathCallerFiles()) {
      const filePath = normalizePath(entry.filePath);
      const documentText = this.getCallerDocumentText(filePath, overrides);
      const pathContexts = collectPathContexts(documentText, { filePath });

      for (const pathContext of pathContexts) {
        if (
          this.projectIndex.isRoutePathAssetScriptFile(filePath) &&
          !String(pathContext.routeSource || "").startsWith("fetch-")
        ) {
          continue;
        }

        if (!this.shouldRenameRoutePathContext(pathContext, routeRenameContext)) {
          continue;
        }

        const newValue = this.buildUpdatedRouteRequestPath(
          pathContext.value,
          routeRenameContext
        );
        if (!newValue || newValue === pathContext.value) {
          continue;
        }

        edits.push({
          filePath,
          start: pathContext.start,
          end: pathContext.end,
          newText: newValue,
        });
      }
    }

    return edits;
  }

  getRouteDirectoryRenameEdits(oldDirectoryPath, newDirectoryPath, overrides = {}) {
    const normalizedOldDirectoryPath = normalizePath(oldDirectoryPath);
    const normalizedNewDirectoryPath = normalizePath(newDirectoryPath);
    if (
      normalizedOldDirectoryPath === normalizedNewDirectoryPath ||
      normalizedOldDirectoryPath === this.projectIndex.pagesRoot ||
      !isChildPath(this.projectIndex.pagesRoot, normalizedOldDirectoryPath)
    ) {
      return [];
    }

    const oldRelativeSegments = toPortablePath(path.relative(this.projectIndex.pagesRoot, normalizedOldDirectoryPath))
      .split("/")
      .filter(Boolean);
    if (oldRelativeSegments.includes("_private") || oldRelativeSegments.includes("assets")) {
      return [];
    }

    const edits = [];
    const routeDescriptors = this.projectIndex.getRouteState().descriptors.filter((descriptor) =>
      descriptor && isChildPath(normalizedOldDirectoryPath, normalizePath(descriptor.filePath))
    );
    const oldRouteFilePaths = routeDescriptors.map((descriptor) => normalizePath(descriptor.filePath));
    for (const oldRouteDescriptor of routeDescriptors) {
      const oldRouteFilePath = normalizePath(oldRouteDescriptor.filePath);
      const newRouteFilePath = rewriteDirectoryChildPath(
        oldRouteFilePath,
        normalizedOldDirectoryPath,
        normalizedNewDirectoryPath
      );
      const newPageFilePath = oldRouteDescriptor.pageFilePath
        ? rewriteDirectoryChildPath(
            oldRouteDescriptor.pageFilePath,
            normalizedOldDirectoryPath,
            normalizedNewDirectoryPath
          )
        : newRouteFilePath;
      const newPageDescriptor = this.projectIndex.describeRouteFilePath(newPageFilePath);
      const newRouteDescriptor = newPageDescriptor && oldRouteDescriptor.pageFilePath
        ? {
            ...newPageDescriptor,
            filePath: newRouteFilePath,
            pageFilePath: newPageFilePath,
            method: oldRouteDescriptor.method,
          }
        : newPageDescriptor;
      const oldRouteMethod = normalizeRouteMethod(oldRouteDescriptor.method);
      if (!newRouteDescriptor || normalizeRouteMethod(newRouteDescriptor.method) !== oldRouteMethod) {
        continue;
      }

      const routeFileRenameEdits = this.getRouteFileRenameEdits({
        oldFilePath: oldRouteFilePath,
        oldRouteDescriptor,
        oldRoutePath: oldRouteDescriptor.routePath,
        oldRouteMethod,
        excludeFilePaths: oldRouteFilePaths,
        newRouteDescriptor,
        newRoutePath: newRouteDescriptor.routePath,
      }, overrides);

      for (const edit of routeFileRenameEdits) {
        edits.push({
          ...edit,
          filePath: rewriteDirectoryChildPath(
            edit.filePath,
            normalizedOldDirectoryPath,
            normalizedNewDirectoryPath
          ),
        });
      }
    }

    return edits;
  }

  getDirectoryReferenceRenameEdits(oldDirectoryPath, newDirectoryPath, overrides = {}) {
    const normalizedOldDirectoryPath = normalizePath(oldDirectoryPath);
    const normalizedNewDirectoryPath = normalizePath(newDirectoryPath);
    if (
      normalizedOldDirectoryPath === normalizedNewDirectoryPath ||
      !isChildPath(this.projectIndex.pagesRoot, normalizedOldDirectoryPath)
    ) {
      return [];
    }

    const graphState = this.projectIndex.getPagesGraphState();
    const oldChildFilePaths = graphState.allFiles
      .map((entry) => normalizePath(entry.filePath))
      .filter((filePath) => isChildPath(normalizedOldDirectoryPath, filePath))
      .sort((left, right) => left.localeCompare(right));
    if (!oldChildFilePaths.length) {
      return [];
    }

    const uniqueEdits = new Map();
    for (const oldChildFilePath of oldChildFilePaths) {
      const newChildFilePath = rewriteDirectoryChildPath(
        oldChildFilePath,
        normalizedOldDirectoryPath,
        normalizedNewDirectoryPath
      );
      const referenceQuery = this.getFileReferenceQuery(oldChildFilePath);
      if (!referenceQuery || referenceQuery.kind === "route-file") {
        continue;
      }

      if (referenceQuery.kind === "private-partial") {
        for (const edit of this.getIncludeFileRenameEdits(oldChildFilePath, newChildFilePath, overrides)) {
          setUniqueTextEdit(uniqueEdits, edit);
        }
        continue;
      }

      if (referenceQuery.kind === "private-module") {
        for (const edit of this.getResolveFileRenameEdits(oldChildFilePath, newChildFilePath, overrides)) {
          setUniqueTextEdit(uniqueEdits, edit);
        }
        continue;
      }

      if (referenceQuery.kind === "asset-file") {
        for (const edit of this.getAssetFileRenameEdits(oldChildFilePath, newChildFilePath, overrides)) {
          setUniqueTextEdit(uniqueEdits, edit);
        }
      }
    }

    return [...uniqueEdits.values()];
  }

  isIncludeRequestForTarget(filePath, requestPath, targetFilePath) {
    const normalizedTargetFilePath = normalizePath(targetFilePath);
    for (const candidatePath of this.projectIndex.getIncludeCandidatePaths(filePath, requestPath)) {
      const normalizedCandidatePath = normalizePath(candidatePath);
      if (normalizedCandidatePath === normalizedTargetFilePath) {
        return true;
      }

      if (fileExists(normalizedCandidatePath)) {
        return false;
      }
    }

    return false;
  }

  includeRequestMatchesTargetAtBase(basePath, requestPath, targetFilePath) {
    const normalizedTargetFilePath = normalizePath(targetFilePath);
    return this.projectIndex.getIncludeRequestVariants(requestPath).some((requestVariant) =>
      normalizePath(path.join(basePath, requestVariant)) === normalizedTargetFilePath
    );
  }

  isResolveRequestForTarget(filePath, requestPath, targetFilePath) {
    const normalizedTargetFilePath = normalizePath(targetFilePath);
    for (const candidatePath of this.projectIndex.getResolveCandidatePaths(filePath, requestPath)) {
      const normalizedCandidatePath = normalizePath(candidatePath);
      if (normalizedCandidatePath === normalizedTargetFilePath) {
        return true;
      }

      if (fileExists(normalizedCandidatePath)) {
        return false;
      }
    }

    return false;
  }

  getMatchingIncludeRoot(filePath, requestPath, targetFilePath) {
    const normalizedRequestPath = String(requestPath || "").trim();

    for (const privateRoot of this.projectIndex.getPrivateSearchRoots(filePath)) {
      if (this.includeRequestMatchesTargetAtBase(privateRoot, normalizedRequestPath, targetFilePath)) {
        return privateRoot;
      }
    }

    return null;
  }

  getMatchingResolveRoot(filePath, requestPath, targetFilePath) {
    return this.projectIndex.getResolveMatchingRoot(filePath, requestPath, targetFilePath);
  }

  buildUpdatedIncludeRequestPath(filePath, currentRequestPath, oldTargetFilePath, newTargetFilePath) {
    const normalizedCurrentRequestPath = String(currentRequestPath || "").trim();
    if (!isRuntimeIncludeRequestPath(normalizedCurrentRequestPath)) {
      return null;
    }

    const formatNextRequestPath = (nextRequestPath) => {
      const formatted = preserveIncludeRequestExtensionStyle(normalizedCurrentRequestPath, nextRequestPath);
      return isRuntimeIncludeRequestPath(formatted) ? formatted : null;
    };

    if (normalizedCurrentRequestPath.startsWith("/")) {
      return formatNextRequestPath(`/${toPortablePath(path.relative(this.projectIndex.pagesRoot, newTargetFilePath))}`);
    }

    const matchedPrivateRoot = this.getMatchingIncludeRoot(filePath, normalizedCurrentRequestPath, oldTargetFilePath);
    if (matchedPrivateRoot && normalizedCurrentRequestPath.startsWith("./")) {
      const relativeRequestPath = formatNextRequestPath(
        toRelativeSpecifier(path.relative(matchedPrivateRoot, newTargetFilePath), { leadingDot: true })
      );
      if (relativeRequestPath) {
        return relativeRequestPath;
      }
    }
    if (matchedPrivateRoot && isSameOrChildPath(matchedPrivateRoot, newTargetFilePath)) {
      return formatNextRequestPath(toPortablePath(path.relative(matchedPrivateRoot, newTargetFilePath)));
    }

    for (const privateRoot of this.projectIndex.getPrivateSearchRoots(filePath)) {
      if (isSameOrChildPath(privateRoot, newTargetFilePath)) {
        return formatNextRequestPath(toPortablePath(path.relative(privateRoot, newTargetFilePath)));
      }
    }

    return null;
  }

  buildUpdatedResolveRequestPath(filePath, currentRequestPath, oldTargetFilePath, newTargetFilePath) {
    const normalizedCurrentRequestPath = String(currentRequestPath || "").trim();
    const leadingSlashPrefix = normalizedCurrentRequestPath.match(/^\/+/);
    const isExplicitRelativeRequest =
      normalizedCurrentRequestPath.startsWith("./") || normalizedCurrentRequestPath.startsWith("../");
    const matchedPrivateRoot = this.getMatchingResolveRoot(filePath, currentRequestPath, oldTargetFilePath);
    const candidateRoots = [];

    if (matchedPrivateRoot && (isExplicitRelativeRequest || isSameOrChildPath(matchedPrivateRoot, newTargetFilePath))) {
      candidateRoots.push(matchedPrivateRoot);
    }

    for (const privateRoot of this.projectIndex.getResolveSearchRoots(filePath, currentRequestPath)) {
      if (!isSameOrChildPath(privateRoot, newTargetFilePath)) {
        continue;
      }

      if (!candidateRoots.includes(privateRoot)) {
        candidateRoots.push(privateRoot);
      }
    }

    for (const privateRoot of candidateRoots) {
      let requestPath = toPortablePath(path.relative(privateRoot, newTargetFilePath));
      requestPath = stripKnownExtension(requestPath, [".js", ".cjs", ".mjs"]);
      if (requestPath.endsWith("/index")) {
        requestPath = requestPath.slice(0, -"/index".length);
      }

      if (!requestPath) {
        continue;
      }

      if (leadingSlashPrefix) {
        return `${leadingSlashPrefix[0]}${requestPath}`;
      }

      if (isExplicitRelativeRequest) {
        return requestPath.startsWith("../") ? requestPath : `./${requestPath}`;
      }

      return requestPath;
    }

    return null;
  }

  buildUpdatedRouteRequestPath(currentRequestPath, oldRoutePath, newRoutePath) {
    const routeRenameContext =
      oldRoutePath && typeof oldRoutePath === "object"
        ? oldRoutePath
        : {
            oldRoutePath,
            newRoutePath,
          };
    const normalizedOldRoutePath = normalizeRouteRequestPath(routeRenameContext.oldRoutePath);
    const normalizedNewRoutePath = normalizeRouteRequestPath(routeRenameContext.newRoutePath);
    if (!normalizedOldRoutePath || !normalizedNewRoutePath) {
      return null;
    }

    const { basePath, suffix } = splitRoutePathSuffix(currentRequestPath);
    const normalizedBasePath = normalizeRouteRequestPath(basePath);
    if (!normalizedBasePath) {
      return null;
    }

    if (normalizedBasePath === normalizedOldRoutePath) {
      return `${normalizedNewRoutePath}${suffix}`;
    }

    const oldRouteDescriptor =
      routeRenameContext.oldRouteDescriptor ||
      this.projectIndex.describeRouteFilePath(routeRenameContext.oldFilePath || "");
    const newRouteDescriptor =
      routeRenameContext.newRouteDescriptor ||
      this.projectIndex.describeRouteFilePath(routeRenameContext.newFilePath || "");
    if (!oldRouteDescriptor || !newRouteDescriptor) {
      return null;
    }

    const matchState = getRouteRequestMatchState(
      oldRouteDescriptor.routeSegments,
      splitNormalizedRouteRequestPath(normalizedBasePath)
    );
    if (!matchState) {
      return null;
    }

    const rewrittenBasePath = buildConcreteRoutePathFromSegments(
      newRouteDescriptor.routeSegments,
      matchState.dynamicValueGroups
    );
    if (!rewrittenBasePath) {
      return null;
    }

    return `${rewrittenBasePath}${suffix}`;
  }

  buildUpdatedRequireRequestPath(filePath, currentRequestPath, newTargetFilePath, options = {}) {
    const normalizedCurrentRequestPath = String(currentRequestPath || "").trim();
    const keepExtension = !!path.extname(normalizedCurrentRequestPath);
    const rootKind = String(options.rootKind || "");

    if (rootKind === "__hooks") {
      const hooksRoot = normalizePath(path.join(this.projectIndex.appRoot, "pb_hooks"));
      if (!isSameOrChildPath(hooksRoot, newTargetFilePath)) {
        return null;
      }

      let requestPath = toPortablePath(path.relative(hooksRoot, newTargetFilePath));
      if (!keepExtension) {
        requestPath = stripKnownExtension(requestPath, [".js", ".cjs", ".mjs", ".json"]);
      }

      return `/${requestPath}`;
    }

    if (normalizedCurrentRequestPath.startsWith("/")) {
      let requestPath = toPortablePath(path.relative(this.projectIndex.appRoot, newTargetFilePath));
      if (!keepExtension) {
        requestPath = stripKnownExtension(requestPath, [".js", ".cjs", ".mjs", ".json"]);
      }

      return `/${requestPath}`;
    }

    let requestPath = toRelativeSpecifier(path.relative(path.dirname(filePath), newTargetFilePath), { leadingDot: true });
    if (!keepExtension) {
      requestPath = stripKnownExtension(requestPath, [".js", ".cjs", ".mjs", ".json"]);
    }

    return requestPath;
  }

  collectModuleMemberUsageLocations(targetModuleFilePath, memberName, overrides = {}, options = {}) {
    const normalizedTargetFilePath = normalizePath(targetModuleFilePath);
    const uniqueLocations = new Map();

    // Hook scripts outside pages, such as jobs, can load the same module.
    for (const entry of this.getRequireCallerCodeFiles()) {
      if (this.shouldCancelOperation(options)) {
        return [];
      }

      const codeFilePath = normalizePath(entry.filePath);
      const documentText = this.readRenameText(codeFilePath, overrides);
      // Escaped identifiers and quoted binding keys can spell the member without its literal name.
      if (!documentText.includes(memberName) && !documentText.includes("\\")) {
        continue;
      }
      const contexts = collectModuleMemberContexts(toAnalysisText(codeFilePath, documentText));

      for (const context of contexts) {
        if (this.shouldCancelOperation(options)) {
          return [];
        }

        if (context.memberName !== memberName) {
          continue;
        }

        const resolvedModuleFilePath = this.resolveModuleMemberFile(codeFilePath, context);
        if (!resolvedModuleFilePath || normalizePath(resolvedModuleFilePath) !== normalizedTargetFilePath) {
          continue;
        }

        const locationKey = `${codeFilePath}:${context.start}:${context.end}`;
        if (!uniqueLocations.has(locationKey)) {
          const location = {
            filePath: codeFilePath,
            start: context.start,
            end: context.end,
          };
          if (options.includeRenameMetadata) {
            location.canRenameModuleMember = context.canRenameModuleMember !== false;
            location.shorthand = context.rangeKind === "shorthand";
          }
          uniqueLocations.set(locationKey, location);
        }
      }
    }

    return [...uniqueLocations.values()];
  }

  collectModuleMemberUsageEdits(targetModuleFilePath, memberName, newName, overrides = {}, options = {}) {
    return this.collectModuleMemberUsageLocations(targetModuleFilePath, memberName, overrides, {
      includeRenameMetadata: true,
      shouldCancel: options.shouldCancel,
    })
      .filter((location) => location.canRenameModuleMember !== false)
      .map((location) => ({
        filePath: location.filePath,
        start: location.start,
        end: location.end,
        newText: location.shorthand ? `${memberName}: ${newName}` : newName,
      }));
  }

  getCompletionData(filePath, documentText, offset, options = {}) {
    const shouldCancel = typeof options.shouldCancel === "function" ? options.shouldCancel : null;
    return runStatEpoch(() =>
      this.runWithCancellationProbe(shouldCancel, () => {
        try {
          return completionFeatureHandlers.getCompletionData(this, filePath, documentText, offset, options);
        } catch (error) {
          if (isOperationCanceledException(error)) {
            return null;
          }
          throw error;
        }
      })
    );
  }

  getCustomCompletionData(filePath, documentText, offset) {
    return runStatEpoch(() =>
      completionFeatureHandlers.getCustomCompletionData(this, filePath, documentText, offset)
    );
  }

  getCompletionDetails(virtualFileName, virtualOffset, name, source) {
    return completionFeatureHandlers.getCompletionDetails(
      this,
      virtualFileName,
      virtualOffset,
      name,
      source
    );
  }

  getQuickInfo(filePath, documentText, offset, options = {}) {
    return runStatEpoch(() =>
      this.runCancellableTypeScriptOperation(options, () =>
        completionFeatureHandlers.getQuickInfo(this, filePath, documentText, offset, options)
      )
    );
  }

  getSignatureHelp(filePath, documentText, offset, options = {}) {
    return runStatEpoch(() =>
      completionFeatureHandlers.getSignatureHelp(
        this,
        filePath,
        documentText,
        offset,
        options
      )
    );
  }

  getCustomSignatureHelp(filePath, documentText, offset) {
    return completionFeatureHandlers.getCustomSignatureHelp(this, filePath, documentText, offset);
  }

  getExistingRoutePeerFiles(routeDir) {
    const candidates = [
      { kind: "load", method: null, basename: "+load" },
      { kind: "method", method: "GET", basename: "+get" },
      { kind: "method", method: "POST", basename: "+post" },
      { kind: "method", method: "PUT", basename: "+put" },
      { kind: "method", method: "PATCH", basename: "+patch" },
      { kind: "method", method: "DELETE", basename: "+delete" },
    ].map((candidate) => ({ ...candidate, fileName: `${candidate.basename}.js` }));

    return candidates
      .map((candidate) => ({
        kind: candidate.kind,
        method: candidate.method,
        fileName: candidate.fileName,
        filePath: normalizePath(path.join(routeDir, candidate.fileName)),
      }))
      .filter((candidate) => fileExists(candidate.filePath));
  }

  getAncestorSpecialFileChain(routeDir, fileNames) {
    const pagesRoot = this.projectIndex.pagesRoot;
    const candidateFileNames = Array.isArray(fileNames) ? fileNames : [fileNames];
    const chain = [];
    let currentDir = normalizePath(routeDir);

    while (currentDir === pagesRoot || currentDir.startsWith(`${pagesRoot}/`)) {
      for (const fileName of candidateFileNames) {
        const candidatePath = normalizePath(path.join(currentDir, fileName));
        if (fileExists(candidatePath)) {
          chain.unshift(candidatePath);
        }
      }

      if (currentDir === pagesRoot) {
        break;
      }
      currentDir = normalizePath(path.dirname(currentDir));
    }

    return chain;
  }

  getRouteExplanationDescriptor(filePath) {
    const normalizedFilePath = normalizePath(filePath);
    const directDescriptor = this.projectIndex.getRouteDescriptorByFilePath(normalizedFilePath) ||
      this.projectIndex.describeRouteFilePath(normalizedFilePath);
    if (directDescriptor) {
      return {
        descriptor: directDescriptor,
        sourceKind: "route",
        routeDir: normalizePath(path.dirname(normalizedFilePath)),
      };
    }

    const basename = getScriptFileBasename(normalizedFilePath);
    if (path.extname(normalizedFilePath) === ".js" && (basename === "+load" || basename === "+middleware")) {
      const routeDir = normalizePath(path.dirname(normalizedFilePath));
      const pages = this.projectIndex.getRouteState().descriptors.filter((entry) =>
        path.extname(entry.filePath) === ".ejs" && path.dirname(entry.filePath) === routeDir
      );
      return {
        descriptor: pages.find((entry) => path.basename(entry.filePath) === "index.ejs") || pages[0] || null,
        sourceKind: basename === "+load" ? "loader" : "middleware",
        routeDir,
      };
    }

    return {
      descriptor: null,
      sourceKind: isPrivatePagesFile(normalizedFilePath)
        ? isEjsFile(normalizedFilePath) ? "private-partial" : "private-module"
        : "file",
      routeDir: normalizePath(path.dirname(normalizedFilePath)),
    };
  }

  getCurrentRouteExplanation(filePath, documentText = null) {
    const normalizedFilePath = normalizePath(filePath);
    const appRelativePath = toPortablePath(path.relative(this.appRoot, normalizedFilePath));
    const pagesRelativePath = toPortablePath(path.relative(this.projectIndex.pagesRoot, normalizedFilePath));
    const explanationDescriptor = this.getRouteExplanationDescriptor(normalizedFilePath);
    const descriptor = explanationDescriptor.descriptor;
    const sourceText =
      typeof documentText === "string"
        ? documentText
        : this.getCallerDocumentText(normalizedFilePath);
    const pathContexts = collectPathContexts(sourceText, { filePath: normalizedFilePath });
    const referenceQuery = this.getFileReferenceQuery(normalizedFilePath);
    const references = referenceQuery
      ? this.getFileReferenceTargets(normalizedFilePath, sourceText, { includeDeclaration: false }) || []
      : [];
    const routeParamFilePath = descriptor && descriptor.filePath
      ? descriptor.filePath
      : normalizedFilePath;

    return {
      ok: true,
      filePath: normalizedFilePath,
      appRoot: this.appRoot,
      appRelativePath,
      pagesRelativePath,
      sourceKind: explanationDescriptor.sourceKind,
      route: descriptor
        ? {
            method: normalizeRouteMethod(descriptor.method),
            path: descriptor.routePath,
            filePath: descriptor.filePath,
            isStaticRoute: !!descriptor.isStaticRoute,
          }
        : null,
      params: this.projectIndex.getRouteParamEntries(routeParamFilePath).map((entry) => entry.name),
      layoutChain: this.getAncestorSpecialFileChain(explanationDescriptor.routeDir, "+layout.ejs"),
      middlewareChain: descriptor ? this.getAncestorSpecialFileChain(explanationDescriptor.routeDir, "+middleware.js") : [],
      loaders: descriptor ? this.getExistingRoutePeerFiles(explanationDescriptor.routeDir) : [],
      references: {
        queryKind: referenceQuery ? referenceQuery.kind : null,
        count: references.length,
      },
      outgoing: {
        routeLinks: pathContexts.filter((context) => context.kind === "route-path").length,
        includes: pathContexts.filter((context) => context.kind === "include-path").length,
        resolves: pathContexts.filter((context) => context.kind === "resolve-path").length,
        assets: pathContexts.filter((context) => context.kind === "asset-path").length,
      },
    };
  }

  getCodeLensEntries(filePath, documentText) {
    const entries = [];
    const routeDescriptor = this.projectIndex.getRouteDescriptorByFilePath(filePath);
    if (routeDescriptor) {
      entries.push({
        title: `Route: ${normalizeRouteMethod(routeDescriptor.method)} ${routeDescriptor.routePath}`,
        start: 0,
      });
    }

    for (const pathContext of collectPathContexts(documentText, { filePath })) {
      if (pathContext.kind !== "include-path") {
        continue;
      }

      const targetFilePath = this.projectIndex.resolveIncludeTarget(filePath, pathContext.value);
      if (!targetFilePath) {
        continue;
      }

      const title = this.getIncludeCodeLensTitle(targetFilePath, {
        includeLocals: false,
      });
      entries.push({
        title,
        start: pathContext.start,
        targetFilePath: normalizePath(targetFilePath),
        data: {
          kind: "include-locals",
          targetFilePath: normalizePath(targetFilePath),
        },
      });
    }

    const referenceQuery = this.getFileReferenceQuery(filePath);
    if (!referenceQuery) {
      return entries;
    }

    let summaryTitle = "Show route callers";
    if (referenceQuery.kind === "private-partial") {
      summaryTitle = "Show partial callers";
    } else if (referenceQuery.kind === "private-module" || referenceQuery.kind === "hook-script-module") {
      summaryTitle = "Show module callers";
    } else if (referenceQuery.kind === "asset-file") {
      summaryTitle = "Show asset callers";
    }

    entries.push({
      title: summaryTitle,
      command: "pocketpagesServerScript.allFileReferences",
      start: 0,
    });

    return entries;
  }

  getIncludeCodeLensTitle(targetFilePath, options = {}) {
    const normalizedTargetFilePath = normalizePath(targetFilePath);
    const targetLabel = toPortablePath(path.relative(this.appRoot, normalizedTargetFilePath));
    if (options.includeLocals === false) {
      return `-> ${targetLabel} | locals: ...`;
    }

    const includeLocals = this.getIncludeContractLocals(normalizedTargetFilePath);
    const includeLocalsSummary = formatIncludeLocalsSummary(includeLocals, { limit: 4 });
    return `-> ${targetLabel} | ${includeLocalsSummary}`;
  }

  collectPrivateResolveDiagnostics(filePath, documentAnalysis) {
    if (!isPrivatePagesFile(filePath)) {
      return [];
    }

    return documentAnalysis.getPrivateResolveCallSpans().map((span) => ({
      code: "pp-private-resolve",
      category: ts.DiagnosticCategory.Warning,
      message: "Do not use resolve() inside _private files. Resolve dependencies in the entry and pass them in.",
      start: span.start,
      end: span.end,
    }));
  }

  getPocketPagesJSDocTypeCodeActions(filePath, documentText, range) {
    if (!range || typeof range.start !== "number" || typeof range.end !== "number") {
      return [];
    }

    const normalizedFilePath = normalizePath(filePath);
    const currentText = String(documentText || "");
    if (isScriptFile(normalizedFilePath)) {
      return collectPocketPagesJSDocTypeActionsForScript(
        currentText,
        null,
        this.projectIndex,
        range,
        0
      );
    }

    if (!isEjsFile(normalizedFilePath)) {
      return [];
    }

    const actions = [];
    for (const block of _extractServerBlocks(currentText)) {
      if (!rangesOverlap(block.contentStart, block.contentEnd, range.start, range.end)) {
        continue;
      }

      actions.push(...collectPocketPagesJSDocTypeActionsForScript(
        block.content,
        null,
        this.projectIndex,
        range,
        block.contentStart
      ));
    }

    return actions;
  }

  collectServerBlockDiagnostics(filePath, documentText, blocks, collectionMethodNames, documentAnalysis, options = {}) {
    const includeSemanticDiagnostics = options.includeSemanticDiagnostics !== false;
    const includeTypeScriptDiagnostics = options.includeTypeScriptDiagnostics !== false;
    const preparedDocumentState = options.preparedDocumentState || null;
    const profile = options.profile || null;
    const shouldCancel =
      options && typeof options.shouldCancel === "function"
        ? options.shouldCancel
        : null;
    const regionCache =
      options && options.regionCache && typeof options.regionCache === "object"
        ? options.regionCache
        : null;
    const semanticBudget =
      options && options.semanticBudget && typeof options.semanticBudget === "object"
        ? options.semanticBudget
        : null;
    const serverRegions =
      regionCache &&
      regionCache.currentMetadata &&
      Array.isArray(regionCache.currentMetadata.regions)
        ? regionCache.currentMetadata.regions
        : [];
    const canUseRegionCache =
      !!(
        regionCache &&
        regionCache.previousMetadata &&
        regionCache.currentMetadata &&
        Array.isArray(regionCache.previousDiagnostics)
      );
    const semanticBudgetEnabled =
      !!(
        semanticBudget &&
        semanticBudget.enabled === true &&
        canUseRegionCache &&
        includeSemanticDiagnostics &&
        includeTypeScriptDiagnostics
      );
    const semanticBudgetMaxValue = semanticBudget
      ? Number(semanticBudget.maxSemanticRegions)
      : NaN;
    const semanticBudgetMax = Math.max(
      0,
      Number.isFinite(semanticBudgetMaxValue) ? semanticBudgetMaxValue : 0
    );
    const preferredOffset = semanticBudget
      ? Number(semanticBudget.preferredOffset)
      : NaN;
    let semanticBudgetUsed = 0;
    const diagnostics = [];
    const getCurrentRegionForBlock = (block) =>
      serverRegions.find((region) =>
        region &&
        region.sourceStart === block.contentStart &&
        region.sourceEnd === block.contentEnd
      ) || null;
    const hasPreferredOffset = (region) =>
      Number.isFinite(preferredOffset) &&
      region &&
      preferredOffset >= region.sourceStart &&
      preferredOffset <= region.sourceEnd;
    const shouldRunSemanticForRegion = (region) => {
      if (!semanticBudgetEnabled) {
        return includeSemanticDiagnostics;
      }

      if (hasPreferredOffset(region)) {
        semanticBudgetUsed += 1;
        return true;
      }

      if (semanticBudgetUsed < semanticBudgetMax) {
        semanticBudgetUsed += 1;
        return true;
      }

      if (profile) {
        profile.deferredServerSemanticRegions =
          (profile.deferredServerSemanticRegions || 0) + 1;
      }
      if (semanticBudget) {
        semanticBudget.deferred = true;
      }
      return false;
    };
    const pushCachedRegionDiagnostics = (region) => {
      if (!canUseRegionCache || !region || region.dirty === true) {
        return false;
      }

      const cachedDiagnostics = this.getReusableRegionDiagnostics(
        "server",
        region,
        regionCache.previousDiagnostics,
        regionCache.previousMetadata,
        regionCache.currentMetadata
      );
      if (!cachedDiagnostics) {
        return false;
      }

      diagnostics.push(...cachedDiagnostics);
      if (profile) {
        if (!Array.isArray(profile.reusedDiagnosticRegions)) {
          profile.reusedDiagnosticRegions = [];
        }
        profile.reusedDiagnosticRegions.push(region.id);
      }
      return true;
    };
    const orderedBlocks = orderBlocksForPreferredDiagnostics(
      blocks,
      getCurrentRegionForBlock,
      preferredOffset
    );

    for (const blockEntry of orderedBlocks) {
      const block = blockEntry.block;
      if (shouldCancel && shouldCancel("before-server-block-diagnostics")) {
        return diagnostics;
      }

      const currentRegion = blockEntry.region || getCurrentRegionForBlock(block);
      if (pushCachedRegionDiagnostics(currentRegion)) {
        continue;
      }

      if (includeTypeScriptDiagnostics) {
        const virtual = this.getPreparedServerBlockVirtual(
          filePath,
          documentText,
          block,
          preparedDocumentState
        );
        if (!virtual) {
          if (profile) {
            profile.skippedUnpreparedServerBlockDiagnostics =
              (profile.skippedUnpreparedServerBlockDiagnostics || 0) + 1;
          }
        } else {
          const relaxedBodyDiagnosticSpans = collectRelaxedBodyDiagnosticSpans(block.content, {
            sourceFile: documentAnalysis.getBlockSourceFile(block),
          });
          const rawDiagnostics = this.languageService.getSyntacticDiagnostics(virtual.fileName);
          const runSemanticDiagnostics = shouldRunSemanticForRegion(currentRegion);
          if (runSemanticDiagnostics) {
            rawDiagnostics.push(...this.languageService.getSemanticDiagnostics(virtual.fileName));
          }

          for (const diagnostic of rawDiagnostics) {
            if (diagnostic && diagnostic.code === 1108) {
              continue;
            }

            if (shouldSuppressDiagnosticForRelaxedBodyAccess(diagnostic, virtual, relaxedBodyDiagnosticSpans)) {
              continue;
            }

            if (typeof diagnostic.start !== "number" || typeof diagnostic.length !== "number") {
              continue;
            }

            const span = this.mapVirtualSpanToDocumentSpan(virtual.fileName, diagnostic.start, diagnostic.length);
            if (!span) {
              continue;
            }
            const { start, end } = span;

            diagnostics.push({
              code: diagnostic.code,
              category: diagnostic.category,
              message: getJsvmTypeScriptDiagnosticMessage(
                diagnostic,
                documentText,
                start,
                end
              ),
              start,
              end,
            });
          }
        }
      }

      const schemaContexts =
        documentAnalysis && typeof documentAnalysis.getBlockSchemaContexts === "function"
          ? documentAnalysis.getBlockSchemaContexts(block, collectionMethodNames)
          : collectSchemaContexts(block.content, {
              collectionMethodNames,
              sourceFile:
                documentAnalysis && typeof documentAnalysis.getBlockSourceFile === "function"
                  ? documentAnalysis.getBlockSourceFile(block)
                  : undefined,
            });

      for (const context of schemaContexts) {
        if (context.kind === "collection-name") {
          const collectionDiagnostic = this.buildDocumentSchemaCollectionDiagnostic(
            filePath,
            documentText,
            context,
            {
              analysisStart: block.contentStart,
            }
          );
          if (collectionDiagnostic) {
            diagnostics.push(collectionDiagnostic);
          }
        }

        if (context.kind === "record-field") {
          const fieldDiagnostic = this.buildDocumentSchemaFieldDiagnostic(
            filePath,
            documentText,
            context,
            {
              analysisText: block.content,
              analysisStart: block.contentStart,
              analysisSourceFile:
                documentAnalysis && typeof documentAnalysis.getBlockSourceFile === "function"
                  ? documentAnalysis.getBlockSourceFile(block)
                  : null,
            }
          );

          if (fieldDiagnostic) {
            diagnostics.push(fieldDiagnostic);
          }
        }

        if (context.kind === "filter-field") {
          const filterFieldDiagnostic = this.buildDocumentSchemaFilterFieldDiagnostic(
            filePath,
            documentText,
            context,
            {
              analysisText: block.content,
              analysisStart: block.contentStart,
              analysisSourceFile:
                documentAnalysis && typeof documentAnalysis.getBlockSourceFile === "function"
                  ? documentAnalysis.getBlockSourceFile(block)
                  : null,
            }
          );

          if (filterFieldDiagnostic) {
            diagnostics.push(filterFieldDiagnostic);
          }
        }

        if (context.kind === "filter-param") {
          diagnostics.push(...this.buildDocumentSchemaFilterParamDiagnostics(
            filePath,
            documentText,
            context,
            {
              analysisStart: block.contentStart,
            }
          ));
        }

        if (context.kind === "sort-field") {
          const sortFieldDiagnostic = this.buildDocumentSchemaSortFieldDiagnostic(
            filePath,
            documentText,
            context,
            {
              analysisText: block.content,
              analysisStart: block.contentStart,
              analysisSourceFile:
                documentAnalysis && typeof documentAnalysis.getBlockSourceFile === "function"
                  ? documentAnalysis.getBlockSourceFile(block)
                  : null,
            }
          );

          if (sortFieldDiagnostic) {
            diagnostics.push(sortFieldDiagnostic);
          }
        }
      }

      diagnostics.push(...this.collectAppMethodDiagnostics(
        filePath,
        documentText,
        documentAnalysis.getBlockSourceFile(block),
        { analysisStart: block.contentStart }
      ));

      diagnostics.push(...collectRedirectReturnDiagnostics(filePath, block.content, {
        sourceFile: documentAnalysis.getBlockSourceFile(block),
        useTopLevelStatements: true,
        offsetBase: block.contentStart,
      }));

      if (shouldCancel && shouldCancel("after-server-block-diagnostics")) {
        return diagnostics;
      }
    }

    return diagnostics;
  }

  collectTemplateDiagnostics(filePath, documentText, blocks, templateBlocks, collectionMethodNames, documentAnalysis, options = {}) {
    if (!templateBlocks.length) {
      return [];
    }

    const includeSemanticDiagnostics = options.includeSemanticDiagnostics !== false;
    const includeTypeScriptDiagnostics = options.includeTypeScriptDiagnostics !== false;
    const preparedDocumentState = options.preparedDocumentState || null;
    const profile = options.profile || null;
    const shouldCancel =
      options && typeof options.shouldCancel === "function"
        ? options.shouldCancel
        : null;
    const regionCache =
      options && options.regionCache && typeof options.regionCache === "object"
        ? options.regionCache
        : null;
    const semanticBudget =
      options && options.semanticBudget && typeof options.semanticBudget === "object"
        ? options.semanticBudget
        : null;
    const canUseRegionCache =
      !!(
        regionCache &&
        regionCache.previousMetadata &&
        regionCache.currentMetadata &&
        Array.isArray(regionCache.previousDiagnostics)
      );
    const currentTemplateRegions =
      regionCache &&
      regionCache.currentMetadata &&
      Array.isArray(regionCache.currentMetadata.regions)
        ? regionCache.currentMetadata.regions.map(toDiagnosticRegion).filter(Boolean)
        : [];
    const semanticBudgetEnabled =
      !!(
        semanticBudget &&
        semanticBudget.enabled === true &&
        canUseRegionCache &&
        includeSemanticDiagnostics &&
        includeTypeScriptDiagnostics
      );
    const diagnostics = [];
    const templateVirtualText = documentAnalysis.getTemplateVirtualText();
    const overlapsTemplateBlock = (start, end) =>
      templateBlocks.some((block) => end >= block.contentStart && start <= block.contentEnd);
    const overlapsServerBlock = (start, end) =>
      blocks.some((block) => end >= block.contentStart && start <= block.contentEnd);
    const cachedTemplateRegionIds = new Set();
    const preferredOffset = semanticBudget
      ? Number(semanticBudget.preferredOffset)
      : NaN;
    const preferredTemplateRegion =
      semanticBudgetEnabled && Number.isFinite(preferredOffset)
        ? currentTemplateRegions.find((region) => containsOffset(region, preferredOffset)) || null
        : null;

    if (semanticBudgetEnabled) {
      for (const region of currentTemplateRegions) {
        if (!region || region.dirty === true) {
          continue;
        }

        const cachedDiagnostics = this.getReusableRegionDiagnostics(
          "template",
          region,
          regionCache.previousDiagnostics,
          regionCache.previousMetadata,
          regionCache.currentMetadata
        );
        if (!cachedDiagnostics) {
          continue;
        }

        diagnostics.push(...cachedDiagnostics);
        cachedTemplateRegionIds.add(region.id);
      }

      const deferredRegionCount = currentTemplateRegions.filter((region) =>
        region &&
        !cachedTemplateRegionIds.has(region.id) &&
        (!preferredTemplateRegion || region.id !== preferredTemplateRegion.id)
      ).length;
      if (deferredRegionCount > 0) {
        if (profile) {
          profile.deferredTemplateSemanticRegions =
            (profile.deferredTemplateSemanticRegions || 0) + deferredRegionCount;
        }
        if (semanticBudget) {
          semanticBudget.deferred = true;
        }
      }
      if (cachedTemplateRegionIds.size && profile) {
        if (!Array.isArray(profile.reusedDiagnosticRegions)) {
          profile.reusedDiagnosticRegions = [];
        }
        for (const regionId of cachedTemplateRegionIds) {
          profile.reusedDiagnosticRegions.push(regionId);
        }
      }
    }

    const shouldRunTemplateTypeScriptDiagnostics =
      includeTypeScriptDiagnostics &&
      (
        !semanticBudgetEnabled ||
        (
          preferredTemplateRegion &&
          !cachedTemplateRegionIds.has(preferredTemplateRegion.id)
        )
      );
    const shouldSkipTemplateSemanticForBudget =
      shouldRunTemplateTypeScriptDiagnostics &&
      semanticBudgetEnabled &&
      includeSemanticDiagnostics;
    if (shouldSkipTemplateSemanticForBudget) {
      if (profile) {
        profile.deferredTemplateSemanticRegions =
          (profile.deferredTemplateSemanticRegions || 0) + 1;
        profile.skippedBudgetTemplateSemanticDiagnostics =
          (profile.skippedBudgetTemplateSemanticDiagnostics || 0) + 1;
      }
      if (semanticBudget) {
        semanticBudget.deferred = true;
      }
    }

    if (shouldRunTemplateTypeScriptDiagnostics) {
      const templateVirtual = this.getPreparedTemplateVirtual(
        filePath,
        documentText,
        preparedDocumentState
      );
      if (!templateVirtual) {
        if (profile) {
          profile.skippedUnpreparedTemplateDiagnostics =
            (profile.skippedUnpreparedTemplateDiagnostics || 0) + 1;
        }
      } else {
        const rawDiagnostics = this.languageService.getSyntacticDiagnostics(templateVirtual.fileName);
        if (includeSemanticDiagnostics && !shouldSkipTemplateSemanticForBudget) {
          rawDiagnostics.push(...this.languageService.getSemanticDiagnostics(templateVirtual.fileName));
        }

        for (const diagnostic of rawDiagnostics) {
          if (shouldCancel && shouldCancel("before-template-diagnostics")) {
            return diagnostics;
          }

          if (typeof diagnostic.start !== "number" || typeof diagnostic.length !== "number") {
            continue;
          }

          const start = this.mapVirtualOffsetToDocumentOffset(templateVirtual.fileName, diagnostic.start);
          const end = this.mapVirtualOffsetToDocumentOffset(templateVirtual.fileName, diagnostic.start + diagnostic.length);

          if (start === null || end === null) {
            continue;
          }

          if (!overlapsTemplateBlock(start, end) || overlapsServerBlock(start, end)) {
            continue;
          }
          if (
            semanticBudgetEnabled &&
            (
              !preferredTemplateRegion ||
              start < preferredTemplateRegion.sourceStart ||
              end > preferredTemplateRegion.sourceEnd
            )
          ) {
            continue;
          }

          diagnostics.push({
            code: diagnostic.code,
            category: diagnostic.category,
            message: getJsvmTypeScriptDiagnosticMessage(
              diagnostic,
              documentText,
              start,
              end
            ),
            start,
            end,
          });
        }
      }
    }

    const schemaContexts =
      documentAnalysis && typeof documentAnalysis.getAnalysisSchemaContexts === "function"
        ? documentAnalysis.getAnalysisSchemaContexts(collectionMethodNames)
        : collectSchemaContexts(templateVirtualText, {
            collectionMethodNames,
            sourceFile:
              documentAnalysis && typeof documentAnalysis.getAnalysisSourceFile === "function"
                ? documentAnalysis.getAnalysisSourceFile()
                : undefined,
          });

    for (const context of schemaContexts) {
      if (shouldCancel && shouldCancel("before-template-schema-diagnostics")) {
        return diagnostics;
      }

      if (!overlapsTemplateBlock(context.start, context.end) || overlapsServerBlock(context.start, context.end)) {
        continue;
      }

      if (context.kind === "collection-name") {
        const collectionDiagnostic = this.buildDocumentSchemaCollectionDiagnostic(
          filePath,
          documentText,
          context
        );
        if (collectionDiagnostic) {
          diagnostics.push(collectionDiagnostic);
        }
      }

      if (context.kind === "record-field") {
        const fieldDiagnostic = this.buildDocumentSchemaFieldDiagnostic(
          filePath,
          documentText,
          context,
          {
            analysisText: templateVirtualText,
            analysisSourceFile:
              documentAnalysis && typeof documentAnalysis.getAnalysisSourceFile === "function"
                ? documentAnalysis.getAnalysisSourceFile()
                : null,
          }
        );

        if (fieldDiagnostic) {
          diagnostics.push(fieldDiagnostic);
        }
      }

      if (context.kind === "filter-field") {
        const filterFieldDiagnostic = this.buildDocumentSchemaFilterFieldDiagnostic(
          filePath,
          documentText,
          context,
          {
            analysisText: templateVirtualText,
            analysisSourceFile:
              documentAnalysis && typeof documentAnalysis.getAnalysisSourceFile === "function"
                ? documentAnalysis.getAnalysisSourceFile()
                : null,
          }
        );

        if (filterFieldDiagnostic) {
          diagnostics.push(filterFieldDiagnostic);
        }
      }

      if (context.kind === "filter-param") {
        diagnostics.push(...this.buildDocumentSchemaFilterParamDiagnostics(
          filePath,
          documentText,
          context
        ));
      }

      if (context.kind === "sort-field") {
        const sortFieldDiagnostic = this.buildDocumentSchemaSortFieldDiagnostic(
          filePath,
          documentText,
          context,
          {
            analysisText: templateVirtualText,
            analysisSourceFile:
              documentAnalysis && typeof documentAnalysis.getAnalysisSourceFile === "function"
                ? documentAnalysis.getAnalysisSourceFile()
                : null,
          }
        );

        if (sortFieldDiagnostic) {
          diagnostics.push(sortFieldDiagnostic);
        }
      }
    }

    diagnostics.push(...this.collectAppMethodDiagnostics(
      filePath,
      documentText,
      documentAnalysis.getAnalysisSourceFile(),
      {
        includes: (call) =>
          overlapsTemplateBlock(call.start, call.end) && !overlapsServerBlock(call.start, call.end),
      }
    ));

    return diagnostics;
  }

  getWarmupOffset(filePath, documentText, options = {}) {
    const preferredOffset = Number(options.preferredOffset);
    if (Number.isFinite(preferredOffset) && preferredOffset >= 0 && preferredOffset <= String(documentText || "").length) {
      return preferredOffset;
    }

    if (isScriptFile(filePath)) {
      return 0;
    }

    if (!isEjsFile(filePath)) {
      return null;
    }

    const blocks = _extractServerBlocks(documentText);
    if (blocks.length) {
      return blocks[0].contentStart;
    }

    const templateBlocks = _extractTemplateCodeBlocks(documentText);
    if (templateBlocks.length) {
      return templateBlocks[0].contentStart;
    }

    return null;
  }

  warmupDocument(filePath, documentText, options = {}) {
    const offset = this.getWarmupOffset(filePath, documentText, options);
    if (offset === null) {
      return {
        warmed: false,
        reason: "no-virtual-region",
      };
    }

    const virtualState = this.getVirtualStateAtOffset(filePath, documentText, offset, {
      preferTemplateDocument: true,
    });
    if (!virtualState) {
      return {
        warmed: false,
        reason: "no-virtual-state",
      };
    }

    this.languageService.getSyntacticDiagnostics(virtualState.virtual.fileName);
    return {
      warmed: true,
      fileName: virtualState.virtual.fileName,
      offset,
    };
  }

  collectScriptSchemaDiagnostics(filePath, documentText, collectionMethodNames, documentAnalysis = null) {
    if (!isScriptFile(filePath)) {
      return [];
    }

    const normalizedFilePath = normalizePath(filePath);
    const ambientSnapshotKey = this.getAmbientSnapshotKey();
    const collectionMethodKey = Array.isArray(collectionMethodNames)
      ? [...collectionMethodNames].join("|")
      : "";
    const pagesContentVersion = this.projectIndex.pagesContentVersion;
    const cachedEntry = this.scriptSchemaDiagnosticsCache.get(normalizedFilePath);
    if (
      cachedEntry &&
      cachedEntry.documentText === documentText &&
      cachedEntry.ambientSnapshotKey === ambientSnapshotKey &&
      cachedEntry.collectionMethodKey === collectionMethodKey &&
      cachedEntry.pagesContentVersion === pagesContentVersion
    ) {
      return cachedEntry.diagnostics.slice();
    }

    const diagnostics = [];

    const schemaContexts =
      documentAnalysis && typeof documentAnalysis.getDocumentSchemaContexts === "function"
        ? documentAnalysis.getDocumentSchemaContexts(collectionMethodNames)
        : collectSchemaContexts(documentText, {
            collectionMethodNames,
            sourceFile:
              documentAnalysis && typeof documentAnalysis.getDocumentSourceFile === "function"
                ? documentAnalysis.getDocumentSourceFile()
                : undefined,
          });

    for (const context of schemaContexts) {
      if (context.kind === "collection-name") {
        const collectionDiagnostic = this.buildDocumentSchemaCollectionDiagnostic(
          filePath,
          documentText,
          context
        );
        if (collectionDiagnostic) {
          diagnostics.push(collectionDiagnostic);
        }
      }

      if (context.kind === "record-field") {
        const fieldDiagnostic = this.buildDocumentSchemaFieldDiagnostic(
          filePath,
          documentText,
          context,
          {
            analysisText: documentText,
            analysisSourceFile:
              documentAnalysis && typeof documentAnalysis.getDocumentSourceFile === "function"
                ? documentAnalysis.getDocumentSourceFile()
                : null,
          }
        );

        if (fieldDiagnostic) {
          diagnostics.push(fieldDiagnostic);
        }
      }

      if (context.kind === "filter-field") {
        const filterFieldDiagnostic = this.buildDocumentSchemaFilterFieldDiagnostic(
          filePath,
          documentText,
          context,
          {
            analysisText: documentText,
            analysisSourceFile:
              documentAnalysis && typeof documentAnalysis.getDocumentSourceFile === "function"
                ? documentAnalysis.getDocumentSourceFile()
                : null,
          }
        );

        if (filterFieldDiagnostic) {
          diagnostics.push(filterFieldDiagnostic);
        }
      }

      if (context.kind === "filter-param") {
        diagnostics.push(...this.buildDocumentSchemaFilterParamDiagnostics(
          filePath,
          documentText,
          context
        ));
      }

      if (context.kind === "sort-field") {
        const sortFieldDiagnostic = this.buildDocumentSchemaSortFieldDiagnostic(
          filePath,
          documentText,
          context,
          {
            analysisText: documentText,
            analysisSourceFile:
              documentAnalysis && typeof documentAnalysis.getDocumentSourceFile === "function"
                ? documentAnalysis.getDocumentSourceFile()
                : null,
          }
        );

        if (sortFieldDiagnostic) {
          diagnostics.push(sortFieldDiagnostic);
        }
      }
    }

    diagnostics.push(...this.collectAppMethodDiagnostics(
      filePath,
      documentText,
      documentAnalysis && typeof documentAnalysis.getDocumentSourceFile === "function"
        ? documentAnalysis.getDocumentSourceFile()
        : createSourceFileForText(normalizedFilePath, documentText)
    ));

    this.scriptSchemaDiagnosticsCache.set(normalizedFilePath, {
      documentText,
      ambientSnapshotKey,
      collectionMethodKey,
      pagesContentVersion,
      diagnostics: diagnostics.slice(),
    });

    return diagnostics;
  }

  collectProjectRuleDiagnostics(filePath, documentText, documentAnalysis) {
    const laneDiagnostics = this.collectProjectRuleDiagnosticsByLane(
      filePath,
      documentText,
      documentAnalysis
    );
    return [
      ...laneDiagnostics["project-rule:agents"],
      ...laneDiagnostics["project-rule:include-callers"],
    ];
  }

  collectProjectRuleLaneDiagnostics(lane, filePath, documentText, documentAnalysis) {
    if (lane === "project-rule:agents") {
      return this.collectProjectRuleAgentsDiagnostics(filePath, documentText, documentAnalysis);
    }

    if (lane === "project-rule:include-callers") {
      return this.collectProjectRuleIncludeCallerDiagnostics(filePath, documentText);
    }

    return this.collectProjectRuleDiagnostics(filePath, documentText, documentAnalysis);
  }

  collectProjectRuleDiagnosticsByLane(filePath, documentText, documentAnalysis) {
    return {
      "project-rule:agents": this.collectProjectRuleAgentsDiagnostics(filePath, documentText, documentAnalysis),
      "project-rule:include-callers": this.collectProjectRuleIncludeCallerDiagnostics(filePath, documentText),
    };
  }

  collectProjectRuleAgentsDiagnostics(filePath, documentText, documentAnalysis) {
    return collectAgentsRuleDiagnostics(this.projectIndex, filePath, documentText, {
      analysisText: documentAnalysis.getAnalysisText(),
      analysisSourceFile: documentAnalysis.getAnalysisSourceFile(),
      pathContexts: documentAnalysis.getPathContexts(),
    });
  }

  collectProjectRuleIncludeCallerDiagnostics(filePath, documentText) {
    return this.getIncludeCallerDiagnostics(filePath, documentText);
  }

  getDiagnostics(filePath, documentText, options = {}) {
    const shouldCancel = typeof options.shouldCancel === "function" ? options.shouldCancel : null;
    return runStatEpoch(() =>
      this.runWithCancellationProbe(shouldCancel, () => {
        try {
          return diagnosticsFeatureHandlers.getDiagnostics(this, filePath, documentText, options);
        } catch (error) {
          if (isOperationCanceledException(error)) {
            if (options.profile && typeof options.profile === "object") {
              options.profile.cancelled = true;
              options.profile.cancelledAt = options.profile.cancelledAt || "ts-operation-canceled";
            }
            return [];
          }
          throw error;
        }
      })
    );
  }

  getCodeActions(filePath, documentText, range, options = {}) {
    return runStatEpoch(() =>
      diagnosticsFeatureHandlers.getCodeActions(this, filePath, documentText, range, options)
    );
  }

  getDefinitionTarget(filePath, documentText, offset) {
    return runStatEpoch(() =>
      navigationFeatureHandlers.getDefinitionTarget(this, filePath, documentText, offset)
    );
  }

  getCustomDefinitionTarget(filePath, documentText, offset) {
    return navigationFeatureHandlers.getCustomDefinitionTarget(this, filePath, documentText, offset);
  }

  getRenameInfo(filePath, documentText, offset, options = {}) {
    return runStatEpoch(() =>
      navigationFeatureHandlers.getRenameInfo(this, filePath, documentText, offset, options)
    );
  }

  getCustomRenameInfo(filePath, documentText, offset, options = {}) {
    return navigationFeatureHandlers.getCustomRenameInfo(this, filePath, documentText, offset, options);
  }

  getTypeScriptRenameInfo(filePath, documentText, offset, options = {}) {
    return runStatEpoch(() =>
      this.runCancellableTypeScriptOperation(options, () =>
        navigationFeatureHandlers.getTypeScriptRenameInfo(this, filePath, documentText, offset, options)
      )
    );
  }

  getRenameEdits(filePath, documentText, offset, newName, options = {}) {
    return runStatEpoch(() =>
      navigationFeatureHandlers.getRenameEdits(
        this,
        filePath,
        documentText,
        offset,
        newName,
        options
      )
    );
  }

  getCustomRenameEdits(filePath, documentText, offset, newName, options = {}) {
    return navigationFeatureHandlers.getCustomRenameEdits(
      this,
      filePath,
      documentText,
      offset,
      newName,
      options
    );
  }

  // TypeScript only sees files that are already loaded, so it would rename shared names partially.
  // Variables and functions declared in this file are complete; module exports are handled separately.
  getSharedRenameBlockMessage(filePath, virtualState, name) {
    const normalizedFilePath = normalizePath(filePath);
    const program = this.languageService.getProgram();
    const sourceFile = program && program.getSourceFile(virtualState.virtual.fileName);
    const node = sourceFile && ts.getTouchingPropertyName(sourceFile, virtualState.virtualOffset);
    if (!node) {
      return null;
    }

    const checker = program.getTypeChecker();
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    // An option key such as `{ sendVerificationEmail: true }` belongs to the type that expects it.
    const objectLiteral =
      ts.isObjectLiteralElementLike(node.parent) && node.parent.name === node ? node.parent.parent : null;
    const expectedType =
      objectLiteral && ts.isObjectLiteralExpression(objectLiteral) ? checker.getContextualType(objectLiteral) : null;
    const expectedProperties = (expectedType && expectedType.isUnion() ? expectedType.types : [expectedType])
      .map((type) => type && checker.getPropertyOfType(type, name))
      .filter(Boolean);
    const declarations = [symbol, ...expectedProperties].flatMap((entry) => (entry && entry.declarations) || []).map((declaration) => {
      const fileName = normalizePath(declaration.getSourceFile().fileName);
      const virtualFile = this.virtualFiles.get(fileName);
      return {
        filePath: virtualFile ? normalizePath(virtualFile.filePath) : fileName,
        // Include locals, `require` and `Record` are declared in the generated prelude, which has no source position.
        isInSource: !virtualFile || this.mapVirtualOffsetToDocumentOffset(fileName, declaration.getStart()) !== null,
      };
    });
    const outsideDeclaration = declarations.find((declaration) => declaration.filePath !== normalizedFilePath);
    if (outsideDeclaration) {
      return `"${name}" is declared in ${path.basename(outsideDeclaration.filePath)}. Renaming it here could miss other files.`;
    }

    const isMember = !!symbol && (symbol.flags & (ts.SymbolFlags.ClassMember | ts.SymbolFlags.EnumMember)) !== 0;
    if (!isMember && declarations.length && declarations.every((declaration) => declaration.isInSource)) {
      return null;
    }

    const namePattern = new RegExp(`(?<![\\w$])${name.replace(/[^\w]/g, "\\$&")}(?![\\w$])`);
    const otherFiles = this.projectIndex
      .getPagesCodeFiles()
      .map((entry) => normalizePath(entry.filePath))
      .filter((otherFilePath) => otherFilePath !== normalizedFilePath && namePattern.test(this.getDocumentText(otherFilePath) || ""));
    if (otherFiles.length) {
      return `"${name}" is also used in ${path.basename(otherFiles[0])}${otherFiles.length > 1 ? ` and ${otherFiles.length - 1} more file(s)` : ""}. Renaming it here could miss them.`;
    }
    return declarations.some((declaration) => !declaration.isInSource)
      ? `"${name}" is not declared in this file, so it can't be renamed.`
      : null;
  }

  getTypeScriptRenameEdits(filePath, documentText, offset, newName, options = {}) {
    return runStatEpoch(() =>
      this.runCancellableTypeScriptOperation(options, () =>
        navigationFeatureHandlers.getTypeScriptRenameEdits(
          this,
          filePath,
          documentText,
          offset,
          newName,
          options
        )
      )
    );
  }

  getReferenceTargets(filePath, documentText, offset, options = {}) {
    return runStatEpoch(() =>
      navigationFeatureHandlers.getReferenceTargets(
        this,
        filePath,
        documentText,
        offset,
        options
      )
    );
  }

  getCustomReferenceTargets(filePath, documentText, offset, options = {}) {
    return navigationFeatureHandlers.getCustomReferenceTargets(
      this,
      filePath,
      documentText,
      offset,
      options
    );
  }

  getDocumentLinks(filePath, documentText) {
    return runStatEpoch(() =>
      navigationFeatureHandlers.getDocumentLinks(this, filePath, documentText)
    );
  }
}

const PocketPagesLanguageServiceManager = createPocketPagesLanguageServiceManager({
  ProjectLanguageService,
  createDocumentRegistry: () => ts.createDocumentRegistry(),
  findAppRoot,
  isSameOrChildPath,
  normalizePath,
});

module.exports = {
  PocketPagesLanguageServiceManager,
  buildSchemaFieldDiagnostic,
  collectJsvmRuntimeDiagnostics,
  collectRedirectReturnDiagnostics,
  collectTransactionAppDiagnostics,
  collectUnsupportedNodeBuiltinRequireDiagnostics,
  findAppRoot,
  isSchemaSupportOnlyDiagnosticCode,
  isSchemaSupportOnlyHookScriptFile,
  ts,
};
