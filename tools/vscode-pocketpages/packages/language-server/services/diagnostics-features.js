"use strict";

const crypto = require("crypto");
const { runStatEpoch } = require("../../language-service/stat-cache");
const { isSchemaSupportOnlyDiagnosticCode } = require("../../language-service/language-service");

const ALWAYS_REPORTED_EJS_DIAGNOSTIC_CODES = new Set([
  "pp-manual-flash-query",
  "pp-unresolved-route-path",
]);

const EDIT_DIAGNOSTICS_QUIET_MS = 350;
const PULL_DIAGNOSTICS_MODE = Object.freeze({
  FULL: "full",
  QUIET_REUSE: "quietReuse",
  LARGE_PARTIAL: "largePartial",
  LARGE_FULL_WITH_BUDGET: "largeFullWithBudget",
  OPEN_WARMUP: "openWarmup",
  LARGE_OPEN_WARMUP: "largeOpenWarmup",
});

const POCKETPAGES_DIAGNOSTIC_DATA_KIND = "pocketpages-server-script";
const POCKETPAGES_DIAGNOSTIC_DATA_VERSION = 1;

function createDiagnosticsFeatureService(context) {
  const {
    connection,
    helpers,
  } = context;
  const {
    LARGE_DOCUMENT_DIAGNOSTICS_CHAR_LIMIT,
    LARGE_DOCUMENT_DIAGNOSTICS_QUIET_MS,
    LARGE_DOCUMENT_CHEAP_ANALYSIS_MS,
    LARGE_DOCUMENT_SEMANTIC_REGION_BUDGET,
    FIRST_REQUEST_WARMUP_IDLE_MS,
    PULL_DIAGNOSTICS_INITIAL_YIELD_MS,
    diagnosticSeverity,
    elapsedMilliseconds,
    ensureDocumentPrepared,
    createRequestId,
    getPerformanceBucket,
    getCachedDiagnosticsResult,
    getDocumentByUri,
    getDocumentContextByUri,
    getDocumentRuntimeState,
    getDiagnosticsProfileFields,
    getPreferredDiagnosticOffset,
    getRelativePathLabel,
    isActiveDiagnosticRun,
    isStaleDocumentVersion,
    isPullDiagnosticRefreshSupported,
    logServer,
    scheduleDocumentRequest,
    setCachedDiagnosticsResult,
    toRange,
  } = helpers;

  function hashText(value) {
    return crypto
      .createHash("sha1")
      .update(String(value || ""))
      .digest("hex")
      .slice(0, 12);
  }

  function getResultIdLogFields(resultId, laneResultIds) {
    const resultIdText = String(resultId || "");
    const lanes =
      laneResultIds && typeof laneResultIds === "object"
        ? Object.keys(laneResultIds)
        : [];
    const laneHashes = {};
    for (const lane of lanes) {
      laneHashes[lane] = hashText(laneResultIds[lane]);
    }

    return {
      resultIdHash: hashText(resultIdText),
      resultIdBytes: Buffer.byteLength(resultIdText, "utf8"),
      laneCount: lanes.length,
      lanes,
      laneHashes,
      resultId: process.env.POCKETPAGES_LOG_FULL_RESULT_IDS === "1"
        ? resultIdText
        : null,
    };
  }

  function shouldReportDiagnostic(uri, documentContext, diagnostic) {
    if (!documentContext || !helpers.isEjsFilePath(documentContext.filePath)) {
      return true;
    }

    if (
      diagnostic &&
      ALWAYS_REPORTED_EJS_DIAGNOSTIC_CODES.has(String(diagnostic.code || ""))
    ) {
      return true;
    }

    if (!diagnostic || typeof diagnostic.start !== "number") {
      return true;
    }

    const start = Math.max(0, diagnostic.start);
    const end =
      typeof diagnostic.end === "number" && diagnostic.end > start
        ? diagnostic.end
        : start;

    return context.core.hasFeatureCoverageForRange(
      uri,
      start,
      end,
      "diagnostics"
    );
  }

  function filterReportedDiagnostics(uri, documentContext, diagnostics) {
    let filteredDiagnostics = (Array.isArray(diagnostics) ? diagnostics : []).filter((diagnostic) =>
      shouldReportDiagnostic(uri, documentContext, diagnostic)
    );

    if (
      documentContext &&
      helpers.isSchemaSupportOnlyHookScriptPath(documentContext.filePath)
    ) {
      filteredDiagnostics = filteredDiagnostics.filter((diagnostic) =>
        isSchemaSupportOnlyDiagnosticCode(diagnostic && diagnostic.code)
      );
    }

    return filteredDiagnostics;
  }

  function toDiagnosticCodeValue(code) {
    if (code && typeof code === "object" && Object.prototype.hasOwnProperty.call(code, "value")) {
      return String(code.value);
    }

    return code === undefined || code === null ? "" : String(code);
  }

  function isValidDiagnosticOffset(value) {
    return Number.isInteger(value) && value >= 0;
  }

  function normalizeDiagnosticFixes(fixes) {
    if (!Array.isArray(fixes) || !fixes.length) {
      return [];
    }

    const normalizedFixes = [];
    for (const fix of fixes) {
      if (!fix || typeof fix !== "object" || typeof fix.title !== "string" || !fix.title) {
        return [];
      }

      if (!Array.isArray(fix.edits) || !fix.edits.length) {
        return [];
      }

      const edits = [];
      for (const edit of fix.edits) {
        if (
          !edit ||
          typeof edit !== "object" ||
          !isValidDiagnosticOffset(edit.start) ||
          !isValidDiagnosticOffset(edit.end) ||
          edit.end < edit.start ||
          typeof edit.newText !== "string"
        ) {
          return [];
        }

        edits.push({
          filePath: typeof edit.filePath === "string" ? edit.filePath : undefined,
          start: edit.start,
          end: edit.end,
          newText: edit.newText,
        });
      }

      normalizedFixes.push({
        title: fix.title,
        edits,
      });
    }

    return normalizedFixes;
  }

  function toPocketPagesDiagnosticData(document, diagnostic) {
    if (
      !document ||
      !diagnostic ||
      !isValidDiagnosticOffset(diagnostic.start) ||
      !isValidDiagnosticOffset(diagnostic.end) ||
      diagnostic.end < diagnostic.start
    ) {
      return undefined;
    }

    const fixes = normalizeDiagnosticFixes(diagnostic.fixes);
    if (!fixes.length) {
      return undefined;
    }

    return {
      kind: POCKETPAGES_DIAGNOSTIC_DATA_KIND,
      version: POCKETPAGES_DIAGNOSTIC_DATA_VERSION,
      documentVersion: document.version,
      start: diagnostic.start,
      end: diagnostic.end,
      message: diagnostic.message,
      fixes,
    };
  }

  function toLspDiagnostics(document, diagnostics) {
    return diagnostics.map((diagnostic) => {
      const result = {
        range: toRange(document, diagnostic.start, diagnostic.end),
        severity: diagnosticSeverity(diagnostic.category),
        code: diagnostic.code,
        source: POCKETPAGES_DIAGNOSTIC_DATA_KIND,
        message: diagnostic.message,
      };
      const data = toPocketPagesDiagnosticData(document, diagnostic);
      if (data) {
        result.data = data;
      }
      return result;
    });
  }

  function toRawDiagnosticFromLspData(document, diagnostic) {
    if (
      !document ||
      !diagnostic ||
      !diagnostic.range ||
      !diagnostic.range.start ||
      !diagnostic.range.end ||
      String(diagnostic.source || "") !== POCKETPAGES_DIAGNOSTIC_DATA_KIND
    ) {
      return null;
    }

    const data = diagnostic.data;
    if (
      !data ||
      data.kind !== POCKETPAGES_DIAGNOSTIC_DATA_KIND ||
      data.version !== POCKETPAGES_DIAGNOSTIC_DATA_VERSION ||
      data.documentVersion !== document.version ||
      !isValidDiagnosticOffset(data.start) ||
      !isValidDiagnosticOffset(data.end) ||
      data.end < data.start
    ) {
      return null;
    }

    const rangeStart = document.offsetAt(diagnostic.range.start);
    const rangeEnd = document.offsetAt(diagnostic.range.end);
    if (data.start !== rangeStart || data.end !== rangeEnd) {
      return null;
    }

    const fixes = normalizeDiagnosticFixes(data.fixes);
    if (!fixes.length) {
      return null;
    }

    return {
      code: toDiagnosticCodeValue(diagnostic.code),
      message: diagnostic.message || data.message || "",
      start: data.start,
      end: data.end,
      fixes,
    };
  }

  function countDiagnosticCodes(diagnostics) {
    const counts = {};
    for (const diagnostic of Array.isArray(diagnostics) ? diagnostics : []) {
      const code = toDiagnosticCodeValue(diagnostic && diagnostic.code);
      if (!code) {
        continue;
      }

      counts[code] = (counts[code] || 0) + 1;
    }

    return Object.keys(counts).length ? counts : null;
  }

  function toCodeActionDiagnosticKey(code, start, end, message) {
    return [
      toDiagnosticCodeValue(code),
      Number.isFinite(start) ? start : -1,
      Number.isFinite(end) ? end : -1,
      String(message || ""),
    ].join(":");
  }

  function toLspDiagnosticKey(document, diagnostic) {
    if (
      !document ||
      !diagnostic ||
      !diagnostic.range ||
      !diagnostic.range.start ||
      !diagnostic.range.end
    ) {
      return null;
    }

    return toCodeActionDiagnosticKey(
      diagnostic.code,
      document.offsetAt(diagnostic.range.start),
      document.offsetAt(diagnostic.range.end),
      diagnostic.message
    );
  }

  function toRawDiagnosticKey(diagnostic) {
    if (
      !diagnostic ||
      typeof diagnostic.start !== "number" ||
      typeof diagnostic.end !== "number"
    ) {
      return null;
    }

    return toCodeActionDiagnosticKey(
      diagnostic.code,
      diagnostic.start,
      diagnostic.end,
      diagnostic.message
    );
  }

  function getCachedCodeActionDiagnostics(uri, document, params) {
    const cachedResult =
      typeof getCachedDiagnosticsResult === "function"
        ? getCachedDiagnosticsResult(uri, "pull")
        : null;
    if (
      !cachedResult ||
      cachedResult.documentVersion !== document.version ||
      !cachedResult.laneDiagnostics ||
      typeof cachedResult.laneDiagnostics !== "object"
    ) {
      return null;
    }

    const diagnosticsByKey = new Map();
    for (const laneDiagnostics of Object.values(cachedResult.laneDiagnostics)) {
      for (const diagnostic of Array.isArray(laneDiagnostics) ? laneDiagnostics : []) {
        const diagnosticKey = toRawDiagnosticKey(diagnostic);
        if (diagnosticKey && !diagnosticsByKey.has(diagnosticKey)) {
          diagnosticsByKey.set(diagnosticKey, diagnostic);
        }
      }
    }

    const cachedDiagnostics = [...diagnosticsByKey.values()];
    const contextDiagnostics =
      params &&
      params.context &&
      Array.isArray(params.context.diagnostics)
        ? params.context.diagnostics
        : [];
    if (!contextDiagnostics.length) {
      return cachedDiagnostics;
    }

    const contextDiagnosticKeys = new Set(
      contextDiagnostics
        .map((diagnostic) => toLspDiagnosticKey(document, diagnostic))
        .filter(Boolean)
    );
    return cachedDiagnostics.filter((diagnostic) =>
      contextDiagnosticKeys.has(toRawDiagnosticKey(diagnostic))
    );
  }

  function getCodeActionDiagnosticsFromContextData(document, contextDiagnostics) {
    const diagnostics = [];
    const diagnosticKeys = new Set();
    for (const diagnostic of Array.isArray(contextDiagnostics) ? contextDiagnostics : []) {
      const rawDiagnostic = toRawDiagnosticFromLspData(document, diagnostic);
      const diagnosticKey = toRawDiagnosticKey(rawDiagnostic);
      if (!rawDiagnostic || !diagnosticKey || diagnosticKeys.has(diagnosticKey)) {
        continue;
      }

      diagnosticKeys.add(diagnosticKey);
      diagnostics.push(rawDiagnostic);
    }

    return diagnostics;
  }

  function canUseCancelledPullDiagnosticsCache(cachedResult, requestedVersion) {
    return (
      requestedVersion !== null &&
      requestedVersion !== undefined &&
      cachedResult &&
      cachedResult.documentVersion === requestedVersion
    );
  }

  function createCancelledPullDiagnosticsReport(params, cachedResult, requestedVersion = null) {
    if (!canUseCancelledPullDiagnosticsCache(cachedResult, requestedVersion)) {
      return {
        kind: "full",
        items: [],
      };
    }

    const previousResultId = params && params.previousResultId;
    if (
      previousResultId &&
      cachedResult.resultId === previousResultId
    ) {
      return {
        kind: "unchanged",
        resultId: previousResultId,
      };
    }

    if (
      cachedResult.resultId &&
      Array.isArray(cachedResult.items)
    ) {
      return {
        kind: "full",
        resultId: cachedResult.resultId,
        items: cachedResult.items,
      };
    }

    return {
      kind: "full",
      items: [],
    };
  }

  async function yieldBeforeHeavyDiagnostics(token, shouldCancel, editDelayMs) {
    const delayMs = Math.max(Number(PULL_DIAGNOSTICS_INITIAL_YIELD_MS) || 0, editDelayMs);
    if (delayMs > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(finish, delayMs);
        const subscription = token && typeof token.onCancellationRequested === "function"
          ? token.onCancellationRequested(finish)
          : null;
        function finish() {
          clearTimeout(timer);
          if (subscription) subscription.dispose();
          resolve();
        }
      });
    } else {
      await Promise.resolve();
    }

    return !!(token && token.isCancellationRequested) || shouldCancel("after-initial-yield");
  }

  function getDiagnosticsResultState(document, documentContext, options = {}) {
    return runStatEpoch(() => computeDiagnosticsResultState(document, documentContext, options));
  }

  function computeDiagnosticsResultState(document, documentContext, options) {
    if (
      documentContext &&
      documentContext.service &&
      document &&
      typeof document.getText === "function" &&
      typeof documentContext.service.getDiagnosticsLaneResultIds === "function" &&
      typeof documentContext.service.getDiagnosticsResultId === "function"
    ) {
      const diagnosticOptions = {
        includeSemanticDiagnostics: true,
        includeProjectRuleDiagnostics: true,
        includeTypeScriptDiagnostics: true,
        includeServerBlockDiagnostics: true,
        includeTemplateDiagnostics: true,
        includeScriptSchemaDiagnostics: true,
        ...options,
      };
      const laneMetadata =
        typeof documentContext.service.getDiagnosticsLaneMetadata === "function"
          ? documentContext.service.getDiagnosticsLaneMetadata(
              documentContext.filePath,
              document.getText(),
              diagnosticOptions
            )
          : null;
      const laneResultIds = documentContext.service.getDiagnosticsLaneResultIds(
        documentContext.filePath,
        document.getText(),
        {
          ...diagnosticOptions,
          laneMetadata,
        }
      );
      return {
        laneResultIds,
        laneMetadata,
        resultId: documentContext.service.getDiagnosticsResultId(
          documentContext.filePath,
          document.getText(),
          {
            ...diagnosticOptions,
            laneResultIds,
          }
        ),
      };
    }

    return {
      laneResultIds: null,
      laneMetadata: null,
      resultId: [
        "pull",
        document ? document.version : "missing",
        documentContext && documentContext.service ? documentContext.service.projectVersion : "0",
      ].join(":"),
    };
  }

  function isLargeEjsDocument(documentContext, document) {
    const limit = Number(LARGE_DOCUMENT_DIAGNOSTICS_CHAR_LIMIT);
    return (
      Number.isFinite(limit) &&
      limit > 0 &&
      documentContext &&
      document &&
      helpers.isEjsFilePath(documentContext.filePath) &&
      document.getText().length >= limit
    );
  }

  // Character count is only a guess. Once a full analysis has been measured, its cost decides.
  function shouldDeferLargeDocument(documentContext, document, cachedResult) {
    return (
      isLargeEjsDocument(documentContext, document) &&
      !(cachedResult && cachedResult.fullAnalysisMs <= Number(LARGE_DOCUMENT_CHEAP_ANALYSIS_MS))
    );
  }

  // Deferred regions and reused TypeScript lanes understate the cost of a full analysis.
  function getFullAnalysisMs(analysisMs, budgetDeferred, profile, cachedResult) {
    const previousMs = cachedResult ? cachedResult.fullAnalysisMs : undefined;
    const reusedLanes = profile.reusedDiagnosticLanes || [];
    if (budgetDeferred || reusedLanes.includes("server") || reusedLanes.includes("template")) {
      return previousMs === undefined ? undefined : Math.max(previousMs, analysisMs);
    }

    return analysisMs;
  }

  function getRecentChangeQuietDelayMs(uri, quietMs = Number(LARGE_DOCUMENT_DIAGNOSTICS_QUIET_MS)) {
    if (!Number.isFinite(quietMs) || quietMs <= 0) {
      return 0;
    }

    const runtimeState =
      typeof getDocumentRuntimeState === "function"
        ? getDocumentRuntimeState(uri)
        : null;
    const changedAt = runtimeState && Number(runtimeState.changedAt);
    if (!Number.isFinite(changedAt) || changedAt <= 0) {
      return 0;
    }

    const elapsedMs = Date.now() - changedAt;
    if (elapsedMs >= quietMs) {
      return 0;
    }

    return Math.max(1, quietMs - elapsedMs);
  }

  function getRecentOpenWarmupDelayMs(uri) {
    const delayMs = Number(FIRST_REQUEST_WARMUP_IDLE_MS);
    if (!Number.isFinite(delayMs) || delayMs <= 0) {
      return 0;
    }

    const runtimeState =
      typeof getDocumentRuntimeState === "function"
        ? getDocumentRuntimeState(uri)
        : null;
    const openedAt = runtimeState && Number(runtimeState.openedAt);
    if (!Number.isFinite(openedAt) || openedAt <= 0) {
      return 0;
    }

    const changedAt = runtimeState && Number(runtimeState.changedAt);
    if (Number.isFinite(changedAt) && changedAt > 0) {
      return 0;
    }

    const elapsedMs = Date.now() - openedAt;
    if (elapsedMs >= delayMs) {
      return 0;
    }

    return Math.max(1, delayMs - elapsedMs);
  }

  function getPreferredOffset(uri) {
    const preferredOffset =
      typeof getPreferredDiagnosticOffset === "function"
        ? getPreferredDiagnosticOffset(uri)
        : null;
    if (preferredOffset === null || preferredOffset === undefined || preferredOffset === "") {
      return null;
    }

    const numericOffset = Number(preferredOffset);
    return Number.isFinite(numericOffset) ? numericOffset : null;
  }

  function isValidPreferredOffset(document, preferredOffset) {
    return (
      preferredOffset !== null &&
      preferredOffset >= 0 &&
      preferredOffset <= document.getText().length
    );
  }

  function getQuietDiagnosticsMode(document, quietDelayMs, preferredOffset) {
    if (quietDelayMs <= 0) {
      return null;
    }

    return isValidPreferredOffset(document, preferredOffset)
      ? PULL_DIAGNOSTICS_MODE.LARGE_PARTIAL
      : PULL_DIAGNOSTICS_MODE.QUIET_REUSE;
  }

  function getOpenWarmupDiagnosticsMode(openWarmupDelayMs, isLargeEjs) {
    if (openWarmupDelayMs <= 0) {
      return null;
    }

    return isLargeEjs
      ? PULL_DIAGNOSTICS_MODE.LARGE_OPEN_WARMUP
      : PULL_DIAGNOSTICS_MODE.OPEN_WARMUP;
  }

  function getFullDiagnosticsMode(semanticBudget) {
    return semanticBudget && semanticBudget.enabled === true
      ? PULL_DIAGNOSTICS_MODE.LARGE_FULL_WITH_BUDGET
      : PULL_DIAGNOSTICS_MODE.FULL;
  }

  function createSemanticBudget(uri, documentContext, document, cachedResult) {
    if (!shouldDeferLargeDocument(documentContext, document, cachedResult)) {
      return null;
    }

    if (!cachedResult || cachedResult.budgetDeferred === true) {
      return null;
    }

    const maxSemanticRegions = Number(LARGE_DOCUMENT_SEMANTIC_REGION_BUDGET);
    if (!Number.isFinite(maxSemanticRegions) || maxSemanticRegions <= 0) {
      return null;
    }

    return {
      enabled: true,
      maxSemanticRegions,
      preferredOffset: getPreferredOffset(uri),
      deferred: false,
    };
  }

  function canRefreshPullDiagnostics() {
    return (
      typeof isPullDiagnosticRefreshSupported === "function" &&
      isPullDiagnosticRefreshSupported() &&
      connection.languages &&
      connection.languages.diagnostics &&
      typeof connection.languages.diagnostics.refresh === "function"
    );
  }

  function refreshPullDiagnostics(reason) {
    if (!canRefreshPullDiagnostics()) {
      return;
    }

    const refreshReason = reason || "refresh";
    const logRefreshSuccess = () => {
      logServer("info", "diagnostics", "pull-refresh", {
        reason: refreshReason,
      });
    };
    const logRefreshFailure = (error) => {
      logServer("warn", "diagnostics", "pull-refresh-failed", {
        reason: refreshReason,
        message: error && error.message ? error.message : String(error),
      });
    };

    try {
      const refreshResult = connection.languages.diagnostics.refresh();
      if (refreshResult && typeof refreshResult.then === "function") {
        return Promise.resolve(refreshResult).then(logRefreshSuccess, logRefreshFailure);
      }

      logRefreshSuccess();
      return refreshResult;
    } catch (error) {
      logRefreshFailure(error);
      return undefined;
    }
  }

  function schedulePullDiagnosticsRefresh(reason, delayMs = 500) {
    if (!canRefreshPullDiagnostics()) {
      return null;
    }

    const run = () => refreshPullDiagnostics(reason);
    if (typeof scheduleDocumentRequest === "function") {
      return scheduleDocumentRequest(
        "workspace",
        "diagnostics:refresh",
        undefined,
        delayMs,
        run
      );
    }

    return setTimeout(run, delayMs);
  }

  function scheduleDiagnosticsRefreshForDocument(uri, options = {}) {
    const document = getDocumentByUri(uri);
    schedulePullDiagnosticsRefresh(options.reason || "schedule");

    if (document) {
      logServer("perf", "diagnostics", "schedule", {
        file: getRelativePathLabel(helpers.uriToFilePath(uri)),
        version: document.version,
        mode: "pull",
        reason: options.reason || "",
        refresh: true,
      });
    }
  }

  async function provideLargeQuietPartialDiagnostics({
    params,
    token,
    uri,
    document,
    documentContext,
    cachedResult,
    requestedVersion,
    quietDelayMs,
    preferredOffset,
    requestId,
    shouldCancel,
  }) {
    schedulePullDiagnosticsRefresh("large-quiet", quietDelayMs + 100);

    if (
      params.previousResultId &&
      cachedResult &&
      cachedResult.partialDiagnostics === true &&
      cachedResult.documentVersion === requestedVersion &&
      cachedResult.preferredOffset === preferredOffset &&
      cachedResult.resultId === params.previousResultId
    ) {
      logServer("perf", "diagnostics", "pull-deferred", {
        req: requestId,
        case: "large-quiet-partial-unchanged",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        mode: "large-quiet-partial",
        delayMs: quietDelayMs,
        result: "unchanged",
      });
      return {
        kind: "unchanged",
        resultId: params.previousResultId,
      };
    }

    if (
      cachedResult &&
      cachedResult.partialDiagnostics === true &&
      cachedResult.documentVersion === requestedVersion &&
      cachedResult.preferredOffset === preferredOffset &&
      cachedResult.resultId
    ) {
      logServer("perf", "diagnostics", "pull-deferred", {
        req: requestId,
        case: "large-quiet-partial-cache",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        mode: "large-quiet-partial",
        delayMs: quietDelayMs,
        result: "cached-partial",
      });
      return {
        kind: "full",
        resultId: cachedResult.resultId,
        documentVersion: requestedVersion,
        budgetDeferred: true,
        partialDiagnostics: true,
        preferredOffset,
        finalResultId: cachedResult.finalResultId,
        items: Array.isArray(cachedResult.items) ? cachedResult.items : [],
      };
    }

    if (shouldCancel("before-large-quiet-partial-prepare")) {
      logServer("warn", "diagnostics", "cancelled", {
        req: requestId,
        case: "large-quiet-partial-cancelled",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        lane: "pull",
        stage: "before-large-quiet-partial-prepare",
      });
      return createCancelledPullDiagnosticsReport(params, cachedResult, requestedVersion);
    }

    if (typeof ensureDocumentPrepared === "function") {
      ensureDocumentPrepared(uri, {
        requestId,
        operation: "diagnostics",
        preferredOffset,
        skipUnrelatedRegions: true,
        skipStaticRefresh: true,
      });
    }
    if (shouldCancel("after-large-quiet-partial-prepare")) {
      logServer("warn", "diagnostics", "cancelled", {
        req: requestId,
        case: "large-quiet-partial-cancelled",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        lane: "pull",
        stage: "after-large-quiet-partial-prepare",
      });
      return createCancelledPullDiagnosticsReport(params, cachedResult, requestedVersion);
    }

    const diagnosticOptions = {
      includeSemanticDiagnostics: false,
      includeProjectRuleDiagnostics: false,
      includeTypeScriptDiagnostics: true,
      includeServerBlockDiagnostics: true,
      includeTemplateDiagnostics: true,
      includeScriptSchemaDiagnostics: true,
    };
    const diagnosticsResultState = getDiagnosticsResultState(
      document,
      documentContext,
      diagnosticOptions
    );
    const { laneResultIds, laneMetadata } = diagnosticsResultState;
    const resultId = `${diagnosticsResultState.resultId}|partial:${requestedVersion}:${preferredOffset}`;

    if (
      params.previousResultId &&
      params.previousResultId === resultId &&
      cachedResult &&
      cachedResult.resultId === resultId
    ) {
      logServer("perf", "diagnostics", "pull-deferred", {
        req: requestId,
        case: "large-quiet-partial-unchanged",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        mode: "large-quiet-partial",
        delayMs: quietDelayMs,
        result: "unchanged",
      });
      return {
        kind: "unchanged",
        resultId,
      };
    }

    const startedAt = process.hrtime.bigint();
    const diagnosticsProfile = {};
    const laneDiagnosticsOut = {};
    const semanticBudget = {
      enabled: true,
      maxSemanticRegions: 1,
      preferredOffset,
      deferred: false,
    };
    const rawDiagnostics = documentContext.service.getDiagnostics(
      documentContext.filePath,
      document.getText(),
      {
        ...diagnosticOptions,
        profile: diagnosticsProfile,
        requirePreparedVirtualState: true,
        currentLaneResultIds: laneResultIds,
        currentLaneMetadata: laneMetadata,
        previousLaneResultIds: cachedResult && cachedResult.laneResultIds,
        previousLaneMetadata: cachedResult && cachedResult.laneMetadata,
        previousLaneDiagnostics: cachedResult && cachedResult.laneDiagnostics,
        laneDiagnosticsOut,
        semanticBudget,
        shouldCancel,
      }
    );
    if (diagnosticsProfile.cancelled || shouldCancel("after-large-quiet-partial-diagnostics")) {
      logServer("warn", "diagnostics", "cancelled", {
        req: requestId,
        case: "large-quiet-partial-cancelled",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        lane: "pull",
        stage: diagnosticsProfile.cancelledAt || "after-large-quiet-partial-diagnostics",
      });
      return createCancelledPullDiagnosticsReport(params, cachedResult, requestedVersion);
    }

    const reportedDiagnostics = filterReportedDiagnostics(
      uri,
      documentContext,
      rawDiagnostics
    );
    const elapsedMs = elapsedMilliseconds(startedAt);
    logServer("perf", "diagnostics", "pull", {
      req: requestId,
      case: "large-quiet-partial",
      file: getRelativePathLabel(documentContext.filePath),
      version: requestedVersion,
      count: reportedDiagnostics.length,
      rawCount: rawDiagnostics.length,
      diagnosticCodes: countDiagnosticCodes(reportedDiagnostics),
      mode: "large-quiet-partial",
      delayMs: quietDelayMs,
      preferredOffset,
      semantic: false,
      rules: false,
      budgetMax: 1,
      totalMs: elapsedMs.toFixed(1),
      perf: typeof getPerformanceBucket === "function"
        ? getPerformanceBucket("diagnostics", elapsedMs)
        : null,
      ...getDiagnosticsProfileFields(diagnosticsProfile),
    });

    const result = {
      kind: "full",
      resultId,
      documentVersion: requestedVersion,
      budgetDeferred: true,
      partialDiagnostics: true,
      fullAnalysisMs: cachedResult ? cachedResult.fullAnalysisMs : undefined,
      preferredOffset,
      finalResultId: diagnosticsResultState.resultId,
      laneResultIds,
      laneMetadata,
      laneDiagnostics: laneDiagnosticsOut,
      items: toLspDiagnostics(document, reportedDiagnostics),
    };
    if (typeof setCachedDiagnosticsResult === "function") {
      setCachedDiagnosticsResult(uri, "pull", result);
    }

    return result;
  }

  async function providePullDiagnostics(params, token) {
    const uri = params && params.textDocument ? params.textDocument.uri : null;
    const cachedResult =
      uri && typeof getCachedDiagnosticsResult === "function"
        ? getCachedDiagnosticsResult(uri, "pull")
        : null;
    if (!uri || (token && token.isCancellationRequested)) {
      return createCancelledPullDiagnosticsReport(params, cachedResult, null);
    }

    const runId = helpers.beginDiagnosticRun(uri);
    const document = getDocumentByUri(uri);
    if (!document) {
      return { kind: "full", items: [] };
    }

    const documentContext = getDocumentContextByUri(uri);
    if (!documentContext || helpers.isExcludedPocketPagesScriptPath(documentContext.filePath)) {
      return { kind: "full", items: [] };
    }

    const requestId =
      typeof createRequestId === "function" ? createRequestId("diag") : null;
    const requestedVersion = document.version;
    const shouldCancel = (stage) =>
      !isActiveDiagnosticRun(uri, runId) ||
      isStaleDocumentVersion(uri, requestedVersion) ||
      !!(token && token.isCancellationRequested);
    const largeEjsDocument = isLargeEjsDocument(documentContext, document);
    const quietDelayMs = shouldDeferLargeDocument(documentContext, document, cachedResult)
      ? getRecentChangeQuietDelayMs(uri)
      : 0;
    const preferredOffset = quietDelayMs > 0 ? getPreferredOffset(uri) : null;
    const quietDiagnosticsMode = getQuietDiagnosticsMode(
      document,
      quietDelayMs,
      preferredOffset
    );
    if (quietDiagnosticsMode) {
      if (quietDiagnosticsMode === PULL_DIAGNOSTICS_MODE.LARGE_PARTIAL) {
        return provideLargeQuietPartialDiagnostics({
          params,
          token,
          uri,
          document,
          documentContext,
          cachedResult,
          requestedVersion,
          quietDelayMs,
          preferredOffset,
          requestId,
          shouldCancel,
        });
      }

      const diagnosticsMode = PULL_DIAGNOSTICS_MODE.QUIET_REUSE;
      schedulePullDiagnosticsRefresh("large-quiet", quietDelayMs + 100);
      if (
        params.previousResultId &&
        cachedResult &&
        cachedResult.documentVersion === requestedVersion &&
        cachedResult.resultId === params.previousResultId
      ) {
        logServer("perf", "diagnostics", "pull-deferred", {
          req: requestId,
          case: "large-quiet-unchanged",
          file: getRelativePathLabel(documentContext.filePath),
          version: requestedVersion,
          mode: "large-quiet",
          diagnosticsMode,
          delayMs: quietDelayMs,
          result: "unchanged",
        });
        return {
          kind: "unchanged",
          resultId: params.previousResultId,
        };
      }

      if (
        cachedResult &&
        cachedResult.documentVersion === requestedVersion &&
        cachedResult.resultId
      ) {
        logServer("perf", "diagnostics", "pull-deferred", {
          req: requestId,
          case: "large-quiet-cache",
          file: getRelativePathLabel(documentContext.filePath),
          version: requestedVersion,
          mode: "large-quiet",
          diagnosticsMode,
          delayMs: quietDelayMs,
          result: "cached-full",
        });
        return {
          kind: "full",
          resultId: cachedResult.resultId,
          items: Array.isArray(cachedResult.items) ? cachedResult.items : [],
        };
      }

      const quietResultId = [
        "quiet",
        requestedVersion,
        document.getText().length,
      ].join(":");
      logServer("perf", "diagnostics", "pull-deferred", {
        req: requestId,
        case: "large-quiet-empty",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        mode: "large-quiet",
        diagnosticsMode,
        delayMs: quietDelayMs,
        result: "empty",
      });
      return {
        kind: "full",
        resultId: quietResultId,
        items: [],
      };
    }

    const openWarmupDelayMs = !cachedResult
      ? getRecentOpenWarmupDelayMs(uri)
      : 0;
    const openWarmupDiagnosticsMode = getOpenWarmupDiagnosticsMode(
      openWarmupDelayMs,
      largeEjsDocument
    );
    if (openWarmupDiagnosticsMode) {
      const openWarmupLogMode =
        openWarmupDiagnosticsMode === PULL_DIAGNOSTICS_MODE.LARGE_OPEN_WARMUP
          ? "large-open-warmup"
          : "open-warmup";
      schedulePullDiagnosticsRefresh(
        openWarmupLogMode,
        openWarmupDelayMs + 100
      );
      const openWarmupResultId = [
        openWarmupLogMode,
        requestedVersion,
        document.getText().length,
      ].join(":");
      logServer("perf", "diagnostics", "pull-deferred", {
        req: requestId,
        case: openWarmupLogMode,
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        mode: openWarmupLogMode,
        diagnosticsMode: openWarmupDiagnosticsMode,
        delayMs: openWarmupDelayMs,
        result: "empty",
      });
      return {
        kind: "full",
        resultId: openWarmupResultId,
        items: [],
      };
    }

    // A synchronous analysis cannot process cancellation once it starts. Give edits
    // priority until a short pause, but don't penalize known cheap or unchanged pulls.
    const needsEditPause = !cachedResult || (
      cachedResult.documentVersion !== requestedVersion &&
      cachedResult.analysisMs >= PULL_DIAGNOSTICS_INITIAL_YIELD_MS
    );
    const editDelayMs = needsEditPause ? getRecentChangeQuietDelayMs(uri, EDIT_DIAGNOSTICS_QUIET_MS) : 0;
    const cancelled = await yieldBeforeHeavyDiagnostics(token, shouldCancel, editDelayMs);
    // Closing and reopening a URI can reset both the version and the diagnostic run ID.
    if (getDocumentByUri(uri) !== document) {
      return { kind: "full", items: [] };
    }
    if (cancelled) {
      logServer("warn", "diagnostics", "cancelled", {
        req: requestId,
        case: "cancelled",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        lane: "pull",
        stage: "before-diagnostics-prepare",
      });
      return createCancelledPullDiagnosticsReport(params, cachedResult, requestedVersion);
    }

    const analysisStartedAt = process.hrtime.bigint();
    if (typeof ensureDocumentPrepared === "function") {
      ensureDocumentPrepared(uri, {
        requestId,
        operation: "diagnostics-full",
      });
    }
    if (shouldCancel("after-diagnostics-prepare")) {
      logServer("warn", "diagnostics", "cancelled", {
        req: requestId,
        case: "cancelled",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        lane: "pull",
        stage: "after-diagnostics-prepare",
      });
      return createCancelledPullDiagnosticsReport(params, cachedResult, requestedVersion);
    }

    const diagnosticsResultState = getDiagnosticsResultState(document, documentContext);
    const { resultId, laneResultIds, laneMetadata } = diagnosticsResultState;
    if (
      params.previousResultId &&
      params.previousResultId === resultId &&
      cachedResult &&
      cachedResult.resultId === resultId
    ) {
      logServer("perf", "diagnostics", "pull-unchanged", {
        req: requestId,
        case: "unchanged",
        file: getRelativePathLabel(documentContext.filePath),
        version: document.version,
        ...getResultIdLogFields(resultId, laneResultIds),
      });
      return {
        kind: "unchanged",
        resultId,
      };
    }

    const startedAt = process.hrtime.bigint();
    const diagnosticsProfile = {};

    const laneDiagnosticsOut = {};
    const semanticBudget = createSemanticBudget(
      uri,
      documentContext,
      document,
      cachedResult
    );
    const canReusePreviousLanes = !(cachedResult && cachedResult.budgetDeferred === true);
    const fullDiagnosticsMode = getFullDiagnosticsMode(semanticBudget);
    const rawDiagnostics = documentContext.service.getDiagnostics(
      documentContext.filePath,
      document.getText(),
      {
        profile: diagnosticsProfile,
        includeSemanticDiagnostics: true,
        includeProjectRuleDiagnostics: true,
        includeTypeScriptDiagnostics: true,
        includeServerBlockDiagnostics: true,
        includeTemplateDiagnostics: true,
        includeScriptSchemaDiagnostics: true,
        requirePreparedVirtualState: true,
        currentLaneResultIds: laneResultIds,
        currentLaneMetadata: laneMetadata,
        previousLaneResultIds: canReusePreviousLanes && cachedResult && cachedResult.laneResultIds,
        previousLaneMetadata: canReusePreviousLanes && cachedResult && cachedResult.laneMetadata,
        previousLaneDiagnostics: canReusePreviousLanes && cachedResult && cachedResult.laneDiagnostics,
        laneDiagnosticsOut,
        semanticBudget,
        shouldCancel,
      }
    );
    if (diagnosticsProfile.cancelled || shouldCancel("after-pull-diagnostics")) {
      logServer("warn", "diagnostics", "cancelled", {
        req: requestId,
        case: "cancelled",
        file: getRelativePathLabel(documentContext.filePath),
        version: requestedVersion,
        lane: "pull",
        stage: diagnosticsProfile.cancelledAt || "after-pull-diagnostics",
      });
      return createCancelledPullDiagnosticsReport(params, cachedResult, requestedVersion);
    }

    const reportedDiagnostics = filterReportedDiagnostics(
      uri,
      documentContext,
      rawDiagnostics
    );
    const elapsedMs = elapsedMilliseconds(startedAt);
    logServer("perf", "diagnostics", "pull", {
      req: requestId,
      case: "full-pull",
      file: getRelativePathLabel(documentContext.filePath),
      version: requestedVersion,
      count: reportedDiagnostics.length,
      rawCount: rawDiagnostics.length,
      diagnosticCodes: countDiagnosticCodes(reportedDiagnostics),
      mode: "pull",
      diagnosticsMode: fullDiagnosticsMode,
      totalMs: elapsedMs.toFixed(1),
      perf: typeof getPerformanceBucket === "function"
        ? getPerformanceBucket("diagnostics", elapsedMs)
        : null,
      budgetDeferred: !!(semanticBudget && semanticBudget.deferred),
      budgetMax: semanticBudget && semanticBudget.enabled === true
        ? semanticBudget.maxSemanticRegions
        : null,
      preferredOffset: semanticBudget ? semanticBudget.preferredOffset : null,
      ...getDiagnosticsProfileFields(diagnosticsProfile),
    });

    const budgetDeferred = !!(semanticBudget && semanticBudget.deferred);
    if (budgetDeferred) {
      schedulePullDiagnosticsRefresh("large-semantic-budget", 800);
    }

    const analysisMs = elapsedMilliseconds(analysisStartedAt);
    const result = {
      kind: "full",
      resultId: budgetDeferred
        ? `${resultId}|budget:${requestedVersion}:${Date.now()}`
        : resultId,
      documentVersion: requestedVersion,
      analysisMs,
      fullAnalysisMs: getFullAnalysisMs(analysisMs, budgetDeferred, diagnosticsProfile, cachedResult),
      budgetDeferred,
      finalResultId: budgetDeferred ? resultId : undefined,
      laneResultIds,
      laneMetadata,
      laneDiagnostics: laneDiagnosticsOut,
      items: toLspDiagnostics(document, reportedDiagnostics),
    };
    if (typeof setCachedDiagnosticsResult === "function") {
      setCachedDiagnosticsResult(uri, "pull", result);
    }

    return result;
  }

  function refreshManagedDiagnostics() {
    schedulePullDiagnosticsRefresh("managed");
  }

  function provideCodeActions(params) {
    const document = getDocumentByUri(params.textDocument.uri);
    if (!document) {
      return null;
    }

    const contextDiagnostics =
      params &&
      params.context &&
      Array.isArray(params.context.diagnostics)
        ? params.context.diagnostics
        : [];

    const documentContext = getDocumentContextByUri(params.textDocument.uri);
    if (!documentContext) {
      return null;
    }
    if (helpers.isExcludedPocketPagesScriptPath(documentContext.filePath)) {
      return null;
    }

    const isSchemaOnlyDocument = helpers.isSchemaSupportOnlyHookScriptPath(documentContext.filePath);
    if (isSchemaOnlyDocument && !contextDiagnostics.length) {
      return null;
    }

    const cachedDiagnostics = contextDiagnostics.length
      ? getCachedCodeActionDiagnostics(
          params.textDocument.uri,
          document,
          params
        )
      : [];
    const actionDiagnostics = cachedDiagnostics === null
      ? getCodeActionDiagnosticsFromContextData(document, contextDiagnostics)
      : cachedDiagnostics;
    if (isSchemaOnlyDocument && cachedDiagnostics === null && !actionDiagnostics.length) {
      return null;
    }
    const actions = documentContext.service.getCodeActions(
      documentContext.filePath,
      document.getText(),
      {
        start: document.offsetAt(params.range.start),
        end: document.offsetAt(params.range.end),
      },
      {
        diagnostics: actionDiagnostics,
      }
    );
    if (!actions || !actions.length) {
      return null;
    }

    return actions.map((action) => ({
      title: action.title,
      kind: context.CodeActionKind.QuickFix,
      edit: helpers.toWorkspaceEdit(action.edits || []),
    }));
  }

  return {
    providePullDiagnostics,
    refreshPullDiagnostics,
    scheduleDiagnosticsRefreshForDocument,
    schedulePullDiagnosticsRefresh,
    refreshManagedDiagnostics,
    provideCodeActions,
  };
}

module.exports = {
  createDiagnosticsFeatureService,
};
