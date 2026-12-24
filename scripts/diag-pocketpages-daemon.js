#!/usr/bin/env node
'use strict'

const fs = require('fs')
const net = require('net')
const path = require('path')
const { collectManagedWatchedFiles, getDiagIpcPath, resolveTarget, ROOT_DIR, markOutputAsCached, runDiagnosticsAsync, readManagedFileToken } = require('./diag-pocketpages-core')
const { PocketPagesLanguageServiceManager } = require('../tools/vscode-pocketpages/packages/language-service/language-service')

const IDLE_TIMEOUT_MS = 30 * 60 * 1000
const VERSION_CHECK_INTERVAL_MS = Number(process.env.POCKETPAGES_DIAG_VERSION_CHECK_MS) || 30 * 1000

function parseArgs(argv) {
  const args = Array.isArray(argv) ? [...argv] : []
  let pipePath = ''

  while (args.length > 0) {
    const current = args.shift()
    if (current === '--pipe') {
      pipePath = args.shift() || ''
    }
  }

  return {
    pipePath: pipePath || getDiagIpcPath(),
  }
}

function ensureParentDirectory(pipePath) {
  if (process.platform === 'win32') {
    return
  }

  const dirPath = path.dirname(pipePath)
  fs.mkdirSync(dirPath, { recursive: true })
}

function removePipeFileIfNeeded(pipePath) {
  if (process.platform === 'win32') {
    return
  }

  if (fs.existsSync(pipePath)) {
    fs.unlinkSync(pipePath)
  }
}

function buildServiceSnapshot(serviceDir) {
  const snapshot = new Map()

  for (const filePath of collectManagedWatchedFiles(serviceDir)) {
    snapshot.set(path.resolve(filePath), readManagedFileToken(serviceDir, filePath))
  }

  return snapshot
}

function collectChangedFiles(previousSnapshot, nextSnapshot) {
  const changes = []

  for (const [filePath, token] of nextSnapshot.entries()) {
    if (previousSnapshot.get(filePath) !== token) {
      changes.push({
        type: previousSnapshot.has(filePath) ? 'change' : 'create',
        filePath,
      })
    }
  }

  for (const filePath of previousSnapshot.keys()) {
    if (!nextSnapshot.has(filePath)) {
      changes.push({
        type: 'delete',
        filePath,
      })
    }
  }

  return changes
}

function normalizePath(filePath) {
  return path.resolve(filePath).replace(/^[A-Z]:/, (drive) => drive.toLowerCase())
}

function readDependencyToken(filePath) {
  const stat = fs.statSync(filePath, { throwIfNoEntry: false })
  return stat ? [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':') : 'missing'
}

function trackTypeDependencies(serviceDir, service, dependencies) {
  // 같은 서비스의 다른 파일 진단 결과가 캐시에 남아 있는 동안은 이전 참조도 유지한다.
  function track(filePath) {
    const normalized = normalizePath(filePath)
    if (!dependencies.has(normalized)) {
      dependencies.set(normalized, readDependencyToken(normalized))
    }
  }

  const root = normalizePath(ROOT_DIR)
  for (let dir = serviceDir; ; dir = path.dirname(dir)) {
    for (const name of ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'node_modules/.package-lock.json']) {
      track(path.join(dir, name))
    }
    if (dir === root || dir === path.dirname(dir)) {
      break
    }
  }

  // 서비스 안의 코드는 스냅샷이 추적하므로, 그 밖의 패키지 JS만 의존성으로 추적한다.
  const servicePrefix = `${normalizePath(serviceDir)}${path.sep}`.toLowerCase()
  function isExternalFile(filePath) {
    return filePath.includes('/node_modules/') || !normalizePath(filePath).toLowerCase().startsWith(servicePrefix)
  }

  const program = service.languageService.getProgram()
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || isExternalFile(source.fileName)) {
      track(source.fileName)
    }
  }

  // 삭제된 선언이 복구되거나 패키지의 types 진입점이 바뀌는 경우도 추적한다.
  for (const filePath of program.getMissingFilePaths().values()) {
    track(filePath)
  }

  function trackResolution(resolution) {
    const resolved = resolution.resolvedModule || resolution.resolvedTypeReferenceDirective
    if (resolved?.originalPath) {
      track(resolved.originalPath)
    }
    for (const filePath of resolution.affectingLocations || []) {
      track(filePath)
    }
    for (const filePath of resolution.failedLookupLocations || []) {
      if (/(?:\.d\.[cm]?ts|\/package\.json)$/i.test(filePath) || (/\.[cm]?js$/i.test(filePath) && isExternalFile(filePath))) {
        track(filePath)
      }
    }
  }
  program.forEachResolvedModule(trackResolution)
  program.forEachResolvedTypeReferenceDirective(trackResolution)
}

function dependenciesChanged(dependencies) {
  for (const [filePath, token] of dependencies) {
    if (readDependencyToken(filePath) !== token) {
      return true
    }
  }
  return false
}

function createTargetCacheKey(target, serviceDirs) {
  if (target.mode === 'file') {
    return `file:${path.resolve(target.filePath)}`
  }

  const normalizedServiceDirs = serviceDirs
    .map((serviceDir) => path.resolve(serviceDir))
    .sort((left, right) => left.localeCompare(right))

  return `service:${normalizedServiceDirs.join('|')}`
}

const manager = new PocketPagesLanguageServiceManager()
const serviceSnapshots = new Map()
const resultCache = new Map()
const serviceResultCache = new Map()
let idleTimer = null
let requestQueue = Promise.resolve()

function shutdown(server, pipePath) {
  try {
    server.close(() => {
      if (process.platform !== 'win32' && fs.existsSync(pipePath)) {
        fs.unlinkSync(pipePath)
      }
      process.exit(0)
    })
  } catch (_error) {
    process.exit(0)
  }
}

function resetIdleTimer(server, pipePath) {
  if (idleTimer) {
    clearTimeout(idleTimer)
  }

  idleTimer = setTimeout(() => shutdown(server, pipePath), IDLE_TIMEOUT_MS)
}

// 진단 코드가 바뀌면 클라이언트는 새 파이프로만 접속하므로, 도달할 수 없게 된 데몬은 스스로 종료합니다.
function watchCodeVersion(server, pipePath) {
  const startedVersion = getDiagIpcPath()
  const timer = setInterval(() => {
    if (getDiagIpcPath() === startedVersion) {
      return
    }

    clearInterval(timer)
    requestQueue = requestQueue.then(() => shutdown(server, pipePath))
  }, VERSION_CHECK_INTERVAL_MS)
}

function syncManagerForTarget(target) {
  const serviceDirs = target.serviceDirs.map(normalizePath)
  const allChanges = []
  let cacheable = serviceDirs.length > 0

  for (const serviceDir of serviceDirs) {
    const snapshot = serviceSnapshots.get(serviceDir) || { files: new Map(), dependencies: new Map() }
    const files = buildServiceSnapshot(serviceDir)
    if (target.mode === 'file') {
      const token = files.get(normalizePath(target.filePath))
      cacheable = !!token && token !== 'asset'
    }
    const changes = collectChangedFiles(snapshot.files, files)
    const reset = dependenciesChanged(snapshot.dependencies)
    if (reset) {
      manager.disposeServiceForAppRoot(serviceDir)
    }
    if (reset || changes.length) {
      snapshot.dependencies.clear()
      serviceResultCache.delete(serviceDir)
      for (const [key, cached] of resultCache) {
        if (cached.serviceDirs.includes(serviceDir)) {
          resultCache.delete(key)
        }
      }
    }
    snapshot.files = files
    serviceSnapshots.set(serviceDir, snapshot)
    allChanges.push(...changes)
  }

  if (allChanges.length > 0) {
    manager.handleWatchedFileChanges(allChanges)
  }

  return {
    cacheKey: cacheable ? createTargetCacheKey(target, serviceDirs) : '',
    serviceDirs,
  }
}

function sendResponseAndWait(socket, payload) {
  return new Promise((resolve, reject) => {
    socket.write(`${JSON.stringify(payload)}\n`, (error) => {
      if (error) {
        reject(error)
        return
      }

      resolve()
    })
  })
}

function sendFinalResponse(socket, payload) {
  socket.end(`${JSON.stringify(payload)}\n`)
}

async function handleRequest(socket, rawText) {
  try {
    const request = JSON.parse(String(rawText || '{}'))
    const rawTarget = request && typeof request.rawTarget === 'string' ? request.rawTarget : ''
    const profile = !!(request && request.profile)

    const target = resolveTarget(rawTarget)
    const { cacheKey, serviceDirs } = syncManagerForTarget(target)
    const cached = !profile && cacheKey ? resultCache.get(cacheKey) : null

    if (cached) {
      sendFinalResponse(socket, {
        ok: true,
        type: 'result',
        result: cached.result,
      })
      return
    }

    const freshServiceResults = new Map()
    const result = await runDiagnosticsAsync(rawTarget, {
      manager,
      target,
      profile,
      getCachedServiceResult: (serviceDir) => serviceResultCache.get(normalizePath(serviceDir)),
      onServiceResult: (serviceDir, serviceResult) => freshServiceResults.set(normalizePath(serviceDir), serviceResult),
      onLine(line) {
        return sendResponseAndWait(socket, {
          type: 'line',
          line,
        })
      },
    })

    const analyzedServiceDirs = target.mode === 'file' ? serviceDirs : [...freshServiceResults.keys()]
    for (const serviceDir of analyzedServiceDirs) {
      const service = manager.getServiceForAppRoot(serviceDir)
      if (service) {
        trackTypeDependencies(serviceDir, service, serviceSnapshots.get(serviceDir).dependencies)
      }
    }

    // 의존성 추적이 끝난 결과만 재사용해야 외부 선언 변경을 놓치지 않습니다.
    if (!profile) {
      for (const [serviceDir, serviceResult] of freshServiceResults) {
        serviceResultCache.set(serviceDir, serviceResult)
      }
    }

    if (!profile && cacheKey) {
      resultCache.set(cacheKey, {
        serviceDirs,
        result: { ...result, output: markOutputAsCached(result.output) },
      })
    }

    sendFinalResponse(socket, {
      ok: true,
      type: 'result',
      result,
    })
  } catch (error) {
    sendFinalResponse(socket, {
      ok: false,
      type: 'result',
      error: String(error && error.message ? error.message : error),
    })
  }
}

const options = parseArgs(process.argv.slice(2))
ensureParentDirectory(options.pipePath)
removePipeFileIfNeeded(options.pipePath)
process.chdir(ROOT_DIR)

const server = net.createServer((socket) => {
  resetIdleTimer(server, options.pipePath)

  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk) => {
    buffer += chunk
    const newlineIndex = buffer.indexOf('\n')
    if (newlineIndex === -1) {
      return
    }

    const rawRequest = buffer.slice(0, newlineIndex)
    requestQueue = requestQueue.then(() => handleRequest(socket, rawRequest))
  })
})

server.on('error', (error) => {
  // 이미 다른 데몬이 같은 파이프를 점유 중이면 그 데몬에 맡기고 조용히 종료합니다.
  // 그 외 listen 실패는 클라이언트가 로컬 폴백하도록 종료합니다(unhandled 크래시 방지).
  process.exit(error && error.code === 'EADDRINUSE' ? 0 : 1)
})

server.listen(options.pipePath, () => {
  resetIdleTimer(server, options.pipePath)
  watchCodeVersion(server, options.pipePath)
})
