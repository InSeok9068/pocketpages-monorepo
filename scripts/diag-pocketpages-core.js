#!/usr/bin/env node
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { performance } = require('perf_hooks')
const {
  PocketPagesLanguageServiceManager,
  findAppRoot,
  isSchemaSupportOnlyHookScriptFile,
  isSchemaSupportOnlyDiagnosticCode,
  ts,
} = require('../tools/vscode-pocketpages/packages/language-service/language-service')
const { isAssetCandidateFile } = require('../tools/vscode-pocketpages/packages/language-service/project-index')
const { runStatEpoch } = require('../tools/vscode-pocketpages/packages/language-service/stat-cache')

const ROOT_DIR = path.resolve(__dirname, '..')
const APPS_DIR = path.join(ROOT_DIR, 'apps')
const DIAGNOSTIC_EXTENSIONS = new Set(['.ejs', '.js', '.cjs', '.mjs'])
const DIAG_CODE_DIRS = [
  path.join(ROOT_DIR, 'tools', 'vscode-pocketpages', 'packages', 'language-core'),
  path.join(ROOT_DIR, 'tools', 'vscode-pocketpages', 'packages', 'language-service'),
]
const ISSUE_CATEGORY_ORDER = new Map([
  [ts.DiagnosticCategory.Error, 0],
  [ts.DiagnosticCategory.Warning, 1],
  [ts.DiagnosticCategory.Suggestion, 2],
  [ts.DiagnosticCategory.Message, 3],
])

function fromMsysPath(value) {
  if (process.platform === 'win32' && /^\/[a-zA-Z](\/|$)/.test(value)) {
    return `${value[1]}:${value.slice(2)}`
  }

  return value
}

function toDisplayPath(filePath) {
  const resolved = path.resolve(filePath).replace(/\\/g, '/')

  if (process.platform === 'win32' && /^[A-Za-z]:\//.test(resolved)) {
    return `/${resolved[0].toLowerCase()}${resolved.slice(2)}`
  }

  return resolved
}

function collectDiagCodeFiles() {
  const files = [
    __filename,
    path.join(__dirname, 'diag-pocketpages-daemon.js'),
    require.resolve('typescript/package.json', { paths: DIAG_CODE_DIRS }),
  ]
  const queue = [...DIAG_CODE_DIRS]

  while (queue.length > 0) {
    const currentDir = queue.pop()
    let entries = []
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true })
    } catch (_error) {
      continue
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        queue.push(fullPath)
      } else if (entry.isFile() && /\.(c?js|json)$/.test(entry.name)) {
        files.push(fullPath)
      }
    }
  }

  return files.sort((left, right) => left.localeCompare(right))
}

function createDiagCodeVersion() {
  const hash = crypto.createHash('sha1')

  for (const filePath of collectDiagCodeFiles()) {
    try {
      const stat = fs.statSync(filePath)
      hash.update(`${path.relative(ROOT_DIR, filePath)}\0${stat.size}\0${stat.mtimeMs}\n`)
    } catch (_error) {
      hash.update(`${path.relative(ROOT_DIR, filePath)}\0missing\n`)
    }
  }

  return hash.digest('hex').slice(0, 12)
}

function getDiagIpcPath() {
  const hash = crypto
    .createHash('sha1')
    .update(`${ROOT_DIR}:stream-v2:${createDiagCodeVersion()}`)
    .digest('hex')
    .slice(0, 12)

  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\pocketpages-diag-${hash}`
  }

  return path.join(os.tmpdir(), `pocketpages-diag-${hash}.sock`)
}

function validateSchema(serviceDir) {
  const schemaPath = path.join(serviceDir, 'pb_schema.json')
  try {
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))
    if (!Array.isArray(schema)) {
      throw new Error('Expected a JSON array.')
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new Error(`Invalid PocketPages schema at ${schemaPath}: ${error.message}`)
    }
  }
}

function resolveTarget(rawArg) {
  const resolved = rawArg && path.resolve(fromMsysPath(rawArg))
  if (resolved && fs.statSync(resolved, { throwIfNoEntry: false })?.isFile()) {
    const appRoot = findAppRoot(resolved)
    if (appRoot) {
      validateSchema(appRoot)
    }
    return {
      mode: 'file',
      filePath: resolved,
      serviceDirs: appRoot ? [appRoot] : [],
    }
  }

  const serviceDirs = collectServiceDirs(rawArg)
  for (const serviceDir of serviceDirs) {
    validateSchema(serviceDir)
  }
  return { mode: 'service', serviceDirs }
}

function collectServiceDirs(serviceArg) {
  if (serviceArg) {
    const resolved = path.resolve(fromMsysPath(serviceArg))
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Unknown service path: ${serviceArg}`)
    }

    if (!fs.statSync(path.join(resolved, 'pb_hooks', 'pages'), { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Missing pb_hooks/pages directory for service: ${resolved}`)
    }

    return [resolved]
  }

  if (!fs.existsSync(APPS_DIR)) {
    return []
  }

  return fs
    .readdirSync(APPS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(APPS_DIR, entry.name))
    .filter((serviceDir) => fs.existsSync(path.join(serviceDir, 'pb_hooks', 'pages')))
    .sort((left, right) => left.localeCompare(right))
}

function collectPagesCodeFiles(serviceDir) {
  const hooksRoot = path.resolve(serviceDir, 'pb_hooks')
  const pagesRoot = path.join(hooksRoot, 'pages')
  const results = []
  const queue = [hooksRoot]

  while (queue.length > 0) {
    const currentDir = queue.pop()
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })

    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name)

      if (entry.isDirectory()) {
        if (entry.name === 'assets' || entry.name === 'vendor' || entry.name === 'node_modules') {
          continue
        }

        queue.push(absolutePath)
        continue
      }

      if (!entry.isFile()) {
        continue
      }

      const extension = path.extname(entry.name).toLowerCase()
      if (
        !DIAGNOSTIC_EXTENSIONS.has(extension)
        || (extension === '.ejs' && !absolutePath.startsWith(pagesRoot + path.sep))
      ) {
        continue
      }

      if (/\.min\.(?:js|cjs|mjs)$/i.test(entry.name)) {
        continue
      }

      results.push(path.resolve(absolutePath))
    }
  }

  return results.sort((left, right) => left.localeCompare(right))
}

function collectPagesAssetFiles(serviceDir) {
  const pagesRoot = path.resolve(serviceDir, 'pb_hooks', 'pages')
  if (!fs.existsSync(pagesRoot)) {
    return []
  }

  const results = []
  const queue = [pagesRoot]

  while (queue.length > 0) {
    const currentDir = queue.pop()
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })

    for (const entry of entries) {
      const absolutePath = path.resolve(currentDir, entry.name)

      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') {
          queue.push(absolutePath)
        }
        continue
      }

      if (entry.isFile() && isAssetCandidateFile(pagesRoot, absolutePath)) {
        results.push(absolutePath)
      }
    }
  }

  return results.sort((left, right) => left.localeCompare(right))
}

function collectManagedWatchedFiles(serviceDir) {
  const ambientFiles = [path.join(serviceDir, 'pb_schema.json'), path.join(serviceDir, 'pb_data', 'types.d.ts'), path.join(serviceDir, 'pocketpages-globals.d.ts'), path.join(serviceDir, 'types.d.ts')]
    .filter((filePath) => fs.existsSync(filePath) && fs.statSync(filePath).isFile())
    .map((filePath) => path.resolve(filePath))

  return [...collectPagesCodeFiles(serviceDir), ...collectPagesAssetFiles(serviceDir), ...ambientFiles]
    .sort((left, right) => left.localeCompare(right))
}

function readFileToken(filePath) {
  const resolved = path.resolve(filePath)

  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return 'missing'
  }

  const stats = fs.statSync(resolved)
  try {
    const hash = crypto.createHash('sha1').update(fs.readFileSync(resolved)).digest('hex')
    return `${stats.mtimeMs}:${stats.size}:${hash}`
  } catch (_error) {
    return `${stats.mtimeMs}:${stats.size}`
  }
}

function readManagedFileToken(serviceDir, filePath) {
  const pagesRoot = path.resolve(serviceDir, 'pb_hooks', 'pages')
  if (isAssetCandidateFile(pagesRoot, filePath)) {
    return 'asset'
  }

  return readFileToken(filePath)
}

function buildLineStarts(text) {
  const starts = [0]

  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') {
      starts.push(index + 1)
    }
  }

  return starts
}

function getLineAndColumn(lineStarts, offset) {
  let low = 0
  let high = lineStarts.length - 1

  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const lineStart = lineStarts[middle]
    const nextLineStart = middle + 1 < lineStarts.length ? lineStarts[middle + 1] : Number.POSITIVE_INFINITY

    if (offset < lineStart) {
      high = middle - 1
      continue
    }

    if (offset >= nextLineStart) {
      low = middle + 1
      continue
    }

    return {
      line: middle + 1,
      column: offset - lineStart + 1,
    }
  }

  return {
    line: 1,
    column: 1,
  }
}

function toSeverityLabel(category) {
  switch (category) {
    case ts.DiagnosticCategory.Error:
      return 'ERROR'
    case ts.DiagnosticCategory.Warning:
      return 'WARN'
    case ts.DiagnosticCategory.Suggestion:
      return 'HINT'
    case ts.DiagnosticCategory.Message:
    default:
      return 'INFO'
  }
}

function isBlockingCategory(category) {
  return category === ts.DiagnosticCategory.Error || category === ts.DiagnosticCategory.Warning
}

function formatProfileBreakdown(profile) {
  const orderedKeys = [
    'createDocumentAnalysisMs',
    'prepareDiagnosticsVirtualStateMs',
    'collectClientScriptSyntacticDiagnosticsMs',
    'collectPrivateResolveDiagnosticsMs',
    'collectServerBlockDiagnosticsMs',
    'collectTemplateDiagnosticsMs',
    'collectScriptSchemaDiagnosticsMs',
    'collectProjectRuleDiagnosticsMs',
    'dedupeDiagnosticsMs',
  ]

  return orderedKeys
    .filter((key) => Number(profile[key]) > 0)
    .map((key) => `${key.replace(/Ms$/, '')}=${Number(profile[key]).toFixed(1)}ms`)
    .join(', ')
}

/** 이미 메시지에 나온 수정안은 반복하지 않는다. */
function formatDiagnosticMessage(diagnostic) {
  const message = String(diagnostic.message || '')
  if (!diagnostic.fixes?.length || diagnostic.code === 'pp-transaction-app' || message.includes('Did you mean')) {
    return message
  }

  const titles = [...new Set(diagnostic.fixes.map((fix) => fix.title).filter(Boolean))]
  return titles.length ? `${message} Quick fix: ${titles.slice(0, 3).join(' | ')}` : message
}

function runFileDiagnostics(filePath, manager, options = {}) {
  const extension = path.extname(filePath).toLowerCase()
  if (!DIAGNOSTIC_EXTENSIONS.has(extension)) {
    throw new Error(`PocketPages VSCode diagnostics currently support only ${Array.from(DIAGNOSTIC_EXTENSIONS).join(', ')} files: ${filePath}`)
  }

  const service = manager.getServiceForFile(filePath)
  if (!service) {
    throw new Error(`PocketPages app root not found for file: ${filePath}`)
  }

  const startedAt = performance.now()
  const text = typeof options.text === 'string' ? options.text : fs.readFileSync(filePath, 'utf8')
  const lineStarts = buildLineStarts(text)
  const profile = options.profile ? {} : null
  let diagnostics = service.getDiagnostics(filePath, text, profile ? { profile } : {})
  if (isSchemaSupportOnlyHookScriptFile(service.appRoot, filePath)) {
    diagnostics = diagnostics.filter((diagnostic) => isSchemaSupportOnlyDiagnosticCode(diagnostic.code))
  }
  const issues = diagnostics.map((diagnostic) => {
    const position = getLineAndColumn(lineStarts, typeof diagnostic.start === 'number' ? diagnostic.start : 0)
    return {
      filePath,
      line: position.line,
      column: position.column,
      code: diagnostic.code,
      category: diagnostic.category,
      message: formatDiagnosticMessage(diagnostic),
    }
  })

  issues.sort((left, right) => {
    const leftRank = ISSUE_CATEGORY_ORDER.has(left.category) ? ISSUE_CATEGORY_ORDER.get(left.category) : 99
    const rightRank = ISSUE_CATEGORY_ORDER.has(right.category) ? ISSUE_CATEGORY_ORDER.get(right.category) : 99

    if (leftRank !== rightRank) {
      return leftRank - rightRank
    }

    if (left.line !== right.line) {
      return left.line - right.line
    }

    if (left.column !== right.column) {
      return left.column - right.column
    }

    return String(left.code).localeCompare(String(right.code))
  })

  return {
    filePath,
    totalMs: performance.now() - startedAt,
    issues,
    profile,
  }
}

/**
 * 서비스 파일의 가상 코드를 한 번에 준비합니다.
 * 준비와 진단을 번갈아 하면 파일마다 TypeScript 프로그램이 다시 만들어집니다.
 * @param {string[]} filePaths 진단할 파일 경로
 * @param {any} manager 언어 서비스 관리자
 * @returns {Map<string, { text: string, prepareMs: number }>} 파일별 원문과 준비 시간
 */
function prepareServiceFiles(filePaths, manager) {
  const preparedFiles = new Map()

  for (const filePath of filePaths) {
    const startedAt = performance.now()
    const text = fs.readFileSync(filePath, 'utf8')
    const service = manager.getServiceForFile(filePath)
    if (service) {
      service.prepareDiagnosticsVirtualState(filePath, text)
    }
    preparedFiles.set(filePath, { text, prepareMs: performance.now() - startedAt })
  }

  return preparedFiles
}

function runServiceDiagnostics(serviceDir, manager, options = {}) {
  return runStatEpoch(() => runServiceDiagnosticsInStatEpoch(serviceDir, manager, options))
}

function runServiceDiagnosticsInStatEpoch(serviceDir, manager, options = {}) {
  const serviceName = path.basename(serviceDir)
  const filePaths = Array.isArray(options.filePaths) ? options.filePaths : collectPagesCodeFiles(serviceDir)
  const startedAt = performance.now()
  const issues = []
  const fileProfiles = []

  if (!filePaths.length) {
    throw new Error(`No diagnostic files found for service: ${serviceDir}`)
  }

  const preparedFiles = prepareServiceFiles(filePaths, manager)
  for (const filePath of filePaths) {
    const { text, prepareMs } = preparedFiles.get(filePath)
    const result = runFileDiagnostics(filePath, manager, { ...options, text })
    issues.push(...result.issues)
    const profile = result.profile
    if (profile) {
      profile.prepareDiagnosticsVirtualStateMs = (Number(profile.prepareDiagnosticsVirtualStateMs) || 0) + prepareMs
      profile.getDiagnosticsMs = (Number(profile.getDiagnosticsMs) || 0) + prepareMs
      fileProfiles.push({
        filePath,
        getDiagnosticsMs: Number(profile.getDiagnosticsMs) || 0,
        breakdown: formatProfileBreakdown(profile),
      })
    }
  }

  issues.sort((left, right) => {
    const leftRank = ISSUE_CATEGORY_ORDER.has(left.category) ? ISSUE_CATEGORY_ORDER.get(left.category) : 99
    const rightRank = ISSUE_CATEGORY_ORDER.has(right.category) ? ISSUE_CATEGORY_ORDER.get(right.category) : 99

    if (leftRank !== rightRank) {
      return leftRank - rightRank
    }

    if (left.filePath !== right.filePath) {
      return left.filePath.localeCompare(right.filePath)
    }

    if (left.line !== right.line) {
      return left.line - right.line
    }

    if (left.column !== right.column) {
      return left.column - right.column
    }

    return String(left.code).localeCompare(String(right.code))
  })

  fileProfiles.sort((left, right) => right.getDiagnosticsMs - left.getDiagnosticsMs)

  return {
    serviceName,
    fileCount: filePaths.length,
    totalMs: performance.now() - startedAt,
    issues,
    fileProfiles,
  }
}

function appendProfileLines(lines, profiles, totalMs) {
  if (!Array.isArray(profiles) || profiles.length === 0) {
    return
  }

  lines.push(`Profile: total ${(totalMs / 1000).toFixed(2)}s`)
  for (const entry of profiles.slice(0, 5)) {
    const displayPath = toDisplayPath(entry.filePath)
    const breakdown = entry.breakdown ? ` (${entry.breakdown})` : ''
    lines.push(`  slow: ${displayPath} ${entry.getDiagnosticsMs.toFixed(1)}ms${breakdown}`)
  }
}

function printServiceResult(lines, result, options = {}) {
  if (result.issues.length === 0) {
    lines.push(`PocketPages editor diagnostics passed in ${(result.totalMs / 1000).toFixed(2)}s.`)
    if (options.profile) {
      appendProfileLines(lines, result.fileProfiles, result.totalMs)
    }
    return {
      blockingIssueCount: 0,
      advisoryIssueCount: 0,
    }
  }

  const blockingIssues = result.issues.filter((issue) => isBlockingCategory(issue.category))

  if (blockingIssues.length > 0) {
    lines.push(`[FAIL][${result.serviceName}] PocketPages editor diagnostics`)
  } else {
    lines.push(`[WARN][${result.serviceName}] PocketPages editor diagnostics advisory issues`)
  }

  for (const issue of result.issues) {
    const displayPath = toDisplayPath(issue.filePath)
    lines.push(`  ${displayPath}:${issue.line}:${issue.column} [${toSeverityLabel(issue.category)}][${String(issue.code)}] ${issue.message}`)
  }

  lines.push(`${blockingIssues.length > 0 ? 'Found' : 'Found advisory'} ${result.issues.length} issue(s) in ${(result.totalMs / 1000).toFixed(2)}s.`)

  if (options.profile) {
    appendProfileLines(lines, result.fileProfiles, result.totalMs)
  }

  return {
    blockingIssueCount: blockingIssues.length,
    advisoryIssueCount: blockingIssues.length > 0 ? 0 : result.issues.length,
  }
}

function printFileResult(lines, result, options = {}) {
  if (result.issues.length === 0) {
    lines.push(`PocketPages editor diagnostics passed in ${(result.totalMs / 1000).toFixed(2)}s.`)
    if (options.profile && result.profile) {
      lines.push(`Profile: ${formatProfileBreakdown(result.profile)}`)
    }
    return {
      blockingIssueCount: 0,
      advisoryIssueCount: 0,
    }
  }

  const blockingIssues = result.issues.filter((issue) => isBlockingCategory(issue.category))

  if (blockingIssues.length > 0) {
    lines.push('[FAIL] PocketPages editor diagnostics')
  } else {
    lines.push('[WARN] PocketPages editor diagnostics advisory issues')
  }

  for (const issue of result.issues) {
    const displayPath = toDisplayPath(issue.filePath)
    lines.push(`  ${displayPath}:${issue.line}:${issue.column} [${toSeverityLabel(issue.category)}][${String(issue.code)}] ${issue.message}`)
  }

  lines.push(`${blockingIssues.length > 0 ? 'Found' : 'Found advisory'} ${result.issues.length} issue(s) in ${(result.totalMs / 1000).toFixed(2)}s.`)

  if (options.profile && result.profile) {
    lines.push(`Profile: ${formatProfileBreakdown(result.profile)}`)
  }

  return {
    blockingIssueCount: blockingIssues.length,
    advisoryIssueCount: blockingIssues.length > 0 ? 0 : result.issues.length,
  }
}

/** 재사용한 결과의 출력에서 과거 소요 시간을 (cached) 표시로 바꾼다. */
function markOutputAsCached(output) {
  return output.replace(
    /^(PocketPages editor diagnostics passed|Found(?: advisory)? \d+ issue\(s\)) in \d+\.\d+s\.$/gm,
    '$1 (cached).'
  )
}

function* appendLine(lines, line) {
  lines.push(line)
  yield line
}

function* appendLines(lines, newLines) {
  for (const line of newLines) {
    yield* appendLine(lines, line)
  }
}

function* runDiagnosticsSteps(rawArg, options = {}) {
  const manager = options.manager || new PocketPagesLanguageServiceManager()
  const profile = !!options.profile
  const lines = []
  let blockingIssueCount = 0
  let advisoryIssueCount = 0
  let reusedServiceCount = 0

  yield* appendLine(lines, 'Running PocketPages editor diagnostics...')

  const target = options.target || resolveTarget(rawArg)

  if (target.mode === 'file') {
    yield* appendLine(lines, `Checking file: ${toDisplayPath(target.filePath)}`)
    const result = runFileDiagnostics(target.filePath, manager, { profile })
    const resultLines = []
    const counts = printFileResult(resultLines, result, { profile })
    yield* appendLines(lines, resultLines)
    blockingIssueCount += counts.blockingIssueCount
    advisoryIssueCount += counts.advisoryIssueCount
  } else {
    if (target.serviceDirs.length === 0) {
      throw new Error('No services found for PocketPages diagnostics.')
    }

    for (const serviceDir of target.serviceDirs) {
      const cachedResult = !profile && options.getCachedServiceResult ? options.getCachedServiceResult(serviceDir) : null
      const filePaths = cachedResult ? null : collectPagesCodeFiles(serviceDir)
      yield* appendLine(lines, `Checking service: ${path.basename(serviceDir)} (${cachedResult ? cachedResult.fileCount : filePaths.length} files)`)
      const result = cachedResult || runServiceDiagnostics(serviceDir, manager, { profile, filePaths })
      if (cachedResult) {
        reusedServiceCount += 1
      } else if (options.onServiceResult) {
        options.onServiceResult(serviceDir, result)
      }
      const resultLines = []
      const counts = printServiceResult(resultLines, result, { profile })
      yield* appendLines(lines, cachedResult ? resultLines.map(markOutputAsCached) : resultLines)
      blockingIssueCount += counts.blockingIssueCount
      advisoryIssueCount += counts.advisoryIssueCount
    }
  }

  if (blockingIssueCount > 0) {
    yield* appendLine(lines, '')
    yield* appendLine(lines, `PocketPages editor diagnostics failed with ${blockingIssueCount} blocking issue(s).`)
  } else if (advisoryIssueCount > 0) {
    yield* appendLine(lines, '')
    yield* appendLine(lines, `PocketPages editor diagnostics passed with ${advisoryIssueCount} advisory issue(s).`)
  } else {
    yield* appendLine(lines, 'PocketPages editor diagnostics passed.')
  }

  return {
    output: lines.join('\n'),
    exitCode: blockingIssueCount > 0 ? 1 : 0,
    blockingIssueCount,
    advisoryIssueCount,
    reusedServiceCount,
    serviceDirs: target.mode === 'service' ? target.serviceDirs : [],
  }
}

function runDiagnostics(rawArg, options = {}) {
  const onLine = typeof options.onLine === 'function' ? options.onLine : null
  const steps = runDiagnosticsSteps(rawArg, options)
  let current = steps.next()

  while (!current.done) {
    if (onLine) {
      onLine(current.value)
    }
    current = steps.next()
  }

  return current.value
}

async function runDiagnosticsAsync(rawArg, options = {}) {
  const onLine = typeof options.onLine === 'function' ? options.onLine : null
  const steps = runDiagnosticsSteps(rawArg, options)
  let current = steps.next()

  while (!current.done) {
    if (onLine) {
      await onLine(current.value)
    }
    current = steps.next()
  }

  return current.value
}

module.exports = {
  ROOT_DIR,
  collectManagedWatchedFiles,
  collectPagesCodeFiles,
  getDiagIpcPath,
  markOutputAsCached,
  readManagedFileToken,
  readFileToken,
  runFileDiagnostics,
  runServiceDiagnostics,
  resolveTarget,
  runDiagnostics,
  runDiagnosticsAsync,
}
