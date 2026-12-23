'use strict'

const ts = require('typescript')
const { skipExpressionWrappers } = require('../language-core/static-require')

const JOIN_METHOD_NAMES = new Set(['innerJoin', 'leftJoin', 'rightJoin'])
const DATABASE_METHOD_NAMES = new Set(['delete', 'insert', 'update', 'upsert', 'truncateTable'])
const DATABASE_GETTER_NAMES = new Set(['db', 'nonconcurrentDB', 'auxDB', 'auxNonconcurrentDB'])

function getCalledMethodName(node) {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ''
}

/** 호출 체인이 `$app.db()`에서 시작하는지 확인합니다. */
function startsFromDatabase(node) {
  let current = node
  while (current && (ts.isCallExpression(current) || ts.isPropertyAccessExpression(current))) {
    if (DATABASE_GETTER_NAMES.has(getCalledMethodName(current))) return true
    current = current.expression
  }
  return false
}

/** query builder 호출에서 테이블 이름을 받는 인자를 고릅니다. */
function getTableArguments(node) {
  const methodName = getCalledMethodName(node)
  if (JOIN_METHOD_NAMES.has(methodName)) return node.arguments.slice(0, 1)
  const receiver = methodName ? node.expression.expression : null
  if (methodName === 'from') {
    return ts.isIdentifier(receiver) && receiver.text === 'Array' ? [] : [...node.arguments]
  }
  if (!receiver || !startsFromDatabase(receiver)) return []
  if (methodName === 'join') return node.arguments.slice(1, 2)
  return DATABASE_METHOD_NAMES.has(methodName) ? node.arguments.slice(0, 1) : []
}

/** 파일에서 한 번만 선언된 문자열 상수를 모읍니다. 같은 이름이 또 있으면 어느 값인지 알 수 없어 제외합니다. */
function collectStringConstants(sourceFile) {
  const constants = new Map()
  const visit = (node) => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
      const value = node.initializer && skipExpressionWrappers(node.initializer)
      const isConstant = ts.isVariableDeclaration(node) && (node.parent.flags & ts.NodeFlags.Const) !== 0
      const text = isConstant && value && ts.isStringLiteralLike(value) ? value.text : null
      constants.set(node.name.text, constants.has(node.name.text) ? null : text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return constants
}

/**
 * SQL 문자열, query builder, 상수로 쓴 컬렉션 이름의 사용 위치를 수집합니다.
 * 별칭이나 CTE와 구분하기 위해 스키마에 있는 이름만 반환합니다.
 * @param {string} analysisText 분석할 스크립트입니다.
 * @param {{ collectionNames: Iterable<string>, collectionMethodNames: Iterable<string> }} options 스키마 컬렉션과 컬렉션 메서드 이름입니다.
 * @returns {Array<{ collectionName: string, methodName: string, start: number, end: number }>} 사용 위치입니다.
 */
function collectDatabaseTableUsages(analysisText, options) {
  const sourceFile = ts.createSourceFile('index-tables.js', analysisText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const collectionNames = new Set(options.collectionNames)
  const collectionMethodNames = new Set(options.collectionMethodNames)
  const constants = collectStringConstants(sourceFile)
  const usages = []
  const getConstant = (node) => (ts.isIdentifier(node) && constants.get(node.text)) || null

  const add = (name, methodName, start, end) => {
    if (collectionNames.has(name)) usages.push({ collectionName: name, methodName, start, end })
  }

  // 이어 붙인 문자열을 원본 위치가 있는 조각으로 펼칩니다. 알 수 없는 값은 `?`로 둡니다.
  const readPieces = (expression) => {
    const node = skipExpressionWrappers(expression)
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return [...readPieces(node.left), ...readPieces(node.right)]
    }
    const rawPiece = (start, end) => ({
      start,
      // 줄바꿈 이스케이프가 다음 단어에 붙지 않도록 길이를 유지하며 지웁니다.
      text: analysisText.slice(start, end).replace(/\\([\s\S])/g, (_match, char) => (/[nrt]/.test(char) ? '  ' : ` ${char}`)),
    })
    if (ts.isStringLiteralLike(node)) return [rawPiece(node.getStart(sourceFile) + 1, node.getEnd() - 1)]
    if (ts.isTemplateExpression(node)) {
      const pieces = [rawPiece(node.head.getStart(sourceFile) + 1, node.head.getEnd() - 2)]
      for (const span of node.templateSpans) {
        pieces.push(...readPieces(span.expression).map((piece) => (piece.isValue ? piece : { start: piece.start, text: '?' })))
        const isTail = ts.isTemplateTail(span.literal)
        pieces.push(rawPiece(span.literal.getStart(sourceFile) + 1, span.literal.getEnd() - (isTail ? 1 : 2)))
      }
      return pieces
    }
    const constant = getConstant(node)
    const isName = !!constant && /^\w+$/.test(constant)
    return [{ start: node.getStart(sourceFile), text: isName ? constant : '?', isValue: isName }]
  }

  const collectSqlTables = (expression, isQuery) => {
    const pieces = readPieces(expression)
    const sql = pieces.map((piece) => piece.text).join('')
    const toSourceOffset = (offset) => {
      let pieceStart = 0
      for (const piece of pieces) {
        if (offset < pieceStart + piece.text.length) {
          return piece.isValue ? piece.start : piece.start + offset - pieceStart
        }
        pieceStart += piece.text.length
      }
      return pieces[pieces.length - 1].start
    }
    // newQuery 밖의 문자열은 일반 문장과 구분되도록 대문자 키워드만 SQL로 봅니다.
    const tablePattern = new RegExp('\\b(?:FROM|JOIN|INTO|UPDATE(?:\\s+OR\\s+\\w+)?)\\s+[`"\\[]?(\\w+)', isQuery ? 'gi' : 'g')
    for (let match = tablePattern.exec(sql); match; match = tablePattern.exec(sql)) {
      let nameEnd = tablePattern.lastIndex
      let name = match[1]
      while (name) {
        const start = toSourceOffset(nameEnd - name.length)
        add(name, 'sql', start, start + name.length)
        // `FROM a x, b y`처럼 쉼표로 나열한 테이블을 이어서 읽습니다.
        const next = /^[`"\]]?(?:\s+(?:AS\s+)?\w+)?\s*,\s*[`"[]?(\w+)/i.exec(sql.slice(nameEnd))
        name = next ? next[1] : null
        nameEnd += next ? next[0].length : 0
      }
    }
  }

  const isText = (node) =>
    ts.isStringLiteralLike(node) ||
    ts.isTemplateExpression(node) ||
    (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)

  const visit = (node, isInsideText = false, isQuery = false) => {
    if (ts.isCallExpression(node)) {
      for (const argument of getTableArguments(node)) {
        const target = skipExpressionWrappers(argument)
        const text = ts.isStringLiteralLike(target) ? target.text : getConstant(target)
        const name = /^\s*(\w+)/.exec(text || '')
        const quote = ts.isStringLiteralLike(target) ? 1 : 0
        if (name) add(name[1], getCalledMethodName(node), target.getStart(sourceFile) + quote, target.getEnd() - quote)
      }

      const methodName = getCalledMethodName(node)
      const constant = node.arguments.length && collectionMethodNames.has(methodName) && getConstant(node.arguments[0])
      if (constant) add(constant, methodName, node.arguments[0].getStart(sourceFile), node.arguments[0].getEnd())
    }

    const isTextNode = isText(node)
    if (isTextNode && !isInsideText) collectSqlTables(node, isQuery)
    const isChildText = (child) =>
      isTextNode && !ts.isTemplateExpression(node) && (isText(child) || ts.isParenthesizedExpression(child))
    ts.forEachChild(node, (child) => {
      const isQueryArgument = getCalledMethodName(node) === 'newQuery' && node.arguments[0] === child
      visit(child, isChildText(child) || (isInsideText && ts.isParenthesizedExpression(node) && isText(child)), isQueryArgument)
    })
  }
  visit(sourceFile)
  return usages.sort((left, right) => left.start - right.start)
}

module.exports = { collectDatabaseTableUsages }
