window.booklogReaderLogic = (function () {
  var readerConfig = window.booklogReaderConfig || {}
  var readerUrl = String(readerConfig.readerUrl || '')
  var bookId = String(readerConfig.bookId || '')
  var bookFileId = String(readerConfig.bookFileId || '')
  var readerCacheKey = String(readerConfig.readerCacheKey || '')
  var initialShelfStatus = String(readerConfig.initialShelfStatus || '')
  var bookInstance = null
  var renditionInstance = null
  var renderedBookBuffer = null
  var tocLabelByHref = {}
  var currentLocation = null
  var readerContainer = null
  var autoPagingTarget = null
  var autoPagingInFlight = false
  var settlingUntil = 0
  var autoPagingCheckFrameId = 0
  var pendingAutoPagingDirection = ''
  var intentDirection = ''
  var intentStartedAt = 0
  var intentTimerId = 0
  var lastEdgeRetryAt = 0
  var wheelDistance = 0
  var readingAnchor = null
  var readingAnchorFrameId = 0
  var releaseRequired = false
  var releaseDirection = ''
  var autoPagingGeneration = 0
  var boundAutoPagingTarget = null
  var boundAutoPagingHandler = null
  var lastContainerScrollTop = 0
  var readerLayoutSyncFrameId = 0
  var readerLayoutSyncTimerId = 0
  var EDGE_TRIGGER_DISTANCE = 32
  var EDGE_RELEASE_DISTANCE = 96
  var EDGE_INTENT_MS = 140
  var AUTO_PAGE_SETTLE_MS = 520
  var EDGE_RETRY_INTERVAL_MS = 700
  var AUTO_SAVE_INTERVAL_MS = 5000
  var RESUME_POSITION_MIN_HIDDEN_MS = 30000
  var POSITION_RESTORE_PENDING_MESSAGE = '읽던 위치를 확인하지 못해 위치 저장을 보류합니다. 자동으로 다시 시도합니다.'
  var READING_SESSION_SAVE_INTERVAL_MS = 60000
  var READING_SESSION_IDLE_MS = 180000
  var NAVIGATION_SAVE_WAIT_MS = 2000
  var INITIAL_RESTORE_TIMEOUT_MS = 8000
  var INITIAL_FONT_TIMEOUT_MS = 500
  var SCROLL_IDLE_TRIM_MS = 500
  var SCROLL_STABLE_MS = 300
  var SCROLL_REVERT_MIN_PX = 150
  var CHAPTER_PRELOAD_OFFSET_PX = 1500
  var DISPLAY_SETTLE_TIMEOUT_MS = 1500
  var DISPLAY_SETTLE_RETRY_MS = 80
  var VISIBLE_TOP_TOLERANCE_PX = 4
  var FOLLOW_BOTTOM_MARGIN_PX = 180
  var FOLLOW_TARGET_TOP_RATIO = 0.13
  var LISTEN_FOLLOW_INTERVAL_MS = 1000
  var listeningFollowTimerId = 0
  var FOLLOW_PAUSE_AFTER_SCROLL_MS = 30000
  var SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']
  var lastUserScrollAt = 0
  var PROGRAMMATIC_SCROLL_MS = 1500
  var programmaticScrollUntil = 0
  var HISTORY_BACK_FALLBACK_MS = 1500
  var DEFAULT_FONT_SIZE_PERCENT = 100
  var FONT_SIZE_OPTIONS = [90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200]
  var DEFAULT_READER_THEME = 'paper'
  var DEFAULT_READER_FONT_FAMILY = 'original'
  var DEFAULT_READER_LINE_HEIGHT = 'normal'
  var DEFAULT_READER_PAGE_MARGIN = 'normal'
  var READER_THEME_OPTIONS = ['paper', 'sepia', 'night']
  var READER_FONT_FAMILY_OPTIONS = ['original', 'sans', 'serif']
  var READER_LINE_HEIGHT_OPTIONS = ['normal', 'relaxed', 'loose']
  var READER_PAGE_MARGIN_OPTIONS = ['narrow', 'normal', 'wide']
  var READER_SETTINGS_STYLE_ID = 'booklog-reader-settings-style'
  var HIGHLIGHT_QUOTE_MAX_LENGTH = 10000
  var SELECTED_HIGHLIGHT_POLL_INTERVAL_MS = 250
  var SELECTED_HIGHLIGHT_SETTLE_MS = 220
  var READER_CACHE_DB_NAME = 'booklog-reader-cache'
  var READER_CACHE_DB_VERSION = 2
  // 일부 Safari는 IndexedDB 열기에 끝내 응답하지 않으므로, 이 시간이 지나면 캐시 없이 진행합니다.
  var READER_CACHE_OPEN_TIMEOUT_MS = 3000
  var READER_CACHE_STORE_NAME = 'epubBuffers'
  var READER_CACHE_LIMIT = 5
  var PROGRESS_LOCATION_BREAK = 1600
  var PROGRESS_LOCATIONS_CACHE_VERSION = 'epubjs-0.3.93:' + PROGRESS_LOCATION_BREAK
  var cachedProgressLocations = ''
  var bookCacheWritePromise = Promise.resolve()
  var autoSaveTimerId = null
  var autoSaveInFlight = false
  var saveRequestInFlight = false
  var activePersistRequest = null
  var queuedPersistRequest = null
  var readingSessionId = ''
  var readingSessionStartedAtMs = 0
  var readingSessionStartedAtIso = ''
  var readingSessionStartProgress = null
  var readingSessionTimerId = 0
  var readingSessionSaveInFlight = false
  var activeReadingSessionRequest = null
  var lastReadingSessionSavedSeconds = 0
  var readingSessionBeaconSent = false
  var readingSessionActiveSeconds = 0
  var readingSessionLastTickMs = 0
  var readingSessionWasVisible = false
  var readingSessionWasListening = false
  var readingSessionLastActivityMs = 0
  var readingSessionLastCountedMs = 0
  var readingSessionActivityBound = false
  var isRestoringPosition = false
  var hasResolvedSavedPosition = false
  var restorePendingLocationKey = ''
  var lastPersistedProgressKey = ''
  var serverPositionKey = ''
  var resumePositionToken = 0
  var pendingConflictPosition = null
  var settingsRelayoutAnchor = ''
  var settingsRelayoutToken = 0
  var searchToken = 0
  var speechSynthesisInstance = null
  var speechVoices = []
  var speechVoiceSyncHandler = null
  var speechQueue = []
  var speechQueueIndex = 0
  var speechCurrentUtterance = null
  var speechCurrentComponent = null
  var speechRestartTimerId = null
  var speechActiveToken = 0
  var readAloudPrepared = false
  var renderedContentEntries = []
  var savedHighlightLocators = {}
  var activeReadAloudHighlight = null
  var listeningFollow = { key: '', node: null, openedSection: -1, deferred: false }
  var activeComponent = null
  var screenWakeLock = null
  var screenWakeLockPending = false
  var activeSelectionContents = null
  var selectionSyncTimerId = 0
  var selectedHighlightPollingTimerId = 0
  var pendingSelectedHighlightSelection = null
  var pendingSelectedHighlightSelectionAt = 0
  var isLeavingPage = false
  var isHandlingHistoryBack = false
  var skipNextPopState = false
  var tocCfisResolved = false
  var tocCfisResolving = false
  var tocCfisPromise = null
  var finishPromptTimerId = 0
  var finishPromptShown = false
  var bookMarkedFinished = initialShelfStatus === 'finished'

  function normalizeText(value) {
    return String(value || '')
      .replace(/\s+/g, ' ')
      .trim()
  }

  function normalizeHref(value) {
    var href = String(value || '').trim()

    if (!href) {
      return ''
    }

    return href.split('#')[0]
  }

  /**
   * EPUB iframe의 window 객체를 찾습니다.
   *
   * @param {any} contents epub.js contents
   * @returns {Window|null} 선택 영역을 읽을 window
   */
  function getContentsWindow(contents) {
    if (contents && contents.window) {
      return contents.window
    }

    if (contents && contents.document && contents.document.defaultView) {
      return contents.document.defaultView
    }

    return null
  }

  /**
   * EPUB iframe의 document 객체를 찾습니다.
   *
   * @param {any} contents epub.js contents
   * @returns {Document|null} 본문 document
   */
  function getContentsDocument(contents) {
    if (contents && contents.document) {
      return contents.document
    }

    var contentsWindow = getContentsWindow(contents)

    return contentsWindow && contentsWindow.document ? contentsWindow.document : null
  }

  /**
   * EPUB 본문 선택을 CFI와 문구로 정리합니다.
   *
   * @param {any} contents epub.js contents
   * @param {string} fallbackCfiRange epub.js selected 이벤트의 CFI
   * @returns {{quoteText:string,locator:string,href:string}|null} 선택 문구 정보
   */
  function readSelectedHighlightPayload(contents, fallbackCfiRange) {
    var contentsWindow = getContentsWindow(contents)
    var contentsDocument = getContentsDocument(contents)
    var selection = null
    var range = null
    var quoteText = ''
    var locator = String(fallbackCfiRange || '').trim()
    var href = ''

    if (!contentsWindow || typeof contentsWindow.getSelection !== 'function') {
      return null
    }

    selection = contentsWindow.getSelection()

    if (!selection || selection.rangeCount < 1 || selection.isCollapsed) {
      return null
    }

    quoteText = normalizeText(selection.toString())

    if (!quoteText) {
      return null
    }

    try {
      range = selection.getRangeAt(0)
    } catch (exception) {
      range = null
    }

    if (!locator && range && contents && typeof contents.cfiFromRange === 'function') {
      try {
        locator = String(contents.cfiFromRange(range) || '').trim()
      } catch (exception) {
        locator = ''
      }
    }

    if (!locator && range && contents && contents.section && typeof contents.section.cfiFromRange === 'function') {
      try {
        locator = String(contents.section.cfiFromRange(range) || '').trim()
      } catch (exception) {
        locator = ''
      }
    }

    href = normalizeHref(deriveRenderedContentHref(contents, contentsDocument))

    return {
      quoteText: quoteText,
      locator: locator,
      href: href,
    }
  }

  /**
   * 선택 문구 저장 바를 현재 선택 영역으로 갱신합니다.
   *
   * @param {any} component Alpine component
   * @param {any} contents epub.js contents
   * @param {string} fallbackCfiRange epub.js selected 이벤트의 CFI
   */
  function syncSelectedHighlight(component, contents, fallbackCfiRange) {
    // 메모 입력으로 본문 선택이 풀려도 저장할 문구와 위치는 유지합니다.
    if (!component || component.selectedHighlightNoteOpen) return

    var payload = readSelectedHighlightPayload(contents, fallbackCfiRange)
    var progress = null
    var href = payload && payload.href ? payload.href : ''
    var chapterLabel = href ? getChapterLabelForHref(href) : ''

    if (!payload || !payload.quoteText) {
      if (!component.selectedHighlightSaving) {
        component.selectedHighlightOpen = false
        component.selectedHighlightMessage = ''
        component.selectedHighlightQuoteText = ''
        component.selectedHighlightLocator = ''
        component.selectedHighlightHref = ''
        component.selectedHighlightChapterLabel = ''
        activeSelectionContents = null
      }

      return
    }

    if (!payload.locator || !href) {
      progress = getCurrentProgressPayload(component)
      payload.locator = payload.locator || progress.locator
      href = href || progress.href
      chapterLabel = chapterLabel || progress.chapterLabel
    }

    component.selectedHighlightQuoteText = payload.quoteText
    component.selectedHighlightLocator = payload.locator
    component.selectedHighlightHref = href
    component.selectedHighlightChapterLabel =
      chapterLabel || component.currentChapterLabel || getChapterLabelForHref(href)
    component.selectedHighlightMessage = ''
    component.selectedHighlightOpen = true
    component.controlsVisible = false
    activeSelectionContents = contents || null
  }

  /**
   * 모바일 선택 UI가 안정된 뒤 선택 영역을 읽습니다.
   *
   * @param {any} component Alpine component
   * @param {any} contents epub.js contents
   * @param {string} fallbackCfiRange epub.js selected 이벤트의 CFI
   */
  function scheduleSelectedHighlightSync(component, contents, fallbackCfiRange) {
    if (selectionSyncTimerId) {
      window.clearTimeout(selectionSyncTimerId)
    }

    selectionSyncTimerId = window.setTimeout(function () {
      selectionSyncTimerId = 0
      syncSelectedHighlight(component, contents, fallbackCfiRange)
    }, 160)
  }

  function readSelectedHighlightSelection(contents) {
    var contentsWindow = getContentsWindow(contents)
    var selection = null
    var range = null
    var quoteText = ''

    if (!contentsWindow || typeof contentsWindow.getSelection !== 'function') {
      return null
    }

    try {
      selection = contentsWindow.getSelection()

      if (!selection || selection.rangeCount < 1 || selection.isCollapsed) {
        return null
      }

      quoteText = normalizeText(selection.toString())
      range = selection.getRangeAt(0)
    } catch (exception) {
      return null
    }

    if (!quoteText || !range) {
      return null
    }

    return {
      contents: contents,
      quoteText: quoteText,
      startContainer: range.startContainer,
      startOffset: range.startOffset,
      endContainer: range.endContainer,
      endOffset: range.endOffset,
    }
  }

  function isSameSelectedHighlightSelection(first, second) {
    return (
      !!first
      && !!second
      && first.contents === second.contents
      && first.quoteText === second.quoteText
      && first.startContainer === second.startContainer
      && first.startOffset === second.startOffset
      && first.endContainer === second.endContainer
      && first.endOffset === second.endOffset
    )
  }

  function pollSelectedHighlightSelection(component) {
    if (component.selectedHighlightNoteOpen) return

    var entries = getRenderedContentEntries()
    var selected = null
    var index = 0
    var entry = null

    for (index = 0; index < entries.length; index += 1) {
      entry = entries[index]
      selected = readSelectedHighlightSelection(entry && entry.contents ? entry.contents : null)

      if (selected) {
        break
      }
    }

    if (!selected) {
      pendingSelectedHighlightSelection = null
      pendingSelectedHighlightSelectionAt = 0

      if (component && component.selectedHighlightOpen && !component.selectedHighlightSaving) {
        syncSelectedHighlight(component, activeSelectionContents, '')
      }

      return
    }

    if (!isSameSelectedHighlightSelection(pendingSelectedHighlightSelection, selected)) {
      pendingSelectedHighlightSelection = selected
      pendingSelectedHighlightSelectionAt = Date.now()
      return
    }

    if (Date.now() - pendingSelectedHighlightSelectionAt < SELECTED_HIGHLIGHT_SETTLE_MS) {
      return
    }

    if (
      component
      && component.selectedHighlightOpen
      && component.selectedHighlightQuoteText === selected.quoteText
      && activeSelectionContents === selected.contents
    ) {
      return
    }

    syncSelectedHighlight(component, selected.contents, '')
  }

  function ensureSelectedHighlightPolling(component) {
    // Chromium은 본문 이벤트만 사용합니다. iOS Chrome(CriOS) 등 WebKit에서는 폴링을 유지합니다.
    if (selectedHighlightPollingTimerId || /\b(?:Chrome|Chromium)\//.test(window.navigator.userAgent)) {
      return
    }

    selectedHighlightPollingTimerId = window.setInterval(function pollSelectionAndNotes() {
      pollSelectedHighlightSelection(component)
      pollNoteReferenceFocus(component)
    }, SELECTED_HIGHLIGHT_POLL_INTERVAL_MS)
  }

  /**
   * EPUB 본문 선택 이벤트를 리더 바텀바와 연결합니다.
   *
   * @param {any} component Alpine component
   * @param {any} contents epub.js contents
   */
  function bindContentSelectionCapture(component, contents) {
    var doc = getContentsDocument(contents)
    var sync = null

    if (!doc) {
      return
    }

    ensureSelectedHighlightPolling(component)

    if (doc.__booklogSelectionCaptureBound) {
      return
    }

    doc.__booklogSelectionCaptureBound = true
    sync = function () {
      scheduleSelectedHighlightSync(component, contents, '')
    }

    doc.addEventListener('selectionchange', sync, false)
    doc.addEventListener('mouseup', sync, false)
    doc.addEventListener('pointerup', sync, false)
    doc.addEventListener('touchend', sync, false)
    doc.addEventListener('keyup', sync, false)
  }

  /**
   * EPUB iframe에 남은 선택 표시를 지웁니다.
   */
  function clearActiveReaderSelection() {
    var contentsWindow = getContentsWindow(activeSelectionContents)
    var selection = null

    if (!contentsWindow || typeof contentsWindow.getSelection !== 'function') {
      return
    }

    selection = contentsWindow.getSelection()

    if (selection && typeof selection.removeAllRanges === 'function') {
      selection.removeAllRanges()
    }
  }

  function getReaderFontSizeStorageKey() {
    var userKey = readerCacheKey ? String(readerCacheKey).split(':')[0] : 'default'

    return 'booklog:reader-font-size-percent:' + userKey
  }

  function getReaderSettingsStorageKey() {
    var userKey = readerCacheKey ? String(readerCacheKey).split(':')[0] : 'default'

    return 'booklog:reader-settings:' + userKey
  }

  function getDefaultReaderSettings() {
    return {
      theme: DEFAULT_READER_THEME,
      fontSizePercent: DEFAULT_FONT_SIZE_PERCENT,
      fontFamily: DEFAULT_READER_FONT_FAMILY,
      lineHeight: DEFAULT_READER_LINE_HEIGHT,
      pageMargin: DEFAULT_READER_PAGE_MARGIN,
    }
  }

  /**
   * 리더 글자 크기를 허용된 퍼센트 값으로 정리합니다.
   * @param {number | string} value 글자 크기 값
   * @returns {number} 허용된 글자 크기 퍼센트
   */
  function normalizeReaderFontSizePercent(value) {
    var parsed = parseInt(String(value || ''), 10)
    var index = 0

    if (!isFinite(parsed)) {
      return DEFAULT_FONT_SIZE_PERCENT
    }

    for (index = 0; index < FONT_SIZE_OPTIONS.length; index += 1) {
      if (FONT_SIZE_OPTIONS[index] === parsed) {
        return parsed
      }
    }

    return DEFAULT_FONT_SIZE_PERCENT
  }

  function normalizeReaderOption(value, options, fallback) {
    var normalizedValue = String(value || '').trim()
    var index = 0

    for (index = 0; index < options.length; index += 1) {
      if (options[index] === normalizedValue) {
        return normalizedValue
      }
    }

    return fallback
  }

  function normalizeReaderSettings(input) {
    var defaults = getDefaultReaderSettings()
    var source = input && typeof input === 'object' ? input : {}

    return {
      theme: normalizeReaderOption(source.theme, READER_THEME_OPTIONS, defaults.theme),
      fontSizePercent: normalizeReaderFontSizePercent(source.fontSizePercent),
      fontFamily: normalizeReaderOption(source.fontFamily, READER_FONT_FAMILY_OPTIONS, defaults.fontFamily),
      lineHeight: normalizeReaderOption(source.lineHeight, READER_LINE_HEIGHT_OPTIONS, defaults.lineHeight),
      pageMargin: normalizeReaderOption(source.pageMargin, READER_PAGE_MARGIN_OPTIONS, defaults.pageMargin),
    }
  }

  function readStoredReaderFontSizePercent() {
    try {
      return normalizeReaderFontSizePercent(window.localStorage.getItem(getReaderFontSizeStorageKey()))
    } catch (exception) {
      return DEFAULT_FONT_SIZE_PERCENT
    }
  }

  function storeReaderFontSizePercent(percent) {
    try {
      window.localStorage.setItem(getReaderFontSizeStorageKey(), String(percent))
    } catch (exception) {}
  }

  function readStoredReaderSettings() {
    var settings = getDefaultReaderSettings()
    var storedValue = ''
    var parsedValue = null

    try {
      storedValue = window.localStorage.getItem(getReaderSettingsStorageKey())
    } catch (exception) {
      storedValue = ''
    }

    if (storedValue) {
      try {
        parsedValue = JSON.parse(storedValue)
      } catch (exception) {
        parsedValue = null
      }
    }

    if (parsedValue && typeof parsedValue === 'object') {
      settings = normalizeReaderSettings(parsedValue)
    } else {
      settings.fontSizePercent = readStoredReaderFontSizePercent()
    }

    return settings
  }

  function storeReaderSettings(settings) {
    var normalizedSettings = normalizeReaderSettings(settings)

    storeReaderFontSizePercent(normalizedSettings.fontSizePercent)

    try {
      window.localStorage.setItem(getReaderSettingsStorageKey(), JSON.stringify(normalizedSettings))
    } catch (exception) {}
  }

  function clearReadAloudHighlight() {
    if (!activeReadAloudHighlight || !activeReadAloudHighlight.node || !activeReadAloudHighlight.className) {
      activeReadAloudHighlight = null
      return
    }

    try {
      activeReadAloudHighlight.node.classList.remove(activeReadAloudHighlight.className)
    } catch (exception) {}

    activeReadAloudHighlight = null
  }

  function deriveRenderedContentHref(contents, doc) {
    var candidates = [
      contents && contents.section && contents.section.href ? contents.section.href : '',
      contents && contents.href ? contents.href : '',
      doc && doc.documentElement ? doc.documentElement.getAttribute('data-booklog-href') : '',
    ]
    var index = 0
    var normalizedHref = ''

    for (index = 0; index < candidates.length; index += 1) {
      normalizedHref = normalizeHref(candidates[index])

      if (normalizedHref) {
        return normalizedHref
      }
    }

    return ''
  }

  function pruneRenderedContentEntries() {
    renderedContentEntries = renderedContentEntries.filter(function (entry) {
      var doc = entry && entry.document ? entry.document : null
      var win = doc && doc.defaultView ? doc.defaultView : null
      var frame = win && win.frameElement ? win.frameElement : null

      return !!doc && !!frame && frame.isConnected
    })
  }

  function upsertRenderedContentEntry(contents) {
    var doc = contents && contents.document ? contents.document : null
    var href = deriveRenderedContentHref(contents, doc)
    var existingIndex = -1

    if (!doc) {
      return
    }

    if (doc.documentElement && href) {
      doc.documentElement.setAttribute('data-booklog-href', href)
    }

    pruneRenderedContentEntries()
    existingIndex = renderedContentEntries.findIndex(function (entry) {
      return entry && entry.document === doc
    })

    if (existingIndex >= 0) {
      renderedContentEntries[existingIndex] = {
        href: href,
        document: doc,
        contents: contents,
      }
      return
    }

    renderedContentEntries.push({
      href: href,
      document: doc,
      contents: contents,
    })
  }

  function getRenderedContentEntryByHref(href) {
    var normalizedHref = normalizeHref(href)

    pruneRenderedContentEntries()

    return (
      renderedContentEntries.find(function (entry) {
        return entry && entry.href && entry.href === normalizedHref
      }) || null
    )
  }

  function getRenderedContentEntries() {
    pruneRenderedContentEntries()
    return renderedContentEntries.slice()
  }

  function parseHrefParts(value) {
    var href = String(value || '').trim()
    var hashIndex = -1

    if (!href) {
      return {
        href: '',
        bind: '',
        fragment: '',
      }
    }

    hashIndex = href.indexOf('#')

    return {
      href: href,
      bind: hashIndex >= 0 ? href.slice(0, hashIndex) : href,
      fragment: hashIndex >= 0 ? href.slice(hashIndex + 1) : '',
    }
  }

  function clearSpeechRestartTimer() {
    if (!speechRestartTimerId) {
      return
    }

    clearTimeout(speechRestartTimerId)
    speechRestartTimerId = null
  }

  function resetReadAloudState(component, options) {
    var keepMessage = !!(options && options.keepMessage)

    clearSpeechRestartTimer()
    clearReadAloudHighlight()
    speechQueue = []
    speechQueueIndex = 0
    speechCurrentUtterance = null
    speechCurrentComponent = component || speechCurrentComponent

    if (!component) {
      return
    }

    component.readAloudBusy = false
    component.readAloudPlaying = false

    if (!keepMessage) {
      component.readAloudMessage = ''
    }
  }

  function stopBrowserSpeech(component, options) {
    var shouldKeepMessage = !!(options && options.keepMessage)

    clearSpeechRestartTimer()
    speechActiveToken += 1

    if (speechSynthesisInstance) {
      try {
        speechSynthesisInstance.cancel()
      } catch (exception) {}
    }

    resetReadAloudState(component || speechCurrentComponent, {
      keepMessage: shouldKeepMessage,
    })
  }

  // AI 오디오북의 기기 음성 대체 구간도 speechSynthesis를 쓰므로, 페이지 이동 때는 로컬 오디오북만 멈춥니다.
  function stopLocalReadAloud(component) {
    if (window.booklogAudio && window.booklogAudio.isPlaying()) return
    stopBrowserSpeech(component, { keepMessage: true })
  }

  function stopSpeechPlayback(component, options) {
    if (window.booklogAudio) window.booklogAudio.stop()
    stopBrowserSpeech(component, options)
  }

  function getSpeechSynthesisInstance() {
    if (
      typeof window === 'undefined'
      || !window.speechSynthesis
      || typeof window.SpeechSynthesisUtterance === 'undefined'
    ) {
      return null
    }

    if (!speechSynthesisInstance) {
      speechSynthesisInstance = window.speechSynthesis
    }

    return speechSynthesisInstance
  }

  function isKoreanVoice(voice) {
    var lang = String(voice && voice.lang ? voice.lang : '').toLowerCase()
    var name = String(voice && voice.name ? voice.name : '').toLowerCase()

    return (
      lang.indexOf('ko') === 0 || name.indexOf('korean') >= 0 || name.indexOf('한국') >= 0 || name.indexOf('ko-kr') >= 0
    )
  }

  /**
   * 읽어주기에서 사용할 음성 목록을 동기화합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @returns {void}
   */
  function syncSpeechVoices(component) {
    var synth = getSpeechSynthesisInstance()
    var voices = []

    if (!component) {
      return
    }

    component.readAloudSupported = !!synth

    if (!synth) {
      component.readAloudVoices = []
      component.readAloudVoiceName = ''
      return
    }

    try {
      voices = synth.getVoices ? synth.getVoices() : []
    } catch (exception) {
      voices = []
    }

    speechVoices = voices.filter(isKoreanVoice)
    component.readAloudVoices = speechVoices.map(function (voice) {
      return {
        name: String(voice.name || ''),
        lang: String(voice.lang || ''),
        label: normalizeText(String(voice.name || '') + ' (' + String(voice.lang || '') + ')'),
        defaultVoice: !!voice.default,
      }
    })

    if (!component.readAloudVoices.length) {
      component.readAloudVoiceName = ''
      return
    }

    if (
      component.readAloudVoiceName
      && component.readAloudVoices.some(function (voice) {
        return voice.name === component.readAloudVoiceName
      })
    ) {
      return
    }

    component.readAloudVoiceName = component.readAloudVoices[0].name
  }

  function ensureReadAloudStyle(doc) {
    var styleElement = null

    if (!doc || !doc.head || doc.getElementById('booklog-read-aloud-style')) {
      return
    }

    styleElement = doc.createElement('style')
    styleElement.id = 'booklog-read-aloud-style'
    styleElement.textContent =
      '.booklog-read-aloud-active,.booklog-listen-active{background:rgba(245,204,96,0.38)!important;border-radius:0.4rem;box-shadow:0 0 0 0.18rem rgba(245,204,96,0.16);transition:background-color 120ms ease;}'
    doc.head.appendChild(styleElement)
  }

  function findSelectedVoice(component) {
    var targetName = component && component.readAloudVoiceName ? String(component.readAloudVoiceName) : ''

    if (!speechVoices.length) {
      return null
    }

    if (targetName) {
      return (
        speechVoices.find(function (voice) {
          return String(voice.name || '') === targetName
        }) || null
      )
    }

    return speechVoices[0]
  }

  function collectReadableTextNodes(root) {
    var selector = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre'
    var nodes = []
    var matchedNodes = null
    var index = 0

    if (!root || !root.querySelectorAll) {
      return nodes
    }

    matchedNodes = root.querySelectorAll(selector)

    for (index = 0; index < matchedNodes.length; index += 1) {
      nodes.push(matchedNodes[index])
    }

    return nodes
  }

  function annotateReadableTextNodes(root) {
    var nodes = collectReadableTextNodes(root)

    nodes.forEach(function (node, index) {
      if (!node || !node.setAttribute) {
        return
      }

      node.setAttribute('data-booklog-read-aloud-index', String(index))
    })

    return nodes
  }

  function prepareRenderedReadAloudContents() {
    getRenderedContentEntries().forEach(function (entry) {
      var doc = entry && entry.document ? entry.document : null

      if (!doc) {
        return
      }

      annotateReadableTextNodes(doc.body || doc)
      ensureReadAloudStyle(doc)
    })
  }

  function prepareReadAloud(component) {
    var synth = getSpeechSynthesisInstance()

    syncSpeechVoices(component)

    if (synth && !speechVoiceSyncHandler) {
      speechVoiceSyncHandler = function () {
        syncSpeechVoices(activeComponent)
      }

      synth.addEventListener('voiceschanged', speechVoiceSyncHandler)
    }

    if (readAloudPrepared) {
      return
    }

    readAloudPrepared = true
    prepareRenderedReadAloudContents()
  }

  function findHighlightTarget(node) {
    var highlightSelector = 'p, li, blockquote'
    var currentNode = node

    if (!currentNode || currentNode.nodeType !== 1) {
      return null
    }

    if (typeof currentNode.matches === 'function' && currentNode.matches(highlightSelector)) {
      return currentNode
    }

    if (typeof currentNode.closest === 'function') {
      return currentNode.closest(highlightSelector) || currentNode
    }

    while (currentNode && currentNode.nodeType === 1) {
      if (typeof currentNode.matches === 'function' && currentNode.matches(highlightSelector)) {
        return currentNode
      }

      currentNode = currentNode.parentElement
    }

    return node
  }

  // 서버 AI 낭독 텍스트와 같은 기준으로 각주 번호 링크만 빼고 읽습니다.
  var NOTE_REFERENCE_TEXT = /^[[(]?\d{1,3}[\])]?$|^[*†‡]$/

  function removeNoteReferences(root) {
    Array.prototype.forEach.call(root.querySelectorAll('a[href*="#"], a[data-booklog-note-href]'), function (link) {
      if (NOTE_REFERENCE_TEXT.test(String(link.textContent || '').trim())) link.remove()
    })
    return root
  }

  function getReadableText(node) {
    return normalizeText(removeNoteReferences(node.cloneNode(true)).textContent)
  }

  var NOTE_BLOCK_SELECTOR = 'aside, li, p, dd, dt, div, section, blockquote, td'
  var NOTE_TEXT_MAX_LENGTH = 4000
  var noteDocumentRequests = {}

  function getEpubType(element) {
    return String(
      (element.getAttributeNS && element.getAttributeNS('http://www.idpf.org/2007/ops', 'type'))
        || element.getAttribute('epub:type')
        || element.getAttribute('role')
        || ''
    )
  }

  function resolveSectionHref(baseHref, relativeHref) {
    try {
      return decodeURIComponent(new URL(relativeHref, 'https://epub.invalid/' + baseHref).pathname.slice(1))
    } catch (exception) {
      return relativeHref
    }
  }

  // 본문에서 뒤쪽 주석으로 가는 링크만 팝업으로 열고, 주석에서 본문으로 돌아가는 링크는 그대로 이동시킵니다.
  function resolveNoteTarget(contents, link) {
    var href = String(link.getAttribute('data-booklog-note-href') || link.getAttribute('href') || '').trim()
    var hashIndex = href.indexOf('#')
    var type = getEpubType(link)
    var currentSection = null
    var targetSection = null
    var id = ''

    if (hashIndex < 0 || /^[a-z][a-z0-9+.-]*:/i.test(href) || /\bbacklink\b/.test(type)) return null
    if (!/\bnoteref\b/.test(type) && !NOTE_REFERENCE_TEXT.test(String(link.textContent || '').trim())) return null
    if (!bookInstance || !bookInstance.spine) return null

    currentSection = bookInstance.spine.get(contents.sectionIndex)
    if (!currentSection) return null

    targetSection =
      hashIndex > 0
        ? bookInstance.spine.get(resolveSectionHref(currentSection.href, href.slice(0, hashIndex)))
        : currentSection
    if (!targetSection || targetSection.index < currentSection.index) return null

    try {
      id = decodeURIComponent(href.slice(hashIndex + 1))
    } catch (exception) {
      id = href.slice(hashIndex + 1)
    }

    return id ? { section: targetSection, id: id, sameSection: targetSection === currentSection } : null
  }

  function loadNoteDocument(section) {
    if (!noteDocumentRequests[section.href]) {
      noteDocumentRequests[section.href] = bookInstance.load(section.url).catch(function (exception) {
        delete noteDocumentRequests[section.href]
        throw exception
      })
    }

    return noteDocumentRequests[section.href]
  }

  function findNoteBlock(doc, id) {
    var target = doc.getElementById(id)

    if (!target) {
      try {
        target = doc.querySelector('[name="' + window.CSS.escape(id) + '"]')
      } catch (exception) {
        target = null
      }
    }

    if (!target || /^h[1-6]$/i.test(target.tagName)) return null
    return target.matches(NOTE_BLOCK_SELECTOR) ? target : target.closest(NOTE_BLOCK_SELECTOR)
  }

  var SUPERSCRIPT_CHARS = {
    '0': '⁰',
    '1': '¹',
    '2': '²',
    '3': '³',
    '4': '⁴',
    '5': '⁵',
    '6': '⁶',
    '7': '⁷',
    '8': '⁸',
    '9': '⁹',
    '-': '⁻',
    '+': '⁺',
  }

  // 텍스트로만 보여 주므로 10<sup>9</sup> 같은 지수가 109로 붙지 않게 위첨자 문자로 바꿉니다.
  function convertSuperscriptNumbers(root) {
    Array.prototype.forEach.call(root.querySelectorAll('sup'), function (sup) {
      var text = String(sup.textContent || '').trim()

      if (/^[-+0-9]+$/.test(text) && !sup.querySelector('a') && !sup.closest('a')) {
        sup.textContent = text.replace(/./g, function (character) {
          return SUPERSCRIPT_CHARS[character]
        })
      }
    })
    return root
  }

  function readNoteText(sourceBlock, label) {
    var block = convertSuperscriptNumbers(sourceBlock.cloneNode(true))
    var parts = Array.prototype.map
      .call(block.querySelectorAll('p, li, dd'), function (node) {
        return normalizeText(node.textContent)
      })
      .filter(Boolean)
    var text = parts.length ? parts.join('\n\n') : normalizeText(block.textContent)

    if (label && text.indexOf(label) === 0 && !/\d/.test(text.charAt(label.length))) {
      text = text.slice(label.length).replace(/^[\s.]+/, '')
    }

    return text
  }

  function openNoteReference(component, contents, target, label) {
    var request = target.sameSection ? Promise.resolve(getContentsDocument(contents)) : loadNoteDocument(target.section)

    request
      .then(function (doc) {
        var block = doc ? findNoteBlock(doc, target.id) : null
        var text = block ? readNoteText(block, label) : ''

        if (!text || text.length > NOTE_TEXT_MAX_LENGTH) {
          console.debug('page/books/[bookId]/read:note-fallback', {
            href: target.section.href,
            id: target.id,
            length: text.length,
          })
          prepareManualNavigation()
          return displayAt(target.section.href + '#' + target.id)
        }

        component.noteLabel = label.replace(/^[[(]+|[\])]+$/g, '')
        component.noteText = text
        component.noteOpen = true
        component.controlsVisible = false
        // 탭한 뒤 포커스가 본문 iframe에 남아 Esc가 닿지 않으므로, x-show가 시트를 그린 다음 프레임에 닫기 버튼으로 옮깁니다.
        window.Alpine.nextTick(function () {
          window.requestAnimationFrame(function () {
            var closeButton = document.querySelector('#reader-note-sheet button')

            if (closeButton) closeButton.focus()
          })
        })
      })
      .catch(function (exception) {
        console.warn('page/books/[bookId]/read:note-open-failed', {
          href: target.section.href,
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
  }

  function openNoteFromLink(component, contents, link) {
    var target = resolveNoteTarget(contents, link)

    link.blur()

    if (target) {
      openNoteReference(component, contents, target, String(link.textContent || '').trim())
    }
  }

  // WebKit은 스크립트가 막힌 본문 iframe에 붙인 클릭 처리기를 실행하지 않아, 탭으로 주석 번호에 간 포커스를 확인해 엽니다.
  function pollNoteReferenceFocus(component) {
    getRenderedContentEntries().forEach(function (entry) {
      var doc = getContentsDocument(entry && entry.contents ? entry.contents : null)
      var link = doc ? doc.activeElement : null

      if (link && typeof link.matches === 'function' && link.matches('a[data-booklog-note-href]')) {
        openNoteFromLink(component, entry.contents, link)
      }
    })
  }

  // 주석 번호의 href를 떼어 두어야 WebKit에서 iframe이 주석 파일 주소로 넘어가지 않습니다.
  function bindNoteReferencePopup(component, contents) {
    var doc = getContentsDocument(contents)

    if (!doc || doc.__booklogNoteReferenceBound) {
      return
    }

    doc.__booklogNoteReferenceBound = true
    Array.prototype.forEach.call(doc.querySelectorAll('a[href*="#"]'), function (link) {
      if (!resolveNoteTarget(contents, link)) return

      link.setAttribute('data-booklog-note-href', link.getAttribute('href'))
      link.removeAttribute('href')
      link.setAttribute('tabindex', '0')
      link.style.cursor = 'pointer'
      link.onclick = null
    })
    doc.addEventListener(
      'click',
      function (event) {
        var link = event.target && event.target.closest ? event.target.closest('a[data-booklog-note-href]') : null

        if (!link) {
          return
        }

        event.preventDefault()
        event.stopPropagation()
        openNoteFromLink(component, contents, link)
      },
      true
    )
  }

  function buildSpeechQueueFromSection(section, currentCfi) {
    var href = normalizeHref(section && section.href ? section.href : section && section.url ? section.url : '')
    var doc = section && section.document ? section.document : null
    var nodes = collectReadableTextNodes(doc && doc.body ? doc.body : doc)
    var queue = []
    var startIndex = -1

    nodes.forEach(function (node, index) {
      var text = node ? getReadableText(node) : ''
      var cfi = ''

      if (!text) {
        return
      }

      if (section && typeof section.cfiFromElement === 'function') {
        try {
          cfi = String(section.cfiFromElement(node) || '')
        } catch (exception) {
          cfi = ''
        }
      }

      // 현재 위치가 문단 안에 있으면 해당 문단부터 읽습니다.
      if (currentCfi && cfi && compareCfi(cfi, currentCfi) <= 0) {
        startIndex = queue.length
      }

      queue.push({
        text: text,
        cfi: cfi,
        href: href,
        sourceIndex: index,
      })
    })

    if (!queue.length) {
      return []
    }

    if (startIndex >= 0) {
      queue[startIndex].visibleOffset = findVisibleTextOffset(doc, nodes[queue[startIndex].sourceIndex], currentCfi)
      return queue.slice(startIndex)
    }

    return queue
  }

  // 화면 첫 줄이 문단 중간이면, 그 문단에서 화면 앞쪽(이전 페이지)에 있는 글자 수를 구합니다.
  function findVisibleTextOffset(doc, node, currentCfi) {
    if (!doc || !node || !currentCfi || !window.ePub || !window.ePub.CFI) return 0
    try {
      var start = new window.ePub.CFI(currentCfi).toRange(doc)
      if (!start || !node.contains(start.startContainer)) return 0
      var before = doc.createRange()
      before.setStart(node, 0)
      before.setEnd(start.startContainer, start.startOffset)
      return normalizeText(removeNoteReferences(before.cloneContents()).textContent).length
    } catch (exception) {
      return 0
    }
  }

  // 화면 첫 줄이 문장 중간이면 그 문장은 건너뛰고, 화면 안에서 처음 시작하는 문장의 위치를 돌려줍니다.
  function findVisibleSentenceStart(text, offset) {
    if (!(offset > 0)) return 0
    if (/[.?!…]["'”’)\]]*\s*$/.test(text.slice(0, offset))) return offset
    var boundary = /[.?!…]["'”’)\]]*\s+/g
    boundary.lastIndex = offset
    var found = boundary.exec(text)
    return found ? found.index + found[0].length : -1
  }

  function getNodeScreenBox(node) {
    var container = renditionInstance && renditionInstance.manager ? renditionInstance.manager.container : null
    var win = node && node.ownerDocument ? node.ownerDocument.defaultView : null
    var frame = win ? win.frameElement : null
    if (!container || !frame || !node.isConnected) return null
    var bounds = container.getBoundingClientRect()
    var frameTop = frame.getBoundingClientRect().top
    var rect = node.getBoundingClientRect()
    return { top: frameTop + rect.top, bottom: frameTop + rect.bottom, viewTop: bounds.top, viewBottom: bounds.bottom }
  }

  function isNodeOnScreen(node) {
    var box = getNodeScreenBox(node)
    return !!box && box.bottom > box.viewTop && box.top < box.viewBottom
  }

  // 진단을 켠 경우에만 기록하고, 꺼져 있으면 확인 한 번으로 끝납니다.
  function traceReader(event, details, options) {
    var diagnostics = window.booklogReaderDiagnostics

    if (diagnostics && diagnostics.isEnabled()) {
      diagnostics.record(event, details, options)
    }
  }

  function isReaderTraceOn() {
    var diagnostics = window.booklogReaderDiagnostics

    return !!(diagnostics && diagnostics.isEnabled())
  }

  // 코드가 바꾼 스크롤 위치가 다음 프레임에도 남아 있는지 기록합니다. iOS는 관성 스크롤·바운스 중에 이 값을 덮어씁니다.
  function traceScrollWrite(kind, container, before, details) {
    if (!container || !isReaderTraceOn()) {
      return
    }

    var written = container.scrollTop

    window.requestAnimationFrame(function () {
      var next = container.scrollTop

      traceReader(
        'scroll-write',
        Object.assign(
          {
            kind: kind,
            before: Math.round(before),
            written: Math.round(written),
            next: Math.round(next),
            reverted: Math.abs(written - before) > 2 && Math.abs(next - before) < Math.abs(next - written),
          },
          details || {}
        )
      )
    })
  }

  var lastEdgeSkipTraceAt = 0

  function traceEdgeSkip(target, direction, reasons) {
    if (!isReaderTraceOn() || getDistanceToEdge(target, direction) > 1 || Date.now() - lastEdgeSkipTraceAt < 500) {
      return
    }

    lastEdgeSkipTraceAt = Date.now()
    traceReader('edge-skip', Object.assign({ direction: direction }, reasons))
  }

  function readerDiagnosticState(full) {
    var component = activeComponent
    var manager = renditionInstance && renditionInstance.manager ? renditionInstance.manager : null
    var container = manager ? manager.container : null
    var location = currentLocation && currentLocation.start ? currentLocation.start : null
    var queue = manager && manager.q ? manager.q : null

    if (!full) {
      return {
        progress: component ? component.currentProgressPercent : '',
        scrollTop: container ? Math.round(container.scrollTop) : -1,
        scrollHeight: container ? container.scrollHeight : -1,
        queue: queue ? (queue.running ? 1 : 0) + queue.length() : -1,
      }
    }

    return {
      loading: !!(component && component.loading),
      ready: !!(component && component.bookReady),
      progress: component ? component.currentProgressPercent : '',
      locations: component ? component.progressLocationsStatus : '',
      restoring: isRestoringPosition,
      displaying: !!(renditionInstance && renditionInstance.displaying),
      queue: queue ? (queue.running ? 1 : 0) + queue.length() : -1,
      scrollTop: container ? Math.round(container.scrollTop) : -1,
      scrollHeight: container ? container.scrollHeight : -1,
      clientHeight: container ? container.clientHeight : -1,
      at: location
        ? { index: location.index, href: String(location.href || ''), cfi: String(location.cfi || '').slice(0, 80) }
        : null,
      views:
        manager && manager.views
          ? manager.views.all().map(function (view) {
              var element = view.element
              return [
                view.section ? view.section.index : -1,
                element ? element.offsetHeight : 0,
                view.displayed ? 1 : 0,
                element && element.style.visibility === 'hidden' ? 1 : 0,
                element ? Math.round(element.getBoundingClientRect().top - container.getBoundingClientRect().top) : 0,
              ]
            })
          : [],
    }
  }

  function markUserScroll() {
    lastUserScrollAt = Date.now()
  }

  function handleReaderKeyDown(event) {
    if (event.defaultPrevented) return

    var target = event.target
    if (
      event.key === ' '
      && activeComponent
      && activeComponent.cloudAudioSession
      && window.booklogAudio
      && !event.isComposing
      && !event.altKey
      && !event.ctrlKey
      && !event.metaKey
      && !event.shiftKey
      && !(
        target
        && (target.isContentEditable
          || (target.closest && target.closest('input, textarea, select, button, a[href], summary, [role="button"]')))
      )
      && (event.repeat || window.booklogAudio.toggle())
    ) {
      event.preventDefault()
      return
    }

    if (SCROLL_KEYS.indexOf(event.key) >= 0) markUserScroll()
  }

  function markProgrammaticScroll() {
    programmaticScrollUntil = Date.now() + PROGRAMMATIC_SCROLL_MS
  }

  // 따라가기 이동·위치 복원·챕터 이어 붙이기가 만든 스크롤은 사용자 스크롤로 세지 않습니다.
  function handleReaderScroll() {
    var component = activeComponent
    if (
      Date.now() < programmaticScrollUntil
      || isAutoPagingSettling()
      || isRestoringPosition
      || (component && component.loading)
    ) {
      return
    }
    markUserScroll()
  }

  // WebKit은 스크립트가 막힌 본문 iframe에 붙인 입력 처리기를 실행하지 않아, 바깥 스크롤 영역의 scroll 이벤트로도 감지합니다.
  function bindUserScrollTracking(target) {
    if (!target || target.__booklogUserScrollBound) return
    target.__booklogUserScrollBound = true
    target.addEventListener('touchmove', markUserScroll, { passive: true })
    target.addEventListener('wheel', markUserScroll, { passive: true })
    if (target !== document) target.addEventListener('wheel', handleEdgeWheel, { passive: true })
    target.addEventListener('keydown', handleReaderKeyDown)
    if (target === document) target.addEventListener('scroll', handleReaderScroll, { capture: true, passive: true })
  }

  function isFollowPaused() {
    return Date.now() - lastUserScrollAt < FOLLOW_PAUSE_AFTER_SCROLL_MS
  }

  function resumeFollowNow() {
    lastUserScrollAt = 0
  }

  // 스크롤이 멈춘 뒤에는 듣는 문단이 아직 화면에 걸쳐 있을 때만 다시 맞추고, 멀리 벗어났으면 그 자리에 둡니다.
  // 일시 정지 중에는 혼자 읽는 화면을 옮기지 않고, 다시 들을 때 맞춥니다. 조각 경계의 짧은 pause는 1초 틱에 거의 걸리지 않습니다.
  function revealDeferredFollow(holder, targetTopRatio) {
    var component = activeComponent
    var listening = !!component && !!(component.cloudAudioActive || component.readAloudPlaying)

    if (!holder || !holder.deferred || !holder.node || !listening || isFollowPaused()) return
    holder.deferred = false
    revealFollowedNode(holder.node, isNodeOnScreen(holder.node), targetTopRatio)
  }

  // 읽는 문단을 보고 있던 사용자만 따라 옮기고, 이미 잘 보이는 문단이면 화면을 움직이지 않습니다.
  // 문단 첫 줄이 화면 위로 지나갔거나 아래쪽 미니 플레이어 근처까지 내려왔을 때만 옮깁니다.
  function revealFollowedNode(node, watching, targetTopRatio) {
    var box = getNodeScreenBox(node)
    var scroller = resolveAutoPagingTarget()
    var viewHeight = 0
    var targetTop = 0

    if (!watching || !box || !scroller || typeof scroller.scrollBy !== 'function') return
    if (box.top >= box.viewTop && box.top <= box.viewBottom - FOLLOW_BOTTOM_MARGIN_PX) return

    viewHeight = box.viewBottom - box.viewTop
    targetTop =
      typeof targetTopRatio === 'number'
        ? box.viewTop + viewHeight * targetTopRatio
        : box.viewTop + Math.max(0, (viewHeight - (box.bottom - box.top)) / 2)
    // 본문은 챕터 iframe 안에 있어 WebKit이 문단의 scrollIntoView를 바깥 스크롤 영역에서 맞추지 않으므로, 바깥 영역을 직접 옮깁니다.
    markProgrammaticScroll()
    traceReader('follow-scroll', { delta: Math.round(box.top - targetTop), ratio: targetTopRatio || 0 })
    scroller.scrollBy({ top: Math.round(box.top - targetTop), behavior: 'smooth' })
  }

  function activateReadAloudHighlight(queueItem) {
    var entries = []
    var entry = null
    var doc = null
    var nodes = null
    var node = null
    var entryIndex = 0
    var className = 'booklog-read-aloud-active'
    var previous = activeReadAloudHighlight ? activeReadAloudHighlight.node : null
    var paused = isFollowPaused()
    var watching = !paused && (!previous || isNodeOnScreen(previous))

    clearReadAloudHighlight()

    if (!queueItem) {
      return
    }

    entry = getRenderedContentEntryByHref(queueItem.href)

    if (entry) {
      entries.push(entry)
    }

    getRenderedContentEntries().forEach(function (candidateEntry) {
      if (candidateEntry && candidateEntry !== entry) {
        entries.push(candidateEntry)
      }
    })

    for (entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
      doc = entries[entryIndex] && entries[entryIndex].document ? entries[entryIndex].document : null

      if (!doc) {
        continue
      }

      nodes = collectReadableTextNodes(doc.body || doc)

      if (typeof queueItem.sourceIndex === 'number' && queueItem.sourceIndex >= 0) {
        node = nodes[queueItem.sourceIndex] || null
      }

      if (!node && typeof queueItem.sourceIndex === 'number' && doc.querySelector) {
        node = doc.querySelector('[data-booklog-read-aloud-index="' + String(queueItem.sourceIndex) + '"]')
      }

      if (node && queueItem.text && getReadableText(node) !== queueItem.text) {
        node = null
      }

      if (!node && queueItem.text) {
        node =
          nodes.find(function (candidate) {
            return !!candidate && getReadableText(candidate) === queueItem.text
          }) || null
      }

      if (node) {
        break
      }
    }

    if (!node || !node.classList) {
      return
    }

    node = findHighlightTarget(node)

    if (!node || !node.classList) {
      return
    }

    node.classList.add(className)
    activeReadAloudHighlight = {
      node: node,
      className: className,
      deferred: paused,
    }

    revealFollowedNode(node, watching)
  }

  /**
   * 현재 챕터에서 읽어줄 문단 큐를 만듭니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @returns {Promise<Array<{text:string,cfi:string}>>} 읽을 문단 큐
   */
  function buildReadAloudQueue(component) {
    var progress = getCurrentProgressPayload(component)
    var href = normalizeHref(progress.href)
    var cfi = progress.locator
    var section = null

    if (!bookInstance || typeof bookInstance.section !== 'function') {
      return Promise.reject(new Error('리더가 아직 준비되지 않았습니다.'))
    }

    if (!href) {
      return Promise.reject(new Error('현재 챕터 위치를 찾지 못했습니다.'))
    }

    try {
      section = bookInstance.section(href)
    } catch (exception) {
      section = null
    }

    if (!section || typeof section.load !== 'function') {
      return Promise.reject(new Error('현재 챕터를 읽어오지 못했습니다.'))
    }

    return Promise.resolve(section.load(bookInstance.load.bind(bookInstance)))
      .then(function () {
        var queue = buildSpeechQueueFromSection(section, cfi)

        if (!queue.length) {
          throw new Error('현재 챕터에서 읽을 문단을 찾지 못했습니다.')
        }

        return queue
      })
      .finally(function () {
        try {
          section.unload()
        } catch (exception) {}
      })
  }

  // Chrome 온라인 음성은 긴 발화를 15초쯤에서 끝 신호 없이 끊어, 문장 단위로 최대 180자씩 나눠 읽습니다.
  function splitReadAloudText(text) {
    var pieces = []
    var rest = normalizeText(text)
    var cut = 0

    while (rest.length > 180) {
      cut = Math.max(rest.lastIndexOf('. ', 180), rest.lastIndexOf('? ', 180), rest.lastIndexOf('! ', 180))
      if (cut < 40) cut = rest.lastIndexOf(' ', 180)
      if (cut < 1) cut = 180
      pieces.push(rest.slice(0, cut + 1).trim())
      rest = rest.slice(cut + 1).trim()
    }

    if (rest) pieces.push(rest)

    return pieces
  }

  function speakQueueItem(component, token, pieceIndex) {
    var synth = getSpeechSynthesisInstance()
    var queueItem = speechQueue[speechQueueIndex]
    var voice = findSelectedVoice(component)
    var rate = Number(component && component.readAloudRate ? component.readAloudRate : 1)
    var pieces = queueItem ? splitReadAloudText(queueItem.text) : []
    var currentPiece = pieceIndex || 0

    if (!component || !synth) {
      return
    }

    if (token !== speechActiveToken) {
      return
    }

    if (!queueItem) {
      clearReadAloudHighlight()
      component.readAloudBusy = false
      component.readAloudPlaying = false
      component.readAloudMessage = '현재 챕터 읽기가 끝났습니다.'
      return
    }

    if (!pieces.length) {
      speechQueueIndex += 1
      speakQueueItem(component, token)
      return
    }

    speechCurrentUtterance = new window.SpeechSynthesisUtterance(pieces[currentPiece])
    speechCurrentUtterance.lang = voice && voice.lang ? String(voice.lang) : 'ko-KR'
    speechCurrentUtterance.rate = isFinite(rate) ? Math.max(0.8, Math.min(1.6, rate)) : 1

    if (voice) {
      speechCurrentUtterance.voice = voice
    }

    speechCurrentUtterance.onstart = function () {
      if (token !== speechActiveToken) {
        return
      }

      speechCurrentComponent = component
      component.readAloudBusy = false
      component.readAloudPlaying = true
      if (currentPiece === 0) activateReadAloudHighlight(queueItem)
      component.readAloudMessage = '현재 챕터를 읽는 중입니다.'
    }

    speechCurrentUtterance.onend = function () {
      var nextPiece = currentPiece + 1

      if (token !== speechActiveToken) {
        return
      }

      speechCurrentUtterance = null

      if (nextPiece >= pieces.length) {
        speechQueueIndex += 1
        nextPiece = 0
      }

      clearSpeechRestartTimer()
      speechRestartTimerId = setTimeout(function () {
        speakQueueItem(component, token, nextPiece)
      }, 40)
    }

    speechCurrentUtterance.onerror = function (event) {
      if (token !== speechActiveToken) {
        return
      }

      console.error('page/books/[bookId]/read:read-aloud:failed', {
        message: event && event.error ? String(event.error) : 'speech error',
      })
      stopSpeechPlayback(component, { keepMessage: true })
      component.readAloudMessage = '책 듣기 재생에 실패했습니다.'
    }

    synth.speak(speechCurrentUtterance)
  }

  function registerTocItems(items) {
    ;(items || []).forEach(function (item) {
      var href = normalizeHref(item && item.href ? item.href : '')
      var label = normalizeText(item && item.label ? item.label : '')

      if (href && label) {
        tocLabelByHref[href] = label
      }

      if (item && item.subitems && item.subitems.length) {
        registerTocItems(item.subitems)
      }
    })
  }

  function getChapterLabelForSection(section) {
    var candidates = [section && section.href ? section.href : '', section && section.url ? section.url : '']
    var i = 0
    var href = ''
    var normalizedHref = ''

    for (i = 0; i < candidates.length; i += 1) {
      href = String(candidates[i] || '').trim()
      normalizedHref = normalizeHref(href)

      if (normalizedHref && tocLabelByHref[normalizedHref]) {
        return tocLabelByHref[normalizedHref]
      }
    }

    return ''
  }

  function getChapterLabelForHref(href) {
    var normalizedHref = normalizeHref(href)

    if (normalizedHref && tocLabelByHref[normalizedHref]) {
      return tocLabelByHref[normalizedHref]
    }

    return ''
  }

  function buildTocTree(items, depth, parentKey) {
    var currentDepth = typeof depth === 'number' ? depth : 1
    var keyPrefix = parentKey ? parentKey + '.' : ''

    return (items || []).map(function (item, index) {
      var hrefParts = parseHrefParts(item && item.href ? item.href : '')
      var itemId = item && item.id ? String(item.id) : ''
      var itemHref = hrefParts.href
      // epub.js는 id가 없는 목차에 href를 id로 넣어 같은 파일을 가리키는 항목끼리 겹치므로, 목차 안 위치로 구분합니다.
      var key = keyPrefix + index

      return {
        id: itemId,
        key: key,
        href: itemHref,
        bind: hrefParts.bind,
        fragment: hrefParts.fragment,
        cfi: '',
        label: normalizeText(item && item.label ? item.label : '') || '제목 없음',
        subitems:
          currentDepth < 2 ? buildTocTree(item && item.subitems ? item.subitems : [], currentDepth + 1, key) : [],
      }
    })
  }

  function flattenTocItems(items, collector) {
    ;(items || []).forEach(function (item) {
      collector.push(item)

      if (item && item.subitems && item.subitems.length) {
        flattenTocItems(item.subitems, collector)
      }
    })
  }

  function compareCfi(left, right) {
    if (!left || !right || !window.ePub || !window.ePub.CFI) {
      return 0
    }

    try {
      return new window.ePub.CFI().compare(String(left), String(right))
    } catch (exception) {
      return 0
    }
  }

  function findActiveTocItem(location, items) {
    var start = location && location.start ? location.start : null
    var currentHref = start && start.href ? String(start.href) : ''
    var currentUrl = start && start.url ? String(start.url) : ''
    var currentBind = normalizeHref(currentHref || currentUrl)
    var currentCfi = start && start.cfi ? String(start.cfi) : ''
    var flatItems = []
    var candidates = []
    var bestItem = null

    flattenTocItems(items, flatItems)
    candidates = flatItems.filter(function (item) {
      return item && item.bind && item.bind === currentBind
    })

    candidates.forEach(function (item) {
      if (!item || !item.cfi || !currentCfi) {
        return
      }

      if (compareCfi(item.cfi, currentCfi) <= 0 && (!bestItem || compareCfi(item.cfi, bestItem.cfi) >= 0)) {
        bestItem = item
      }
    })

    if (bestItem) {
      return bestItem
    }

    return candidates.length ? candidates[0] : null
  }

  function syncActiveTocState(component, location) {
    var activeItem = findActiveTocItem(location, component && component.tocItems ? component.tocItems : [])
    var start = location && location.start ? location.start : null
    var href = start && start.href ? String(start.href) : ''
    var url = start && start.url ? String(start.url) : ''

    component.activeTocKey = activeItem && activeItem.key ? String(activeItem.key) : ''
    component.activeTocHref = normalizeHref(href || url)

    if (activeItem && activeItem.label) {
      component.currentChapterLabel = String(activeItem.label)
      scrollActiveTocItemIntoView(component)
      return
    }

    component.currentChapterLabel = getChapterLabelForHref(href)
    scrollActiveTocItemIntoView(component)
  }

  /**
   * 현재 활성 목차가 패널 안에서 보이도록 스크롤합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @returns {void}
   */
  function scrollActiveTocItemIntoView(component) {
    var activeKey = component && component.activeTocKey ? String(component.activeTocKey) : ''

    if (!component || !component.tocOpen || !activeKey) {
      return
    }

    window.requestAnimationFrame(function () {
      var container = document.getElementById('reader-toc-scroll')
      var selector = '[data-toc-key="' + activeKey.replace(/"/g, '\\"') + '"]'
      var activeButton = container ? container.querySelector(selector) : null

      if (!container || !activeButton || typeof activeButton.scrollIntoView !== 'function') {
        return
      }

      activeButton.scrollIntoView({
        block: 'center',
        inline: 'nearest',
        behavior: 'smooth',
      })
    })
  }

  /**
   * 목차 항목의 실제 문서 위치 CFI를 미리 계산합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @returns {Promise<void>} 계산 완료 promise
   */
  function resolveTocItemCfis(component) {
    var flatItems = []
    var groupedItems = {}
    var bindKeys = []

    if (!bookInstance || typeof bookInstance.section !== 'function') {
      return Promise.resolve()
    }

    flattenTocItems(component && component.tocItems ? component.tocItems : [], flatItems)

    flatItems.forEach(function (item) {
      var bind = item && item.bind ? String(item.bind) : ''

      if (!bind) {
        return
      }

      if (!groupedItems[bind]) {
        groupedItems[bind] = []
        bindKeys.push(bind)
      }

      groupedItems[bind].push(item)
    })

    return Promise.all(
      bindKeys.map(function (bind) {
        var section = null
        var sectionItems = groupedItems[bind] || []

        try {
          section = bookInstance.section(bind)
        } catch (exception) {
          section = null
        }

        if (!section || typeof section.load !== 'function') {
          return Promise.resolve()
        }

        return Promise.resolve(section.load(bookInstance.load.bind(bookInstance)))
          .then(function () {
            var doc = section.document
            var fallbackElement = doc && doc.body ? doc.body : doc && doc.documentElement ? doc.documentElement : null

            sectionItems.forEach(function (item) {
              var targetElement = fallbackElement
              var fragment = item && item.fragment ? String(item.fragment) : ''

              if (doc && fragment) {
                targetElement =
                  doc.getElementById(fragment)
                  || doc.getElementById(decodeURIComponent(fragment))
                  || doc.querySelector('[name="' + fragment.replace(/"/g, '\\"') + '"]')
                  || fallbackElement
              }

              if (targetElement && typeof section.cfiFromElement === 'function') {
                try {
                  item.cfi = String(section.cfiFromElement(targetElement) || '')
                } catch (exception) {
                  item.cfi = ''
                }
              }
            })
          })
          .catch(function (exception) {
            console.warn('page/books/[bookId]/read:toc-cfi-skip', {
              href: bind,
              message: String(exception && exception.message ? exception.message : exception),
            })
          })
          .finally(function () {
            try {
              section.unload()
            } catch (exception) {}
          })
      })
    ).then(function () {
      if (currentLocation) {
        syncActiveTocState(component, currentLocation)
      }
    })
  }

  /**
   * 컴포넌트에 목차 상태를 반영합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @param {Array<any>} items epub.js 목차 목록
   * @returns {void}
   */
  function syncTocState(component, items) {
    var tocItems = buildTocTree(items, 1)

    tocCfisResolved = false
    tocCfisResolving = false
    tocCfisPromise = null
    component.tocItems = tocItems
    component.tocReady = true
    component.tocMessage = tocItems.length ? '' : '목차 정보가 없습니다.'
  }

  function prepareToc(component) {
    if (!component || tocCfisResolved) {
      return Promise.resolve()
    }

    if (tocCfisResolving) {
      return tocCfisPromise || Promise.resolve()
    }

    if (!component.tocItems || !component.tocItems.length) {
      return Promise.resolve()
    }

    tocCfisResolving = true

    tocCfisPromise = resolveTocItemCfis(component)
      .then(function () {
        tocCfisResolved = true
      })
      .finally(function () {
        tocCfisResolving = false
        tocCfisPromise = null
      })

    return tocCfisPromise
  }

  function getPageNumberFromLocation(location) {
    if (!location) {
      return ''
    }

    if (location.displayed && typeof location.displayed.page === 'number') {
      return String(location.displayed.page)
    }

    if (location.start && location.start.displayed && typeof location.start.displayed.page === 'number') {
      return String(location.start.displayed.page)
    }

    return ''
  }

  /**
   * 현재 locator를 읽기 진행률 퍼센트로 바꿉니다.
   * @param {string} locator 현재 위치 CFI
   * @returns {string} 0~100 정수 퍼센트 문자열
   */
  function getProgressPercentFromLocator(locator) {
    var progressPercent = ''
    var progressRatio = null

    if (!activeComponent || activeComponent.progressLocationsStatus !== 'ready') {
      return ''
    }

    try {
      if (
        locator
        && bookInstance
        && bookInstance.locations
        && typeof bookInstance.locations.percentageFromCfi === 'function'
      ) {
        progressRatio = bookInstance.locations.percentageFromCfi(locator)

        if (progressRatio === null || progressRatio === undefined || !isFinite(progressRatio)) {
          return ''
        }

        progressPercent = String(Math.max(0, Math.min(100, Math.round(progressRatio * 100))))
      }
    } catch (exception) {
      progressPercent = ''
    }

    return progressPercent
  }

  /**
   * 현재 위치 기준 진행률 표시값을 컴포넌트 상태에 반영합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @returns {void}
   */
  function syncCurrentProgressState(component) {
    var location = currentLocation && currentLocation.start ? currentLocation.start : null
    var locator = location && location.cfi ? String(location.cfi) : ''
    var progressPercent = getProgressPercentFromLocator(locator)
    var previousPercent = component.currentProgressPercent

    if (
      progressPercent !== previousPercent
      && (previousPercent === ''
        || progressPercent === ''
        || Math.abs(Number(progressPercent) - Number(previousPercent)) >= 3)
    ) {
      traceReader('progress-change', {
        from: previousPercent,
        to: progressPercent,
        href: location ? String(location.href || '') : '',
        index: location ? location.index : -1,
        cfi: locator.slice(0, 80),
      })
    }

    component.currentProgressPercent = progressPercent

    if (!component.progressJumpEditing) {
      component.progressJumpValue = progressPercent
    }
  }

  /**
   * 입력된 진행률 값을 0~100 범위 정수로 정리합니다.
   * @param {string} value 입력값
   * @returns {number | null} 이동 가능한 진행률 값
   */
  function parseProgressJumpValue(value) {
    var parsed = Number(value)

    if (!isFinite(parsed)) {
      return null
    }

    return Math.max(0, Math.min(100, Math.round(parsed)))
  }

  function updateCurrentLocation(component, location) {
    var target = autoPagingTarget || resolveAutoPagingTarget()

    markReadingSessionActivity(component)
    scheduleReadingAnchorCapture()
    currentLocation = location || null
    syncActiveTocState(component, currentLocation)

    if (target) {
      autoPagingTarget = target
      lastContainerScrollTop = target.scrollTop || 0
    }

    syncCurrentProgressState(component)
    scheduleFinishPromptIfNeeded(component)
  }

  /**
   * 완독 유도 팝업을 표시할 수 있는 상태인지 확인합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @returns {boolean} 표시 가능 여부
   */
  function canShowFinishPrompt(component) {
    return !!(
      component
      && !component.loading
      && !component.finishPromptDismissed
      && !component.finishPromptOpen
      && !component.finishingBook
      && !component.selectedHighlightOpen
      && !component.searchOpen
      && !component.tocOpen
      && !component.bookmarksOpen
      && !component.highlightOpen
      && !component.readAloudOpen
      && !component.positionConflictOpen
      && !finishPromptShown
      && !bookMarkedFinished
      && currentLocation
    )
  }

  /**
   * 현재 위치가 마지막 읽기 지점인지 확인합니다.
   * @returns {boolean} 마지막 지점 여부
   */
  function isAtBookEnd() {
    var spineItems = bookInstance && bookInstance.spine && bookInstance.spine.spineItems
    var end = currentLocation && (currentLocation.end || currentLocation.start)

    if (!spineItems || !spineItems.length || !end || end.index !== spineItems.length - 1) {
      return false
    }

    var target = autoPagingTarget || resolveAutoPagingTarget()
    return !!target && target.clientHeight > 0 && getDistanceToEdge(target, 'next') <= target.clientHeight / 2
  }

  /**
   * 마지막 지점이 잠시 유지되면 완독 유도 팝업을 표시합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @returns {void}
   */
  function scheduleFinishPromptIfNeeded(component) {
    if (!canShowFinishPrompt(component) || !isAtBookEnd()) {
      if (finishPromptTimerId) {
        window.clearTimeout(finishPromptTimerId)
        finishPromptTimerId = 0
      }
      return
    }

    if (finishPromptTimerId) {
      return
    }

    finishPromptTimerId = window.setTimeout(function () {
      finishPromptTimerId = 0

      if (!canShowFinishPrompt(component) || !isAtBookEnd()) {
        return
      }

      finishPromptShown = true
      component.finishPromptMessage = ''
      component.finishPromptOpen = true
    }, 2000)
  }

  function buildProgressKey(progress) {
    var locator = progress && progress.locator ? String(progress.locator) : ''
    var href = progress && progress.href ? String(progress.href) : ''
    var pageNumber = progress && progress.pageNumber ? String(progress.pageNumber) : ''

    return [locator, href, pageNumber].join('::')
  }

  // 줄이 시작하는 자리의 폭 없는 범위를 Chrome은 윗줄 끝으로 재므로, 그 자리 바로 뒤 글자로 줄 위치를 잽니다.
  function getRangeTop(range) {
    var node = range.startContainer
    var offset = range.startOffset

    if (range.collapsed && node.nodeType === 3 && offset < node.length) {
      var character = node.ownerDocument.createRange()

      character.setStart(node, offset)
      character.setEnd(node, offset + 1)

      var rect = character.getBoundingClientRect()

      if (rect.height) {
        return rect.top
      }
    }

    return range.getBoundingClientRect().top
  }

  function getCfiScreenTop(cfi) {
    var range = null
    var frame = null

    try {
      range = renditionInstance.getRange(cfi)
      frame = range ? range.startContainer.ownerDocument.defaultView.frameElement : null
    } catch (exception) {
      return null
    }

    return range && frame ? frame.getBoundingClientRect().top + getRangeTop(range) : null
  }

  /**
   * 화면 위쪽에서 보이는 첫 문자를 범위로 찾습니다.
   * @param {Document} doc EPUB 문서
   * @param {Text} node 본문 텍스트
   * @param {DOMRect} rect 글자 줄 위치
   * @param {number} visibleTop 화면 위쪽
   * @param {number} visibleBottom 화면 아래쪽
   * @returns {Range | null} 첫 글자 범위
   */
  function getVisibleTextRange(doc, node, rect, visibleTop, visibleBottom) {
    var x = rect.left + 1
    var y = Math.max(rect.top + 1, Math.min(visibleTop + 1, rect.bottom - 1))
    var start = 0
    var caret = null
    var range = doc.createRange()

    if (typeof doc.caretRangeFromPoint === 'function') {
      caret = doc.caretRangeFromPoint(x, y)
      start = caret && caret.startContainer === node ? caret.startOffset : 0
    } else if (typeof doc.caretPositionFromPoint === 'function') {
      caret = doc.caretPositionFromPoint(x, y)
      start = caret && caret.offsetNode === node ? caret.offset : 0
    }

    // Chrome은 줄 첫 자리를 물으면 윗줄 끝 위치를 돌려줄 때가 있어, 글자의 실제 위치로 화면 맨 위 줄인지 확인하며 넘깁니다.
    // 줄이 바뀌는 공백은 윗줄 끝에 붙어 다시 열 때 윗줄로 돌아가므로, epub.js처럼 공백 다음 글자를 고릅니다.
    for (var offset = start; offset < node.length; offset += 1) {
      if (/\s/.test(node.data.charAt(offset))) {
        continue
      }

      range.setStart(node, offset)
      range.setEnd(node, offset + 1)

      var characterRect = range.getBoundingClientRect()

      if (!characterRect.height) {
        continue
      }

      if (characterRect.top >= visibleBottom) {
        return null
      }

      if (characterRect.bottom > visibleTop) {
        range.collapse(true)
        return range
      }
    }

    return null
  }

  /**
   * epub.js 위치가 화면 위에 있으면 화면에서 처음 보이는 글자 위치를 찾습니다.
   * @param {string} locator epub.js가 계산한 시작 CFI
   * @returns {{ locator: string, href: string } | null} 바꿀 위치, 그대로 쓰면 null
   */
  function findVisibleTopPosition(locator) {
    var container = renditionInstance && renditionInstance.manager ? renditionInstance.manager.container : null
    var containerRect = null
    var startTop = null
    var views = []

    if (!container || !locator || String(locator).indexOf('epubcfi(') !== 0) {
      return null
    }

    containerRect = container.getBoundingClientRect()
    startTop = getCfiScreenTop(locator)

    // epub.js는 화면 맨 위 아래에서 시작하는 첫 단어를 고르므로 정상이면 위치가 화면 위로 올라가지 않습니다.
    // 화면 맨 위가 문단 마지막 줄에 걸리면 그런 단어가 없어 문단 첫 단어를, 그림 페이지면 그림 앞을 돌려주므로 그때만 바꿉니다.
    if (startTop !== null && startTop >= containerRect.top - VISIBLE_TOP_TOLERANCE_PX) {
      return null
    }

    views = renditionInstance.manager.views
      .all()
      .slice()
      .sort(function (left, right) {
        return left.element.getBoundingClientRect().top - right.element.getBoundingClientRect().top
      })

    for (var viewIndex = 0; viewIndex < views.length; viewIndex += 1) {
      var view = views[viewIndex]
      var frameRect = view.iframe ? view.iframe.getBoundingClientRect() : null
      var doc = view.contents && view.contents.document ? view.contents.document : null
      var walker = null
      var node = null
      var visibleTop = 0
      var visibleBottom = 0

      if (
        !frameRect
        || !doc
        || !doc.body
        || frameRect.bottom <= containerRect.top
        || frameRect.top >= containerRect.bottom
      ) {
        continue
      }

      visibleTop = containerRect.top - frameRect.top
      visibleBottom = containerRect.bottom - frameRect.top
      walker = doc.createTreeWalker(doc.body, 4)

      while ((node = walker.nextNode())) {
        var range = null
        var rect = null

        if (!String(node.textContent || '').trim()) {
          continue
        }

        range = doc.createRange()
        range.selectNodeContents(node)
        var rects = range.getClientRects()

        for (var rectIndex = 0; rectIndex < rects.length; rectIndex += 1) {
          rect = rects[rectIndex]

          if (rect.bottom <= visibleTop) {
            continue
          }

          if (rect.top >= visibleBottom) {
            return null
          }

          var visibleRange = getVisibleTextRange(doc, node, rect, visibleTop, visibleBottom)

          if (!visibleRange) {
            return null
          }

          try {
            return {
              locator: String(view.contents.cfiFromRange(visibleRange) || ''),
              href: String(view.section && view.section.href ? view.section.href : ''),
            }
          } catch (exception) {
            return null
          }
        }
      }
    }

    return null
  }

  function getCurrentProgressPayload(component) {
    var location = currentLocation && currentLocation.start ? currentLocation.start : null
    var locator = location && location.cfi ? String(location.cfi) : ''
    var href = location && location.href ? String(location.href) : ''
    var chapterLabel =
      component && component.currentChapterLabel ? String(component.currentChapterLabel) : getChapterLabelForHref(href)
    var pageNumber = getPageNumberFromLocation(currentLocation)
    var progressPercent = ''
    var visibleTop = null

    if (!locator && renditionInstance && typeof renditionInstance.currentLocation === 'function') {
      updateCurrentLocation(component, renditionInstance.currentLocation())
      location = currentLocation && currentLocation.start ? currentLocation.start : null
      locator = location && location.cfi ? String(location.cfi) : ''
      href = location && location.href ? String(location.href) : ''
      chapterLabel =
        component && component.currentChapterLabel
          ? String(component.currentChapterLabel)
          : getChapterLabelForHref(href)
      pageNumber = getPageNumberFromLocation(currentLocation)
    }

    visibleTop = findVisibleTopPosition(locator)

    if (visibleTop) {
      locator = visibleTop.locator
      href = visibleTop.href
      chapterLabel = getChapterLabelForHref(href) || chapterLabel
    }

    progressPercent = getProgressPercentFromLocator(locator)

    return {
      locator: locator,
      href: href,
      chapterLabel: chapterLabel,
      pageNumber: pageNumber,
      progressPercent: progressPercent,
    }
  }

  function requestSavedProgress() {
    var formData = new FormData()

    formData.set('bookId', bookId)

    return fetch('/api/books/load-progress', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin',
    })
      .then(function (response) {
        return response
          .json()
          .then(function (payload) {
            return {
              ok: response.ok,
              payload: payload || {},
            }
          })
          .catch(function () {
            return {
              ok: response.ok,
              payload: {},
            }
          })
      })
      .then(function (result) {
        if (!result.ok || result.payload.ok !== true) {
          throw new Error(
            String(
              result.payload && result.payload.message ? result.payload.message : '읽기 위치를 불러오지 못했습니다.'
            )
          )
        }

        return result.payload || {}
      })
  }

  function parseOptionalInteger(value) {
    var text = String(value || '').trim()
    var parsed = text ? Number(text) : NaN

    if (!text || !isFinite(parsed)) {
      return null
    }

    return Math.round(parsed)
  }

  function setFormValue(formData, name, value) {
    if (value === null || typeof value === 'undefined') {
      formData.set(name, '')
      return
    }

    formData.set(name, String(value))
  }

  function isDocumentVisible() {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  }

  function isListeningAloud(component) {
    if (!component) {
      return false
    }

    if (component.cloudAudioActive && !component.cloudAudioDeviceVoice) {
      return true
    }

    // 기기 음성은 화면이 잠기면 iOS가 끝났다는 신호 없이 멈출 수 있어, 화면이 켜져 있을 때만 듣는 시간으로 셉니다.
    return isDocumentVisible() && !!(component.cloudAudioActive || component.readAloudPlaying)
  }

  function shouldKeepScreenAwake(component) {
    return isDocumentVisible() && !!(component && (component.cloudAudioActive || component.readAloudPlaying))
  }

  function syncScreenWakeLock(component) {
    var wakeLock = window.navigator && window.navigator.wakeLock
    if (!wakeLock || typeof wakeLock.request !== 'function') return
    if (!shouldKeepScreenAwake(component)) {
      var held = screenWakeLock
      screenWakeLock = null
      if (held) held.release().catch(function () {})
      return
    }
    if (screenWakeLock || screenWakeLockPending) return
    screenWakeLockPending = true
    wakeLock
      .request('screen')
      .then(function (sentinel) {
        screenWakeLockPending = false
        if (!shouldKeepScreenAwake(component)) {
          sentinel.release().catch(function () {})
          return
        }
        screenWakeLock = sentinel
        sentinel.addEventListener('release', function () {
          if (screenWakeLock === sentinel) screenWakeLock = null
        })
      })
      .catch(function (exception) {
        screenWakeLockPending = false
        traceReader('wake-lock-rejected', { name: exception && exception.name })
      })
  }

  function bindScreenWakeLock(component) {
    var sync = function () {
      syncScreenWakeLock(component)
    }
    component.$watch('cloudAudioActive', sync)
    component.$watch('readAloudPlaying', sync)
    document.addEventListener('visibilitychange', sync)
  }

  function markReadingSessionActivity(component) {
    var nowMs = Date.now()
    // 집계가 듣는 상태를 지금 화면 기준으로 바꾸기 전에, 직전까지 쉬고 있었는지로 판단합니다.
    var resumedAfterBreak =
      !!readingSessionStartedAtMs
      && !readingSessionWasListening
      && nowMs - readingSessionLastActivityMs > READING_SESSION_IDLE_MS

    syncReadingSessionActiveSeconds()

    // 오래 쉬었다 돌아온 독서는 앞 기록에 이어 붙이지 않아야 날짜별 기록이 제 날에 남습니다.
    if (resumedAfterBreak) {
      restartReadingSession(component)
    }

    readingSessionLastActivityMs = nowMs
  }

  function syncReadingSessionActiveSeconds() {
    var nowMs = Date.now()
    var countedUntilMs = 0

    if (!readingSessionStartedAtMs || !readingSessionLastTickMs) {
      readingSessionLastTickMs = nowMs
      readingSessionWasVisible = isDocumentVisible()
      readingSessionWasListening = isListeningAloud(activeComponent)
      return
    }

    // 화면 전환 직전 상태로 지난 구간을 집계하고, 듣는 동안은 화면이 꺼져도 계속 독서로 셉니다.
    if (readingSessionWasListening) {
      countedUntilMs = nowMs
      readingSessionLastActivityMs = nowMs
    } else if (readingSessionWasVisible) {
      countedUntilMs = Math.min(nowMs, readingSessionLastActivityMs + READING_SESSION_IDLE_MS)
    }

    if (countedUntilMs > readingSessionLastTickMs) {
      readingSessionActiveSeconds += (countedUntilMs - readingSessionLastTickMs) / 1000
      readingSessionLastCountedMs = countedUntilMs
    }

    readingSessionLastTickMs = nowMs
    readingSessionWasVisible = isDocumentVisible()
    readingSessionWasListening = isListeningAloud(activeComponent)
  }

  function buildReadingSessionFormData(component) {
    var endProgress = null
    var startedAt = readingSessionStartedAtMs || 0
    var endedAtMs = 0
    var durationSeconds = 0
    var startProgressPercent = null
    var endProgressPercent = null
    var startPage = null
    var endPage = null
    var progressDelta = null
    var pageDelta = null
    var formData = null

    syncReadingSessionActiveSeconds()
    durationSeconds = Math.max(0, Math.round(readingSessionActiveSeconds))

    if (!startedAt || !readingSessionStartProgress || durationSeconds < 1) {
      return null
    }

    // 쉬는 동안 흐른 시간이 아니라 마지막으로 읽거나 들은 시각을 끝 시각으로 남깁니다.
    endedAtMs = Math.max(startedAt, readingSessionLastCountedMs)

    endProgress = getCurrentProgressPayload(component)
    startProgressPercent = parseOptionalInteger(readingSessionStartProgress.progressPercent)
    endProgressPercent = parseOptionalInteger(endProgress.progressPercent)
    startPage = parseOptionalInteger(readingSessionStartProgress.pageNumber)
    endPage = parseOptionalInteger(endProgress.pageNumber)

    if (startProgressPercent !== null && endProgressPercent !== null) {
      progressDelta = endProgressPercent - startProgressPercent
    }

    if (startPage !== null && endPage !== null) {
      pageDelta = endPage - startPage
    }

    formData = new FormData()
    formData.set('sessionId', readingSessionId)
    formData.set('bookId', bookId)
    formData.set('bookFileId', bookFileId)
    formData.set('startedAt', readingSessionStartedAtIso)
    formData.set('endedAt', new Date(endedAtMs).toISOString())
    formData.set('durationSeconds', String(durationSeconds))
    setFormValue(formData, 'startProgressPercent', startProgressPercent)
    setFormValue(formData, 'endProgressPercent', endProgressPercent)
    setFormValue(formData, 'progressDeltaPercent', progressDelta)
    setFormValue(formData, 'startPage', startPage)
    setFormValue(formData, 'endPage', endPage)
    setFormValue(formData, 'pageDelta', pageDelta)
    formData.set('startLocator', readingSessionStartProgress.locator || '')
    formData.set('endLocator', endProgress.locator || '')
    formData.set('startHref', readingSessionStartProgress.href || '')
    formData.set('endHref', endProgress.href || '')
    formData.set('startChapterLabel', readingSessionStartProgress.chapterLabel || '')
    formData.set('endChapterLabel', endProgress.chapterLabel || '')

    return {
      formData: formData,
      durationSeconds: durationSeconds,
    }
  }

  function requestSaveReadingSession(formData, options) {
    return fetch('/api/books/save-reading-session', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin',
      keepalive: !!(options && options.keepalive),
    })
      .then(function (response) {
        return response
          .json()
          .then(function (payload) {
            return {
              ok: response.ok,
              payload: payload || {},
            }
          })
          .catch(function () {
            return {
              ok: response.ok,
              payload: {},
            }
          })
      })
      .then(function (result) {
        if (!result.ok) {
          throw new Error(
            String(result.payload && result.payload.message ? result.payload.message : '독서 세션 저장에 실패했습니다.')
          )
        }

        if (result.payload && result.payload.id && formData.get('sessionId') === readingSessionId) {
          readingSessionId = String(result.payload.id || '')
        }

        return true
      })
  }

  function saveReadingSessionCheckpoint(component, options) {
    var payload = buildReadingSessionFormData(component)
    var finalSave = !!(options && options.final)

    if (readingSessionSaveInFlight) {
      if (finalSave) {
        return (activeReadingSessionRequest || Promise.resolve(false))
          .catch(function () {
            return false
          })
          .then(function () {
            return saveReadingSessionCheckpoint(component, options)
          })
      }

      return activeReadingSessionRequest || Promise.resolve(false)
    }

    if (!payload) {
      return Promise.resolve(false)
    }

    if (!finalSave && payload.durationSeconds <= lastReadingSessionSavedSeconds) {
      return Promise.resolve(false)
    }

    readingSessionSaveInFlight = true
    activeReadingSessionRequest = requestSaveReadingSession(payload.formData, options)
      .then(function (saved) {
        if (payload.formData.get('sessionId') === readingSessionId) {
          lastReadingSessionSavedSeconds = Math.max(lastReadingSessionSavedSeconds, payload.durationSeconds)
        }
        return saved
      })
      .finally(function () {
        readingSessionSaveInFlight = false
        activeReadingSessionRequest = null
      })

    return activeReadingSessionRequest
  }

  function waitForReadingSessionSave(component, options) {
    return new Promise(function (resolve) {
      var waitTimerId = setTimeout(function () {
        console.warn('page/books/[bookId]/read:session-save-timeout', {
          waitMs: NAVIGATION_SAVE_WAIT_MS,
        })
        resolve(false)
      }, NAVIGATION_SAVE_WAIT_MS)

      saveReadingSessionCheckpoint(component, options)
        .then(function (saved) {
          clearTimeout(waitTimerId)
          resolve(saved)
        })
        .catch(function (exception) {
          clearTimeout(waitTimerId)
          console.warn('page/books/[bookId]/read:session-save-failed', {
            message: String(exception && exception.message ? exception.message : exception),
          })
          resolve(false)
        })
    })
  }

  function sendReadingSessionBeacon(component) {
    var payload = null

    if (readingSessionBeaconSent) {
      return
    }

    payload = buildReadingSessionFormData(component)

    if (!payload || payload.durationSeconds <= lastReadingSessionSavedSeconds) {
      return
    }

    readingSessionBeaconSent = true

    if (window.navigator && typeof window.navigator.sendBeacon === 'function') {
      try {
        if (window.navigator.sendBeacon('/api/books/save-reading-session', payload.formData)) {
          return
        }
      } catch (exception) {}
    }

    try {
      requestSaveReadingSession(payload.formData, {
        keepalive: true,
      }).catch(function () {
        readingSessionBeaconSent = false
      })
    } catch (exception) {
      readingSessionBeaconSent = false
    }
  }

  // 첫 저장 응답 전에 리더를 닫아도 닫을 때 보내는 저장들이 같은 기록을 가리키도록, ID를 미리 정합니다.
  function createReadingSessionId() {
    var alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
    var bytes = new Uint8Array(15)
    var id = ''

    window.crypto.getRandomValues(bytes)

    for (var index = 0; index < bytes.length; index += 1) {
      id += alphabet.charAt(bytes[index] % alphabet.length)
    }

    return id
  }

  function startReadingSession(component) {
    if (readingSessionTimerId) {
      clearInterval(readingSessionTimerId)
    }

    readingSessionId = createReadingSessionId()
    readingSessionStartedAtMs = Date.now()
    readingSessionStartedAtIso = new Date(readingSessionStartedAtMs).toISOString()
    readingSessionStartProgress = getCurrentProgressPayload(component)
    readingSessionActiveSeconds = 0
    readingSessionLastTickMs = readingSessionStartedAtMs
    readingSessionWasVisible = isDocumentVisible()
    readingSessionWasListening = isListeningAloud(component)
    readingSessionLastActivityMs = readingSessionStartedAtMs
    readingSessionLastCountedMs = 0
    lastReadingSessionSavedSeconds = 0
    readingSessionBeaconSent = false

    readingSessionTimerId = setInterval(function () {
      syncReadingSessionActiveSeconds()
      saveReadingSessionCheckpoint(component, {
        final: false,
      }).catch(function (exception) {
        console.warn('page/books/[bookId]/read:session-auto-save:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
    }, READING_SESSION_SAVE_INTERVAL_MS)
  }

  function restartReadingSession(component) {
    var previous = buildReadingSessionFormData(component)

    if (previous && previous.durationSeconds > lastReadingSessionSavedSeconds) {
      requestSaveReadingSession(previous.formData, {
        keepalive: true,
      }).catch(function (exception) {
        console.warn('page/books/[bookId]/read:session-rollover-save:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
    }

    startReadingSession(component)
  }

  function handleListeningChange(component) {
    // 재생과 정지를 자주 오가므로 처음 들을 때 한 번만 켜고 유지합니다. 정지 뒤에는 강조 정리 말고 하는 일이 없습니다.
    if (!listeningFollowTimerId && (component.cloudAudioActive || component.readAloudPlaying)) {
      listeningFollowTimerId = window.setInterval(function tickListeningFollow() {
        followListeningPosition()
        revealDeferredFollow(activeReadAloudHighlight)
      }, LISTEN_FOLLOW_INTERVAL_MS)
    }
    markReadingSessionActivity(component)

    // 잠금 화면에서 멈추면 다시 화면을 켜지 않을 수 있어, 들은 시간을 바로 남깁니다.
    if (!isListeningAloud(component) && !isDocumentVisible()) {
      saveReadingSessionCheckpoint(component, {
        final: false,
        keepalive: true,
      }).catch(function (exception) {
        console.warn('page/books/[bookId]/read:session-listening-save:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
    }
  }

  function bindReadingSessionActivityTracking(component) {
    var markActivity = function () {
      markReadingSessionActivity(component)
    }
    var onListeningChange = function () {
      handleListeningChange(component)
    }

    if (readingSessionActivityBound) {
      return
    }

    readingSessionActivityBound = true
    var hiddenAt = isDocumentVisible() ? null : Date.now()

    window.addEventListener('click', markActivity, { passive: true })
    window.addEventListener('keydown', markActivity)
    window.addEventListener('scroll', markActivity, { passive: true })
    window.addEventListener('pointerdown', markActivity, { passive: true })
    window.addEventListener('touchstart', markActivity, { passive: true })
    component.$watch('cloudAudioActive', onListeningChange)
    component.$watch('readAloudPlaying', onListeningChange)
    component.$watch('cloudAudioDeviceVoice', onListeningChange)

    document.addEventListener('visibilitychange', function () {
      if (isDocumentVisible()) {
        readingSessionBeaconSent = false
        markReadingSessionActivity(component)
        if (hiddenAt !== null && Date.now() - hiddenAt >= RESUME_POSITION_MIN_HIDDEN_MS) {
          checkPositionOnResume(component)
        }
        hiddenAt = null
        return
      }

      hiddenAt = Date.now()
      // 짧게 나갔다 와서 새로 조회하지 않아도 이전 응답은 무시합니다.
      resumePositionToken += 1
      syncReadingSessionActiveSeconds()
      persistProgressOnHide(component)

      saveReadingSessionCheckpoint(component, {
        final: true,
        keepalive: true,
      }).catch(function (exception) {
        console.warn('page/books/[bookId]/read:session-visibility-save:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
    })
  }

  function requestBookmarks() {
    var formData = new FormData()

    formData.set('bookId', bookId)
    formData.set('bookFileId', bookFileId)

    return fetch('/api/books/list-bookmarks', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin',
    })
      .then(function (response) {
        return response
          .json()
          .then(function (payload) {
            return {
              ok: response.ok,
              payload: payload || {},
            }
          })
          .catch(function () {
            return {
              ok: response.ok,
              payload: {},
            }
          })
      })
      .then(function (result) {
        if (!result.ok) {
          throw new Error(
            String(result.payload && result.payload.message ? result.payload.message : '책갈피를 불러오지 못했습니다.')
          )
        }

        return result.payload && result.payload.bookmarks ? result.payload.bookmarks : []
      })
  }

  function loadBookmarks(component) {
    if (!component || component.bookmarksLoading) {
      return
    }

    component.bookmarksLoading = true
    component.bookmarksMessage = ''

    requestBookmarks()
      .then(function (bookmarks) {
        component.bookmarks = bookmarks
        component.bookmarksMessage = ''
      })
      .catch(function (exception) {
        component.bookmarks = []
        component.bookmarksMessage = String(exception && exception.message ? exception.message : exception)
      })
      .finally(function () {
        component.bookmarksLoading = false
      })
  }

  function requestHighlights(options) {
    var formData = new FormData()

    formData.set('bookId', bookId)
    formData.set('bookFileId', bookFileId)

    if (options && options.annotationsOnly) {
      formData.set('annotationsOnly', 'true')
    }

    return fetch('/api/books/list-highlights', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin',
    })
      .then(function (response) {
        return response
          .json()
          .then(function (payload) {
            return {
              ok: response.ok,
              payload: payload || {},
            }
          })
          .catch(function () {
            return {
              ok: response.ok,
              payload: {},
            }
          })
      })
      .then(function (result) {
        if (!result.ok) {
          throw new Error(
            String(result.payload && result.payload.message ? result.payload.message : '문구를 불러오지 못했습니다.')
          )
        }

        return result.payload && result.payload.highlights ? result.payload.highlights : []
      })
  }

  function restoreSavedHighlightAnnotations() {
    requestHighlights({ annotationsOnly: true })
      .then(function (highlights) {
        highlights.forEach(function (highlight) {
          addSavedHighlightAnnotation(highlight.locator)
        })
      })
      .catch(function (exception) {
        console.warn('page/books/[bookId]/read:highlight-restore-skipped', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
  }

  function loadHighlights(component) {
    if (!component || component.highlightsLoading) {
      return
    }

    component.highlightsLoading = true
    component.highlightsMessage = ''

    requestHighlights()
      .then(function (highlights) {
        component.highlights = highlights
        component.highlightsMessage = ''
      })
      .catch(function (exception) {
        component.highlights = []
        component.highlightsMessage = String(exception && exception.message ? exception.message : exception)
      })
      .finally(function () {
        component.highlightsLoading = false
      })
  }

  function requestSaveBookmark(input) {
    var formData = new FormData()

    formData.set('bookId', bookId)
    formData.set('bookFileId', bookFileId)
    formData.set('locator', input.locator || '')
    formData.set('href', input.href || '')
    formData.set('chapterLabel', input.chapterLabel || '')
    setFormValue(formData, 'pageNumber', input.pageNumber)
    setFormValue(formData, 'progressPercent', input.progressPercent)

    return fetch('/api/books/save-bookmark', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin',
    })
      .then(function (response) {
        return response
          .json()
          .then(function (payload) {
            return {
              ok: response.ok,
              payload: payload || {},
            }
          })
          .catch(function () {
            return {
              ok: response.ok,
              payload: {},
            }
          })
      })
      .then(function (result) {
        if (!result.ok) {
          throw new Error(
            String(result.payload && result.payload.message ? result.payload.message : '책갈피 저장에 실패했습니다.')
          )
        }

        return result.payload || {}
      })
  }

  function requestDeleteBookmark(bookmarkId) {
    var formData = new FormData()

    formData.set('bookId', bookId)
    formData.set('bookmarkId', bookmarkId)

    return fetch('/api/books/delete-bookmark', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin',
    })
      .then(function (response) {
        return response
          .json()
          .then(function (payload) {
            return {
              ok: response.ok,
              payload: payload || {},
            }
          })
          .catch(function () {
            return {
              ok: response.ok,
              payload: {},
            }
          })
      })
      .then(function (result) {
        if (!result.ok) {
          throw new Error(
            String(result.payload && result.payload.message ? result.payload.message : '책갈피 삭제에 실패했습니다.')
          )
        }

        return result.payload || {}
      })
  }

  function requestMarkBookFinished() {
    var formData = new FormData()

    formData.set('bookId', bookId)
    formData.set('status', 'finished')

    return fetch('/xapi/books/update-status', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin',
    }).then(function (response) {
      if (!response.ok) {
        throw new Error('완독 처리에 실패했습니다.')
      }

      return true
    })
  }

  function persistProgressOnHide(component) {
    if (!component || !renditionInstance || isLeavingPage) {
      return
    }

    persistProgress(component, {
      silent: true,
      skipIfUnchanged: true,
      keepalive: true,
    }).catch(function (exception) {
      console.warn('page/books/[bookId]/read:progress-hide-save:failed', {
        message: String(exception && exception.message ? exception.message : exception),
      })
    })
  }

  function persistProgress(component, options) {
    var progress = getCurrentProgressPayload(component)
    var formData = new FormData()
    var shouldShowMessage = !options || !options.silent
    var progressKey = buildProgressKey(progress)

    if (!hasResolvedSavedPosition || isRestoringPosition) {
      if (shouldShowMessage) {
        component.showSavePositionMessage(POSITION_RESTORE_PENDING_MESSAGE)
      }
      return Promise.resolve(false)
    }

    if (saveRequestInFlight) {
      if (shouldShowMessage) {
        component.showSavePositionMessage('읽기 위치를 저장하는 중입니다.')
      }

      if (!queuedPersistRequest) {
        queuedPersistRequest = (activePersistRequest || Promise.resolve(false))
          .catch(function () {
            return false
          })
          .then(function () {
            queuedPersistRequest = null

            return persistProgress(component, options)
          })
      }

      return queuedPersistRequest
    }

    if (!progress.locator && !progress.href) {
      if (shouldShowMessage) {
        component.showSavePositionMessage('아직 저장할 읽기 위치를 찾지 못했습니다.')
      }

      return Promise.resolve(false)
    }

    if (options && options.skipIfUnchanged && progressKey && progressKey === lastPersistedProgressKey) {
      return Promise.resolve(false)
    }

    formData.set('bookId', bookId)
    formData.set('locator', progress.locator)
    formData.set('href', progress.href)
    formData.set('chapterLabel', progress.chapterLabel)
    formData.set('pageNumber', progress.pageNumber)
    formData.set('progressPercent', progress.progressPercent)
    formData.set('baseLocator', serverPositionKey)

    if (options && options.force) {
      formData.set('force', 'true')
    }

    saveRequestInFlight = true

    activePersistRequest = fetch('/api/books/save-progress', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin',
      keepalive: !!(options && options.keepalive),
    })
      .then(function (response) {
        return response
          .json()
          .then(function (payload) {
            return {
              ok: response.ok,
              status: response.status,
              payload: payload || {},
            }
          })
          .catch(function () {
            return {
              ok: response.ok,
              status: response.status,
              payload: {},
            }
          })
      })
      .then(function (result) {
        if (result.status === 409 && result.payload && result.payload.conflict) {
          traceReader('save-conflict', { skip: !!(options && options.skipOnConflict) })
          if (!options || !options.skipOnConflict) {
            openPositionConflict(component, result.payload)
          }

          return false
        }

        if (!result.ok) {
          throw new Error(
            String(result.payload && result.payload.message ? result.payload.message : '읽던 위치 저장에 실패했습니다.')
          )
        }

        lastPersistedProgressKey = progressKey
        serverPositionKey = String(progress.locator || progress.href || '').trim()

        if (shouldShowMessage) {
          component.showSavePositionMessage(
            String(result.payload && result.payload.message ? result.payload.message : '읽던 위치를 저장했습니다.')
          )
        }

        return true
      })
      .finally(function () {
        saveRequestInFlight = false
        activePersistRequest = null
      })

    return activePersistRequest
  }

  function checkPositionOnResume(component) {
    var token = resumePositionToken
    var baseLocator = ''

    function canCheck() {
      return (
        token === resumePositionToken
        && isDocumentVisible()
        && hasResolvedSavedPosition
        && !saveRequestInFlight
        && !shouldSkipAutoSave(component)
      )
    }

    // 화면을 숨길 때 보낸 저장이 끝나야 내 위치를 다른 기기의 변경으로 오인하지 않습니다.
    Promise.resolve(queuedPersistRequest || activePersistRequest)
      .then(function () {
        if (!canCheck()) return
        baseLocator = serverPositionKey
        return requestSavedProgress()
      })
      .then(function (payload) {
        if (!payload || !canCheck() || serverPositionKey !== baseLocator) return
        var target = String(payload.locator || payload.href || '').trim()
        if (!target || target === baseLocator) return

        var current = getCurrentProgressPayload(component)
        if (target === (current.locator || current.href)) {
          serverPositionKey = target
          return
        }
        openPositionConflict(component, payload)
      })
      .catch(function () {
        // 조회에 실패해도 현재 위치를 유지하고 다음 저장 때 다시 충돌을 확인합니다.
      })
  }

  function openPositionConflict(component, payload) {
    var locator = String(payload && payload.locator ? payload.locator : '').trim()
    var href = String(payload && payload.href ? payload.href : '').trim()

    if (!component || (!locator && !href)) {
      return
    }

    pendingConflictPosition = { locator: locator, href: href }
    traceReader('position-conflict-open', { href: href, cfi: locator.slice(0, 80) }, { caller: true })
    var chapter = String(payload.chapterLabel || '').trim()
    var percent = parseOptionalInteger(payload.progressPercent)
    component.positionConflictLabel =
      percent === null ? chapter || '—' : percent + '%' + (chapter ? ' (' + chapter + ')' : '')
    component.positionConflictOpen = true
  }

  function acceptServerPosition(component) {
    var position = pendingConflictPosition
    var target = position ? position.locator || position.href : ''

    if (!component || !target || !renditionInstance) {
      return
    }

    component.positionConflictOpen = false
    component.loading = true
    // 이동 중에 위치가 바뀌어 자동 저장이 먼저 나갈 수 있어, 그 저장도 서버 위치를 기준으로 보내도록 먼저 바꿉니다.
    serverPositionKey = target
    stopLocalReadAloud(component)
    prepareManualNavigation()

    Promise.resolve(displayAt(target))
      .catch(function () {
        if (position.locator && position.href) {
          return displayAt(position.href)
        }

        throw new Error('저장된 위치로 이동하지 못했습니다.')
      })
      .then(function (location) {
        updateCurrentLocation(component, location || renditionInstance.currentLocation())
        pendingConflictPosition = null
        lastPersistedProgressKey = buildProgressKey(getCurrentProgressPayload(component))
        component.showSavePositionMessage('다른 기기에서 읽던 위치로 이동했습니다.')
      })
      .catch(function (exception) {
        component.positionConflictOpen = true
        component.showSavePositionMessage(String(exception && exception.message ? exception.message : exception))
      })
      .finally(function () {
        component.loading = false
      })
  }

  function keepLocalPosition(component) {
    if (!component) {
      return
    }

    component.positionConflictOpen = false
    pendingConflictPosition = null

    persistProgress(component, {
      silent: false,
      skipIfUnchanged: false,
      force: true,
    }).catch(function (exception) {
      component.showSavePositionMessage(String(exception && exception.message ? exception.message : exception))
    })
  }

  function waitForProgressSave(component, options) {
    return new Promise(function (resolve) {
      var waitTimerId = setTimeout(function () {
        console.warn('page/books/[bookId]/read:navigation-save-timeout', {
          waitMs: NAVIGATION_SAVE_WAIT_MS,
        })
        resolve(false)
      }, NAVIGATION_SAVE_WAIT_MS)

      persistProgress(component, options)
        .then(function (saved) {
          clearTimeout(waitTimerId)
          resolve(saved)
        })
        .catch(function (exception) {
          clearTimeout(waitTimerId)
          console.warn('page/books/[bookId]/read:navigation-save-failed', {
            message: String(exception && exception.message ? exception.message : exception),
          })
          resolve(false)
        })
    })
  }

  function leavePageWithSavedProgress(component, options) {
    var nextLocation = options && options.nextLocation ? String(options.nextLocation) : ''
    var historyDelta = options && options.historyDelta
    var saveOptions =
      options && options.saveOptions
        ? options.saveOptions
        : {
            silent: true,
            skipIfUnchanged: false,
            skipOnConflict: true,
          }

    if (!component || isLeavingPage) {
      return
    }

    isLeavingPage = true

    Promise.all([
      waitForProgressSave(component, saveOptions),
      waitForReadingSessionSave(component, {
        final: true,
      }),
    ]).finally(function () {
      if (historyDelta) {
        leaveByHistoryBack(historyDelta)
        return
      }

      if (nextLocation) {
        window.location.href = nextLocation
        return
      }

      isLeavingPage = false
    })
  }

  function hasSameOriginReferrer() {
    try {
      return !!document.referrer && new URL(document.referrer).origin === window.location.origin
    } catch (exception) {
      return false
    }
  }

  function leaveByHistoryBack(delta) {
    var bookDetailPath = '/books/' + bookId
    var fallbackTimerId = 0

    if (!hasSameOriginReferrer()) {
      window.location.replace(bookDetailPath)
      return
    }

    // 이전 기록이 없어 history.go()가 아무 일도 하지 않으면 책 상세로 보냅니다.
    window.addEventListener(
      'pagehide',
      function () {
        window.clearTimeout(fallbackTimerId)
      },
      { once: true }
    )
    fallbackTimerId = window.setTimeout(function () {
      window.location.href = bookDetailPath
    }, HISTORY_BACK_FALLBACK_MS)
    skipNextPopState = true
    window.history.go(delta)
  }

  function handlePageShow(event) {
    if (!event || !event.persisted) {
      return
    }

    traceReader('page-restored-from-cache')

    isLeavingPage = false
    skipNextPopState = false

    if (!(window.history.state && window.history.state.readerSaveGuard)) {
      window.history.pushState({ readerSaveGuard: true }, '', window.location.href)
    }
  }

  function closeTopOverlayForHistoryBack(component) {
    var overlay = [
      ['positionConflictOpen', null],
      ['finishPromptOpen', 'closeFinishPrompt'],
      ['highlightOpen', 'closeHighlight'],
      ['selectedHighlightOpen', 'clearSelectedHighlight'],
      ['noteOpen', 'closeNote'],
      ['searchOpen', 'closeSearch'],
      ['tocOpen', 'closeToc'],
      ['readAloudOpen', 'closeReadAloud'],
      ['readingSettingsOpen', 'closeReadingSettings'],
      ['bookmarksOpen', 'closeBookmarks'],
      ['highlightsOpen', 'closeHighlights'],
      ['controlsVisible', null],
    ].filter(function (entry) {
      return !!component[entry[0]]
    })[0]

    if (!overlay) return false
    traceReader('history-back-closed-overlay', { overlay: overlay[0] })
    if (overlay[0] === 'controlsVisible') component.controlsVisible = false
    else if (overlay[1]) component[overlay[1]]()
    return true
  }

  function handlePopState() {
    if (skipNextPopState) {
      skipNextPopState = false
      return
    }

    if (!activeComponent || isHandlingHistoryBack || isLeavingPage) {
      return
    }

    if (closeTopOverlayForHistoryBack(activeComponent)) {
      window.history.pushState({ readerSaveGuard: true }, '', window.location.href)
      return
    }

    isHandlingHistoryBack = true
    console.debug('page/books/[bookId]/read:history-back-intercepted', {
      bookId: bookId,
    })

    leavePageWithSavedProgress(activeComponent, {
      historyDelta: -1,
      saveOptions: {
        silent: true,
        skipIfUnchanged: false,
        skipOnConflict: true,
      },
    })

    isHandlingHistoryBack = false
  }

  function canAppendSection(direction) {
    var views = renditionInstance && renditionInstance.manager ? renditionInstance.manager.views.all() : []
    var edgeView = direction === 'next' ? views[views.length - 1] : views[0]
    var section = edgeView && edgeView.section ? edgeView.section : null
    var method = direction === 'next' ? 'next' : 'prev'

    return !!(section && typeof section[method] === 'function' && section[method]())
  }

  /**
   * 이동한 CFI가 화면 맨 위에 오도록 스크롤을 다시 맞춥니다.
   * @param {string} target 이동한 CFI 또는 href
   * @returns {Promise<void>} 보정 완료
   */
  function settleDisplayedTarget(target) {
    var startedAt = Date.now()

    return new Promise(function (resolve) {
      function attempt() {
        var container = renditionInstance && renditionInstance.manager ? renditionInstance.manager.container : null
        var range = null
        var frame = null
        var delta = 0
        var desiredScrollTop = 0
        var maxScrollTop = 0

        if (!container || String(target || '').indexOf('epubcfi(') !== 0) {
          resolve()
          return
        }

        try {
          range = renditionInstance.getRange(target)
          frame = range ? range.startContainer.ownerDocument.defaultView.frameElement : null
        } catch (exception) {
          range = null
        }

        if (!range || !frame) {
          resolve()
          return
        }

        delta = frame.getBoundingClientRect().top + getRangeTop(range) - container.getBoundingClientRect().top
        desiredScrollTop = container.scrollTop + delta
        maxScrollTop = container.scrollHeight - container.clientHeight

        if (Math.abs(delta) < 2) {
          resolve()
          return
        }

        // 챕터 끝 근처는 다음 챕터가 붙기 전까지 스크롤할 공간이 없어 기다렸다가 맞춥니다.
        if (
          (desiredScrollTop >= 0 && desiredScrollTop <= maxScrollTop)
          || !canAppendSection(desiredScrollTop > maxScrollTop ? 'next' : 'prev')
          || Date.now() - startedAt >= DISPLAY_SETTLE_TIMEOUT_MS
        ) {
          prepareManualNavigation()
          traceReader('settle-target', {
            delta: Math.round(delta),
            waitedMs: Date.now() - startedAt,
            clamped: desiredScrollTop < 0 || desiredScrollTop > maxScrollTop,
          })
          var settleBefore = container.scrollTop
          container.scrollTop = Math.max(0, Math.min(maxScrollTop, desiredScrollTop))
          traceScrollWrite('settle', container, settleBefore, { delta: Math.round(delta) })
          resolve()
          return
        }

        window.setTimeout(attempt, DISPLAY_SETTLE_RETRY_MS)
      }

      window.requestAnimationFrame(attempt)
    })
  }

  /**
   * 대상 위치로 이동한 뒤 스크롤 보정을 마친 현재 위치를 반환합니다.
   * @param {string} target 이동할 CFI 또는 href
   * @returns {Promise<any>} 보정 후 epub.js 위치
   */
  // epub.js는 읽을 수 없는 CFI를 큐 안에서 처리하다 끝나지 않으므로, 이동 전에 걸러 냅니다.
  function isDisplayableTarget(target) {
    var value = String(target || '')

    if (value.indexOf('epubcfi(') !== 0 || !window.ePub || !window.ePub.CFI) return true

    try {
      return new window.ePub.CFI(value).spinePos >= 0
    } catch (exception) {
      return false
    }
  }

  function displayAt(target) {
    if (!isDisplayableTarget(target)) {
      traceReader('display-invalid-target', { target: String(target || '').slice(0, 100) }, { caller: true })
      return Promise.reject(new Error('읽을 수 없는 위치입니다.'))
    }

    var rendition = renditionInstance
    var queue = rendition.manager ? rendition.manager.q : null
    // 이동은 보이지 않는 챕터를 모두 지우므로, 큐에서 챕터를 불러오던 확인이 있으면 끝난 뒤에 옮깁니다.
    var waitsForQueue = !!(queue && (queue.running || queue.length()))

    traceReader(
      'display-at',
      { target: String(target || '').slice(0, 100), waitsForQueue: waitsForQueue },
      { caller: true }
    )

    var displaying = waitsForQueue
      ? Promise.resolve(queue.enqueue(function () {})).then(function () {
          return rendition.display(target)
        })
      : rendition.display(target)

    return Promise.resolve(displaying).then(function (location) {
      return settleDisplayedTarget(target).then(function () {
        refillSectionsAfterMove()
        return rendition.currentLocation() || location
      })
    })
  }

  // epub.js는 직접 스크롤을 옮긴 뒤 다음 스크롤 이벤트 하나를 무시하는데, 이미 그 자리여서 이벤트가 생기지 않으면 무시 표시가 남아
  // 사용자의 첫 스크롤이 버려집니다. 첫 챕터가 화면보다 조금만 길면 그 한 번이 끝까지 내린 스크롤이라 다음 챕터가 영영 붙지 않습니다.
  function refillSectionsAfterMove() {
    var manager = renditionInstance && renditionInstance.manager ? renditionInstance.manager : null

    if (!manager || typeof manager.check !== 'function') {
      return
    }

    manager.ignore = false
    traceReader('refill-after-move')

    try {
      // 큐 밖에서 확인하면 다른 확인과 겹쳐, 불러오던 챕터를 epub.js가 두 번 표시하거나 지워 이동이 끝나지 않습니다.
      Promise.resolve(
        manager.q.enqueue(function () {
          return manager.check()
        })
      ).catch(function (exception) {
        console.warn('page/books/[bookId]/read:refill-sections:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
    } catch (exception) {
      console.warn('page/books/[bookId]/read:refill-sections:failed', {
        message: String(exception && exception.message ? exception.message : exception),
      })
    }
  }

  // epub.js(0.3.93 continuous)는 위에 붙인 챕터가 커질 때마다 그만큼 스크롤을 옮기는데, 챕터가 화면 아래로 내려온 뒤에도 계속 옮겨
  // 그림 페이지가 다시 잴 때마다 화면이 튑니다. 바뀐 높이가 보던 화면보다 위일 때만 옮기도록 prepend를 같은 동작으로 다시 둡니다.
  // 또 epub.js는 스크롤할 때만 다음 챕터를 붙이므로, 챕터가 줄어 화면보다 짧아지면 스크롤할 곳이 없어 그대로 멈춥니다.
  function watchContainerScroll(manager) {
    var container = manager.container

    if (!container || container.booklogScrollWatched) {
      return
    }

    container.booklogScrollWatched = true
    container.addEventListener(
      'scroll',
      function () {
        manager.booklogLastScrollAt = Date.now()
      },
      { passive: true }
    )
  }

  function isContainerScrolling(manager) {
    return Date.now() - (manager.booklogLastScrollAt || 0) < SCROLL_IDLE_TRIM_MS
  }

  // iOS는 관성 스크롤이 느려지는 끝 무렵에 scroll 이벤트를 드문드문 보내, 이벤트가 끊긴 것만으로는 멈췄는지 알 수 없습니다.
  // 위쪽 챕터 정리가 기다리는 동안만 매 프레임 스크롤 위치를 보고, 위치가 그대로 머물고 이벤트도 끊겼을 때 정리합니다.
  function scheduleIdleTrim(manager) {
    if (manager.booklogIdleFrameId || !manager.container) {
      return
    }

    var lastTop = manager.container.scrollTop
    var stableSince = performance.now()

    function check(now) {
      manager.booklogIdleFrameId = 0

      if (!renditionInstance || renditionInstance.manager !== manager || !manager.container) {
        return
      }

      var top = manager.container.scrollTop

      if (top !== lastTop) {
        lastTop = top
        stableSince = now
      }

      if (now - stableSince < SCROLL_STABLE_MS || isContainerScrolling(manager)) {
        manager.booklogIdleFrameId = window.requestAnimationFrame(check)
        return
      }

      traceReader('trim-after-idle', { stableMs: Math.round(now - stableSince) })
      Promise.resolve(
        manager.q.enqueue(function () {
          manager.booklogIdleTrimming = true

          try {
            return manager.trim()
          } finally {
            manager.booklogIdleTrimming = false
          }
        })
      ).catch(function (exception) {
        console.warn('page/books/[bookId]/read:idle-trim:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
    }

    manager.booklogIdleFrameId = window.requestAnimationFrame(check)
  }

  function stopMomentum(container) {
    var overflowY = container.style.overflowY

    container.style.overflowY = 'hidden'
    container.getBoundingClientRect()
    window.requestAnimationFrame(function () {
      container.style.overflowY = overflowY
    })
  }

  // iOS는 관성 스크롤 중에 코드가 쓴 스크롤 위치를 다음 프레임에 자기 값으로 덮어씁니다. 덮어쓴 것이 보이면 관성을 잠깐 멈추고
  // 잃은 만큼만 다시 옮깁니다. 보정은 더하기라 그 사이 다른 챕터가 더 붙었어도 잃은 양만 더하면 위치가 맞습니다.
  function guardScrollWrite(kind, container, before, details) {
    if (!container) {
      return
    }

    var written = container.scrollTop
    var wheelBefore = wheelDistance

    window.requestAnimationFrame(function () {
      var next = container.scrollTop
      var lost = written - before
      // 사용자가 그 사이 휠로 옮긴 거리만으로 설명되는 이동은 되돌림이 아니므로 다시 밀어내지 않습니다.
      var wheeledBack = (wheelBefore - wheelDistance) * Math.sign(lost) >= Math.abs(lost) * 0.75
      // 같은 방향으로 빠르게 스크롤한 경우를 되돌림으로 오인하지 않도록, 보정 쪽으로 전혀 움직이지 않고 보정 전 위치 근처에 남은 경우만 되돌림으로 봅니다.
      var reverted =
        !wheeledBack
        && Math.abs(lost) >= SCROLL_REVERT_MIN_PX
        && (next - before) * Math.sign(lost) <= 5
        && Math.abs(next - before) < Math.abs(lost) / 4

      traceReader(
        'scroll-write',
        Object.assign(
          {
            kind: kind,
            before: Math.round(before),
            written: Math.round(written),
            next: Math.round(next),
            reverted: reverted,
          },
          details || {}
        )
      )

      if (!reverted) {
        return
      }

      stopMomentum(container)
      markProgrammaticScroll()

      var from = container.scrollTop

      container.scrollTop = from + lost

      var reapplied = container.scrollTop

      window.requestAnimationFrame(function () {
        var settled = container.scrollTop

        traceReader(
          'scroll-write-recovered',
          Object.assign(
            {
              kind: kind,
              lost: Math.round(lost),
              from: Math.round(from),
              written: Math.round(reapplied),
              next: Math.round(settled),
              held: Math.abs(settled - reapplied) < Math.abs(lost) / 2,
            },
            details || {}
          )
        )
      })
    })
  }

  // epub.js는 첫 챕터를 그릴 때 챕터 목록을 만들어, 그 목록이 생긴 뒤 한 번만 붙이기·지우기를 기록하도록 감쌉니다.
  function traceViewList(views) {
    if (!views || views.booklogTraced) {
      return
    }

    views.booklogTraced = true
    ;['append', 'prepend', 'remove'].forEach(function (name) {
      var original = views[name]

      if (typeof original !== 'function') {
        return
      }

      views[name] = function (view) {
        traceReader(
          'view-' + name,
          { index: view && view.section ? view.section.index : -1 },
          { caller: name === 'remove' }
        )
        return original.apply(this, arguments)
      }
    })
  }

  function patchContinuousViews(manager) {
    if (!manager || typeof manager.prepend !== 'function' || typeof manager.createView !== 'function') {
      return
    }

    var createView = manager.createView

    manager.createView = function () {
      var view = createView.apply(this, arguments)
      var rendition = renditionInstance

      // 이미지·본문 스타일을 적용한 뒤 첫 높이를 재야 임시 스크롤 범위가 줄면서 화면이 되돌아가지 않습니다.
      view.prepareContents = function () {
        var startedAt = Date.now()

        return rendition.hooks.content.trigger(view.contents, rendition).then(function () {
          var hooksMs = Date.now() - startedAt

          return waitForInitialContentFonts(view.contents).then(function () {
            view.contentsPrepared = true
            traceReader('view-prepared', {
              index: view.section ? view.section.index : -1,
              hooksMs: hooksMs,
              fontsMs: Date.now() - startedAt - hooksMs,
            })
          })
        })
      }
      var viewManager = this

      view.on('resized', function (size) {
        var height = size ? Math.round(Number(size.height) || 0) : 0
        var delta = size ? Math.round(Number(size.heightDelta) || 0) : 0
        var container = viewManager.container
        var viewTop = 0
        var position = ''

        if (isReaderTraceOn() && container && view.element) {
          viewTop = Math.round(view.element.getBoundingClientRect().top - container.getBoundingClientRect().top)
          position = viewTop + height - delta <= 1 ? 'above' : viewTop < -1 ? 'straddling' : 'below'
        }

        traceReader('view-resized', {
          index: view.section ? view.section.index : -1,
          height: height,
          delta: delta,
          viewTop: viewTop,
          position: position,
        })
      })
      // epub.js는 위에 붙인 챕터만 보정합니다. 처음 띄운 챕터나 아래에 붙인 챕터도 화면 위로 지나간 뒤 늦은 그림 로딩으로 커지면
      // 보던 곳이 밀리므로 같은 기준으로 보정합니다.
      view.on('resized', function (size) {
        if (!view.booklogPrepended) {
          counterResizeAbove(viewManager, view, size, false)
        }
      })
      traceViewList(this.views)
      watchContainerScroll(this)
      checkAfterShrink(this, view)
      keepReadingAnchorOnResize(this, view)
      return view
    }

    var erase = manager.erase

    // iOS는 관성 스크롤 중에 코드가 바꾼 스크롤 위치를 덮어씁니다. 위쪽 챕터를 지우며 줄인 위치가 되돌아가면 내용 끝을 넘어 흰 화면이 되고,
    // 지운 높이만큼 앞으로 건너뛰어 진행률이 튑니다. 스크롤이 움직이는 동안에는 위쪽 챕터를 남겨 두고 멈춘 뒤에 정리합니다.
    // 아래쪽 챕터는 지워도 보던 위치가 바뀌지 않아 바로 지웁니다.
    manager.erase = function (view, above) {
      if (above && this.settings.axis === 'vertical' && !this.booklogIdleTrimming) {
        if (!this.booklogIdleFrameId) {
          traceReader('trim-deferred', { index: view && view.section ? view.section.index : -1 })
        }
        scheduleIdleTrim(this)
        return
      }

      var eraseContainer = this.container
      var eraseBefore = eraseContainer ? eraseContainer.scrollTop : 0
      var erased = erase.apply(this, arguments)

      if (above) {
        guardScrollWrite('erase-above', eraseContainer, eraseBefore, {
          index: view && view.section ? view.section.index : -1,
        })
      }

      return erased
    }

    var clear = manager.clear

    manager.clear = function () {
      traceReader('manager-clear', { views: this.views ? this.views.length : 0 }, { caller: true })
      return clear.apply(this, arguments)
    }

    function counterResizeAbove(self, view, size, prepended) {
      var counterIndex = view.section ? view.section.index : -1
      var counterDelta = Math.round(Number(size && size.heightDelta) || 0)

      if (shouldCounterPrependedResize(self, view, size, prepended)) {
        var counterBefore = self.container ? self.container.scrollTop : 0

        traceReader('counter', { index: counterIndex, delta: counterDelta, prepended: prepended })
        self.counter(size)
        guardScrollWrite('counter', self.container, counterBefore, { index: counterIndex, delta: counterDelta })
      } else if (prepended && counterDelta && isReaderTraceOn() && self.container && view.element) {
        traceReader('counter-skipped', {
          index: counterIndex,
          delta: counterDelta,
          height: Math.round(Number(size && size.height) || 0),
          viewTop: Math.round(view.element.getBoundingClientRect().top - self.container.getBoundingClientRect().top),
          scrollTop: Math.round(self.container.scrollTop),
        })
      }
      view.expanded = true
    }

    manager.prepend = function (section) {
      var self = this
      var view = self.createView(section)

      view.booklogPrepended = true
      view.on('resized', function (size) {
        counterResizeAbove(self, view, size, true)
      })
      view.on('axis', function (axis) {
        self.updateAxis(axis)
      })
      view.on('writingMode', function (mode) {
        self.updateWritingMode(mode)
      })
      self.views.prepend(view)
      view.onDisplayed = self.afterDisplayed.bind(self)
      return view
    }

    var resize = manager.resize

    // iOS 주소창·도구막대가 접히면 높이만 바뀌는데, epub.js는 그때마다 모든 챕터를 지우고 다시 그려 흰 화면과 위치 튐이 생깁니다.
    // 이어 보기의 챕터 높이는 본문 길이로 정해져 화면 높이와 무관하므로, 폭이 같으면 스크롤 범위만 갱신합니다.
    manager.resize = function (width, height) {
      var size = this.stage.size(width, height)
      var previous = this._stageSize

      traceReader('manager-resize', {
        from: previous ? previous.width + 'x' + previous.height : '',
        to: size.width + 'x' + size.height,
        heightOnly: !!previous && size.width === previous.width && size.height !== previous.height,
      })

      if (
        this.settings.axis === 'vertical'
        && this._stageSize
        && size.width === this._stageSize.width
        && size.height !== this._stageSize.height
      ) {
        this._stageSize = size
        this._bounds = this.bounds()
        this.viewSettings.height = size.height
        return
      }

      return resize.apply(this, arguments)
    }
  }

  // 본문 폰트가 반영된 뒤 첫 높이를 재되, 지연된 폰트 때문에 챕터 표시를 무한히 기다리지 않습니다.
  function waitForInitialContentFonts(contents) {
    var doc = contents && contents.document ? contents.document : null
    var fonts = doc && doc.fonts ? doc.fonts : null

    if (!fonts || !doc.body) return Promise.resolve()

    // 레이아웃을 읽어 이번 본문에서 실제 사용하는 폰트의 로딩을 시작합니다.
    doc.body.getBoundingClientRect()
    if (fonts.status !== 'loading') return Promise.resolve(fonts.ready)

    return new Promise(function (resolve) {
      var timerId = window.setTimeout(function () {
        console.debug('page/books/[bookId]/read:initial-font-timeout', {
          timeoutMs: INITIAL_FONT_TIMEOUT_MS,
        })
        traceReader('font-timeout', { timeoutMs: INITIAL_FONT_TIMEOUT_MS })
        resolve()
      }, INITIAL_FONT_TIMEOUT_MS)

      function finish() {
        window.clearTimeout(timerId)
        resolve()
      }

      Promise.resolve(fonts.ready).then(finish, finish)
    })
  }

  function checkAfterShrink(manager, view) {
    if (!view || typeof view.on !== 'function') {
      return
    }

    view.on('resized', function (size) {
      if (!size || !(Number(size.heightDelta) < 0) || manager.booklogCheckPending) {
        return
      }

      manager.booklogCheckPending = true
      window.requestAnimationFrame(function () {
        manager.booklogCheckPending = false

        var container = manager.container

        // 이동 중에 챕터를 더 붙이면 epub.js의 display가 끝나지 않습니다. 이동 뒤에는 refillSectionsAfterMove가 확인합니다.
        // 저장 위치 응답을 기다리는 동안 붙이기 시작하면, 곧 이어질 이동이 불러오던 챕터를 지워 같은 문제가 생깁니다.
        if (
          !renditionInstance
          || renditionInstance.manager !== manager
          || renditionInstance.displaying
          || isRestoringPosition
          || !container
          || container.scrollHeight > container.clientHeight + 1
        ) {
          return
        }

        traceReader('check-after-shrink', { index: view.section ? view.section.index : -1 })

        try {
          Promise.resolve(
            manager.q.enqueue(function () {
              return manager.check()
            })
          ).catch(function (exception) {
            console.warn('page/books/[bookId]/read:check-after-shrink:failed', {
              message: String(exception && exception.message ? exception.message : exception),
            })
          })
        } catch (exception) {
          console.warn('page/books/[bookId]/read:check-after-shrink:failed', {
            message: String(exception && exception.message ? exception.message : exception),
          })
        }
      })
    })
  }

  // 화면 맨 위에 걸친 챕터의 높이가 바뀌면 통째로 옮기지 않고, 보던 문단이 챕터 안에서 움직인 만큼만 옮겨 제자리에 둡니다.
  function keepReadingAnchorOnResize(manager, view) {
    if (!view || typeof view.on !== 'function') {
      return
    }

    view.on('resized', function () {
      var anchor = readingAnchor
      var delta = 0

      if (!anchor || anchor.view !== view || !anchor.node.isConnected || renditionInstance.manager !== manager) {
        scheduleReadingAnchorCapture()
        return
      }

      delta = Math.round(anchor.node.getBoundingClientRect().top - anchor.top)

      if (Math.abs(delta) >= 1) {
        var anchorBefore = manager.container ? manager.container.scrollTop : 0

        traceReader('anchor-correct', { index: view.section ? view.section.index : -1, delta: delta })
        markProgrammaticScroll()
        manager.scrollBy(0, delta, true)
        traceScrollWrite('anchor', manager.container, anchorBefore, { delta: delta })
        anchor.top += delta
      }

      scheduleReadingAnchorCapture()
    })
  }

  function captureReadingAnchor() {
    var manager = renditionInstance && renditionInstance.manager ? renditionInstance.manager : null
    var container = manager ? manager.container : null
    var visibleTop = 0
    var views = []
    var view = null
    var frameTop = 0
    var nodes = null
    var low = 0
    var high = 0
    var middle = 0
    var previous = readingAnchor

    readingAnchor = null

    if (!container || !manager.views || manager.settings.axis !== 'vertical') {
      return
    }

    visibleTop = container.getBoundingClientRect().top
    views = manager.views.all()

    for (var index = 0; index < views.length; index += 1) {
      var box = views[index].element.getBoundingClientRect()

      if (box.bottom > visibleTop + 1) {
        view = box.top < visibleTop - 1 && views[index].contents && views[index].iframe ? views[index] : null
        frameTop = box.top
        break
      }
    }

    if (!view || !view.contents.document || !view.contents.document.body) {
      return
    }

    // 바깥 스크롤만으로는 iframe 안의 문단 좌표가 바뀌지 않습니다.
    // 문단이 움직였을 때만 epub.js가 아직 높이를 반영하지 않았는지 확인합니다.
    if (
      previous
      && previous.view === view
      && Date.now() - previous.at < 1000
      && previous.node.getBoundingClientRect().top !== previous.top
      && Math.abs(view.contents.textHeight() - view.height()) > 1
    ) {
      readingAnchor = previous
      return
    }

    // 스크롤할 때마다 긴 챕터의 문단을 다시 모으지 않도록, 같은 문서면 처음 모은 목록을 그대로 씁니다.
    if (!view.booklogAnchorNodes || view.booklogAnchorDocument !== view.contents.document) {
      view.booklogAnchorDocument = view.contents.document
      view.booklogAnchorNodes = view.contents.document.body.querySelectorAll(
        'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,table,figure,img,svg'
      )
    }

    nodes = view.booklogAnchorNodes
    high = nodes.length - 1

    if (high < 0) {
      return
    }

    while (low < high) {
      middle = (low + high) >> 1

      if (frameTop + nodes[middle].getBoundingClientRect().bottom > visibleTop + 1) {
        high = middle
      } else {
        low = middle + 1
      }
    }

    readingAnchor = { view: view, node: nodes[low], top: nodes[low].getBoundingClientRect().top, at: Date.now() }
  }

  function scheduleReadingAnchorCapture() {
    if (readingAnchorFrameId) {
      return
    }

    readingAnchorFrameId = window.requestAnimationFrame(function () {
      readingAnchorFrameId = 0
      captureReadingAnchor()
    })
  }

  function shouldCounterPrependedResize(manager, view, size, prepended) {
    var element = view && view.element ? view.element : null
    var container = manager.container

    if (manager.settings.axis !== 'vertical' || manager.settings.fullsize || !element || !container || !size) {
      return prepended
    }

    var visibleTop = container.getBoundingClientRect().top
    var viewTop = element.getBoundingClientRect().top
    var previousHeight = (Number(size.height) || 0) - (Number(size.heightDelta) || 0)

    // 아래에 막 붙인 챕터는 화면 아래에 생기므로 처음 높이가 잡힐 때 옮기면 안 됩니다.
    if (!prepended && previousHeight <= 0) {
      return false
    }

    // 막 붙인 챕터는 맨 위에 끼워 넣은 것이라 항상 그만큼 옮깁니다. iOS 바운스로 scrollTop이 음수면 새 챕터가 화면 맨 위보다
    // 아래에 있는 것처럼 보여 걸친 챕터로 오판했고, 보정 없이 계속 맨 위에 머물러 앞 챕터가 표지까지 연달아 붙었습니다.
    if (previousHeight <= 0) {
      return true
    }

    // 화면 맨 위에 걸친 챕터는 보던 문단 아래에서 높이가 바뀌는 경우가 많아, 통째로 옮기면 보던 곳이 그만큼 튑니다.
    return viewTop + previousHeight <= visibleTop + 1
  }

  function restoreSavedPosition(component, options) {
    var shouldShowMessage = !options || !options.silent
    var isRetry = !!(options && options.retry)

    if (!renditionInstance) {
      if (shouldShowMessage) {
        component.showSavePositionMessage('리더가 아직 준비되지 않았습니다.')
      }

      return Promise.resolve(false)
    }

    var rendition = renditionInstance
    var restoreStartedAt = Date.now()

    traceReader('restore-start', { retry: isRetry, silent: !shouldShowMessage }, { caller: true })
    isRestoringPosition = true
    if (!isRetry) {
      prepareManualNavigation()
    }

    if (shouldShowMessage) {
      component.showSavePositionMessage('')
    }

    return requestSavedProgress()
      .then(function (payload) {
        if (rendition !== renditionInstance) {
          return false
        }

        var locator = String(payload && payload.locator ? payload.locator : '')
        var href = String(payload && payload.href ? payload.href : '')
        var target = locator || href

        traceReader('restore-position-received', {
          ms: Date.now() - restoreStartedAt,
          href: href,
          cfi: locator.slice(0, 80),
          hasSavedPosition: payload ? payload.hasSavedPosition : null,
        })

        if (!target) {
          if (payload.hasSavedPosition !== false) {
            throw new Error('읽기 위치 응답을 확인하지 못했습니다.')
          }
          serverPositionKey = ''
          if (shouldShowMessage) {
            component.showSavePositionMessage('저장된 읽기 위치가 없습니다.')
          }
          return false
        }

        // 불러오기에 실패한 동안 사용자가 읽어 나갔다면, 늦게 받은 위치로 끌고 가지 않고 이동할지 묻습니다.
        if (
          isRetry
          && restorePendingLocationKey
          && buildProgressKey(getCurrentProgressPayload(component)) !== restorePendingLocationKey
        ) {
          serverPositionKey = target
          traceReader('restore-conflict', { href: href })
          openPositionConflict(component, payload)
          return false
        }

        if (isRetry) {
          prepareManualNavigation()
        }

        return Promise.resolve(displayAt(target))
          .catch(function () {
            if (locator && href) {
              return displayAt(href)
            }

            throw new Error('저장된 위치로 이동하지 못했습니다.')
          })
          .then(
            function (location) {
              var progress = null

              if (rendition !== renditionInstance) {
                return false
              }

              component.currentChapterLabel = String(
                payload && payload.chapterLabel ? payload.chapterLabel : component.currentChapterLabel || ''
              )
              updateCurrentLocation(component, location || renditionInstance.currentLocation())
              traceReader('restore-landed', { ms: Date.now() - restoreStartedAt, target: target.slice(0, 80) })

              progress = getCurrentProgressPayload(component)
              lastPersistedProgressKey = buildProgressKey(progress)
              serverPositionKey = target

              if (shouldShowMessage) {
                component.showSavePositionMessage(
                  String(payload && payload.message ? payload.message : '저장된 읽기 위치를 불러왔습니다.')
                )
              }

              return true
            },
            function () {
              // 저장 위치가 이 파일에 없으면(다른 EPUB로 바뀐 경우 등) 매번 실패하므로, 위치 없음으로 보고 다음 저장이 덮어쓰게 합니다.
              traceReader('restore-target-missing', { target: target.slice(0, 80) })
              serverPositionKey = target
              if (shouldShowMessage) {
                component.showSavePositionMessage('저장된 위치를 이 파일에서 찾지 못해 처음부터 표시합니다.')
              }
              return false
            }
          )
      })
      .then(function (restored) {
        if (rendition !== renditionInstance) {
          return false
        }
        hasResolvedSavedPosition = true
        if (component.errorMessage === POSITION_RESTORE_PENDING_MESSAGE) {
          component.errorMessage = ''
        }
        return restored
      })
      .catch(function (exception) {
        traceReader('restore-failed', {
          ms: Date.now() - restoreStartedAt,
          stale: rendition !== renditionInstance,
          message: String(exception && exception.message ? exception.message : exception).slice(0, 200),
        })
        if (rendition !== renditionInstance) {
          return false
        }
        if (!hasResolvedSavedPosition) {
          component.errorMessage = POSITION_RESTORE_PENDING_MESSAGE
          if (!restorePendingLocationKey) {
            restorePendingLocationKey = buildProgressKey(getCurrentProgressPayload(component))
          }
        }
        if (shouldShowMessage) {
          component.showSavePositionMessage(String(exception && exception.message ? exception.message : exception))
        } else {
          console.warn('page/books/[bookId]/read:restore-saved-position-skipped', {
            message: String(exception && exception.message ? exception.message : exception),
          })
        }

        return false
      })
      .finally(function () {
        if (rendition === renditionInstance) {
          isRestoringPosition = false
        }
      })
  }

  // 처음 위치 복원이 끝나지 않으면 리더를 다시 만들어 처음부터 열고, 저장 위치는 자동 저장 때 다시 불러옵니다.
  function restoreInitialPosition(component) {
    var timerId = 0
    var timeout = new Promise(function (resolve) {
      timerId = window.setTimeout(function () {
        resolve('timeout')
      }, INITIAL_RESTORE_TIMEOUT_MS)
    })

    return Promise.race([restoreSavedPosition(component, { silent: true }), timeout]).then(function (result) {
      window.clearTimeout(timerId)

      if (result !== 'timeout') {
        return result
      }

      console.warn('page/books/[bookId]/read:restore-timeout', {
        bookId: bookId,
        timeoutMs: INITIAL_RESTORE_TIMEOUT_MS,
      })
      traceReader('restore-timeout-rebuild', { timeoutMs: INITIAL_RESTORE_TIMEOUT_MS })
      isRestoringPosition = false
      discardRenderedBook()

      return renderBookBuffer(component, renderedBookBuffer).then(function () {
        traceReader('restore-timeout-rebuilt')
        component.errorMessage = POSITION_RESTORE_PENDING_MESSAGE
        restorePendingLocationKey = buildProgressKey(getCurrentProgressPayload(component))
        return false
      })
    })
  }

  function shouldSkipAutoSave(component) {
    if (
      !component
      || component.loading
      || component.loadingSavedPosition
      || component.savingPosition
      || component.positionConflictOpen
    ) {
      return true
    }

    if (!renditionInstance || isRestoringPosition || settingsRelayoutAnchor || autoSaveInFlight || isLeavingPage) {
      return true
    }

    return false
  }

  function runAutoSave(component) {
    if (shouldSkipAutoSave(component)) {
      return
    }

    if (!hasResolvedSavedPosition) {
      restoreSavedPosition(component, { silent: true, retry: true })
      return
    }

    autoSaveInFlight = true

    persistProgress(component, {
      silent: true,
      skipIfUnchanged: true,
    })
      .catch(function (exception) {
        console.warn('page/books/[bookId]/read:auto-save:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
      .finally(function () {
        autoSaveInFlight = false
      })
  }

  function startAutoSave(component) {
    if (autoSaveTimerId) {
      clearInterval(autoSaveTimerId)
    }

    autoSaveTimerId = setInterval(function () {
      runAutoSave(component)
    }, AUTO_SAVE_INTERVAL_MS)
  }

  function syncReaderFontSizeState(component, percent) {
    if (!component) {
      return
    }

    component.readerFontSizePercent = String(normalizeReaderFontSizePercent(percent))
  }

  function syncReaderPageTheme(theme) {
    var themeColorMeta = document.querySelector('meta[name="theme-color"]')
    var themeColor = '#ffffff'

    if (theme === 'sepia') {
      themeColor = '#f7f2e6'
    } else if (theme === 'night') {
      themeColor = '#161616'
    }

    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', themeColor)
    }

    if (document.documentElement) {
      document.documentElement.style.backgroundColor = themeColor
    }

    if (document.body) {
      document.body.style.backgroundColor = themeColor
    }
  }

  function syncReaderSettingsState(component, settings) {
    var normalizedSettings = normalizeReaderSettings(settings)

    if (!component) {
      return
    }

    syncReaderPageTheme(normalizedSettings.theme)

    component.readerTheme = normalizedSettings.theme
    component.readerFontSizePercent = String(normalizedSettings.fontSizePercent)
    component.readerFontFamily = normalizedSettings.fontFamily
    component.readerLineHeight = normalizedSettings.lineHeight
    component.readerPageMargin = normalizedSettings.pageMargin
  }

  function getReaderFontSizeIndex(percent) {
    var normalizedPercent = normalizeReaderFontSizePercent(percent)
    var index = 0

    for (index = 0; index < FONT_SIZE_OPTIONS.length; index += 1) {
      if (FONT_SIZE_OPTIONS[index] === normalizedPercent) {
        return index
      }
    }

    return FONT_SIZE_OPTIONS.indexOf(DEFAULT_FONT_SIZE_PERCENT)
  }

  /**
   * 리더 표시 설정을 EPUB 본문에 적용합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @param {types.ReaderSettings} settings 읽기 설정
   * @param {{ skipStorage?: boolean, skipLayoutSync?: boolean }=} options 적용 옵션
   * @returns {types.ReaderSettings} 적용한 읽기 설정
   */
  function readTopLocator() {
    var location =
      renditionInstance && typeof renditionInstance.currentLocation === 'function'
        ? renditionInstance.currentLocation()
        : null
    var cfi = location && location.start && location.start.cfi ? String(location.start.cfi) : ''
    var visibleTop = findVisibleTopPosition(cfi)

    return visibleTop ? visibleTop.locator : cfi
  }

  function waitForStableReaderHeight() {
    var container = renditionInstance && renditionInstance.manager ? renditionInstance.manager.container : null
    var startedAt = Date.now()
    var lastHeight = -1
    var stableFrames = 0

    return new Promise(function (resolve) {
      function check() {
        var height = container ? container.scrollHeight : 0

        stableFrames = height === lastHeight ? stableFrames + 1 : 0
        lastHeight = height

        if (!container || stableFrames >= 6 || Date.now() - startedAt >= DISPLAY_SETTLE_TIMEOUT_MS) {
          resolve()
          return
        }

        window.requestAnimationFrame(check)
      }

      window.requestAnimationFrame(check)
    })
  }

  // 글자 크기·줄 간격·여백을 바꾸면 본문 높이가 바뀌어도 스크롤 값은 그대로라, 읽던 문단을 다시 화면 맨 위로 맞춥니다.
  function keepTopLocatorAfterRelayout(component) {
    var token = (settingsRelayoutToken += 1)

    if (!settingsRelayoutAnchor) {
      return
    }

    prepareManualNavigation()

    waitForStableReaderHeight()
      .then(function () {
        if (token !== settingsRelayoutToken) {
          return
        }

        return settleDisplayedTarget(settingsRelayoutAnchor).then(function () {
          if (token !== settingsRelayoutToken) {
            return
          }

          settingsRelayoutAnchor = ''
          updateCurrentLocation(component, renditionInstance.currentLocation())
        })
      })
      .catch(function (exception) {
        settingsRelayoutAnchor = ''
        console.warn('page/books/[bookId]/read:settings-relayout:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
  }

  function applyReaderSettings(component, settings, options) {
    var normalizedSettings = normalizeReaderSettings(settings)
    var fontSizeValue = String(normalizedSettings.fontSizePercent) + '%'
    var keepPosition = !!(renditionInstance && component && !component.loading && (!options || !options.skipLayoutSync))

    traceReader('settings-apply', { settings: normalizedSettings, keepPosition: keepPosition })

    // 연달아 바꾸는 중이면 첫 변경 전 위치를 그대로 쓰고, 밀린 위치를 다시 기준으로 잡지 않습니다.
    if (keepPosition && !settingsRelayoutAnchor) {
      settingsRelayoutAnchor = readTopLocator()
    }

    syncReaderSettingsState(component, normalizedSettings)

    if (!options || !options.skipStorage) {
      storeReaderSettings(normalizedSettings)
    }

    if (renditionInstance && renditionInstance.themes && typeof renditionInstance.themes.fontSize === 'function') {
      renditionInstance.themes.fontSize(fontSizeValue)
    }

    applyReaderSettingsToRenderedContents(normalizedSettings)

    if (!options || !options.skipLayoutSync) {
      scheduleReaderLayoutSync(component, {
        frameCount: 3,
        delayMs: 260,
      })
    }

    if (keepPosition) {
      keepTopLocatorAfterRelayout(component)
    }

    return normalizedSettings
  }

  /**
   * 저장된 글자 크기를 리더 본문에 적용합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @param {number | string} percent 글자 크기 퍼센트
   * @param {{ skipStorage?: boolean, skipLayoutSync?: boolean }=} options 적용 옵션
   * @returns {number} 적용한 글자 크기 퍼센트
   */
  function applyReaderFontSize(component, percent, options) {
    var storedSettings = readStoredReaderSettings()
    var settings = normalizeReaderSettings({
      theme: component && component.readerTheme ? component.readerTheme : storedSettings.theme,
      fontSizePercent: percent,
      fontFamily: component && component.readerFontFamily ? component.readerFontFamily : storedSettings.fontFamily,
      lineHeight: component && component.readerLineHeight ? component.readerLineHeight : storedSettings.lineHeight,
      pageMargin: component && component.readerPageMargin ? component.readerPageMargin : storedSettings.pageMargin,
    })

    return applyReaderSettings(component, settings, options).fontSizePercent
  }

  function changeReaderFontSize(component, step) {
    var currentIndex = getReaderFontSizeIndex(component && component.readerFontSizePercent)
    var nextIndex = Math.max(0, Math.min(FONT_SIZE_OPTIONS.length - 1, currentIndex + step))

    if (nextIndex === currentIndex) {
      return
    }

    applyReaderFontSize(component, FONT_SIZE_OPTIONS[nextIndex])
  }

  function decreaseReaderFontSize(component) {
    changeReaderFontSize(component, -1)
  }

  function increaseReaderFontSize(component) {
    changeReaderFontSize(component, 1)
  }

  function resetReaderFontSize(component) {
    applyReaderFontSize(component, DEFAULT_FONT_SIZE_PERCENT)
  }

  function getComponentReaderSettings(component) {
    return normalizeReaderSettings({
      theme: component && component.readerTheme ? component.readerTheme : DEFAULT_READER_THEME,
      fontSizePercent:
        component && component.readerFontSizePercent ? component.readerFontSizePercent : DEFAULT_FONT_SIZE_PERCENT,
      fontFamily: component && component.readerFontFamily ? component.readerFontFamily : DEFAULT_READER_FONT_FAMILY,
      lineHeight: component && component.readerLineHeight ? component.readerLineHeight : DEFAULT_READER_LINE_HEIGHT,
      pageMargin: component && component.readerPageMargin ? component.readerPageMargin : DEFAULT_READER_PAGE_MARGIN,
    })
  }

  function setReaderTheme(component, theme) {
    var settings = getComponentReaderSettings(component)

    settings.theme = theme
    applyReaderSettings(component, settings)
  }

  function setReaderFontFamily(component, fontFamily) {
    var settings = getComponentReaderSettings(component)

    settings.fontFamily = fontFamily
    applyReaderSettings(component, settings)
  }

  function setReaderLineHeight(component, lineHeight) {
    var settings = getComponentReaderSettings(component)

    settings.lineHeight = lineHeight
    applyReaderSettings(component, settings)
  }

  function setReaderPageMargin(component, pageMargin) {
    var settings = getComponentReaderSettings(component)

    settings.pageMargin = pageMargin
    applyReaderSettings(component, settings)
  }

  function resetReaderSettings(component) {
    applyReaderSettings(component, getDefaultReaderSettings())
  }

  function buildReaderSettingsCss(settings) {
    var normalizedSettings = normalizeReaderSettings(settings)
    var cssRules = [
      'html{background:#ffffff !important;}',
      'body{background:#ffffff !important;color:#1c1917 !important;}',
      'a{color:#57534e !important;}',
    ]

    if (normalizedSettings.theme === 'sepia') {
      cssRules = [
        'html{background:#f7f2e6 !important;}',
        'body{background:#f7f2e6 !important;color:#33281f !important;}',
        'a{color:#79553b !important;}',
      ]
    }

    if (normalizedSettings.theme === 'night') {
      cssRules = [
        'html{background:#161616 !important;}',
        'body{background:#161616 !important;color:#e8e1d6 !important;}',
        'a{color:#d8b16d !important;}',
        'html body .booklog-read-aloud-active,html body .booklog-listen-active{background:rgba(216,177,109,0.2) !important;box-shadow:0 0 0 0.18rem rgba(216,177,109,0.1) !important;}',
      ]
    }

    if (normalizedSettings.fontFamily === 'sans') {
      cssRules.push(
        'body,body p,body li,body blockquote{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","Apple SD Gothic Neo","Malgun Gothic",sans-serif !important;}'
      )
    }

    if (normalizedSettings.fontFamily === 'serif') {
      cssRules.push(
        'body,body p,body li,body blockquote{font-family:Georgia,"Times New Roman","Noto Serif KR","Nanum Myeongjo",serif !important;}'
      )
    }

    if (normalizedSettings.lineHeight === 'relaxed') {
      cssRules.push(
        'body,body p,body div,body li,body blockquote,body section,body article{line-height:2.05 !important;}'
      )
    }

    if (normalizedSettings.lineHeight === 'loose') {
      cssRules.push(
        'body,body p,body div,body li,body blockquote,body section,body article{line-height:2.3 !important;}'
      )
    }

    if (normalizedSettings.pageMargin === 'narrow') {
      cssRules.push(
        'body{box-sizing:border-box !important;width:auto !important;max-width:none !important;min-width:0 !important;margin-left:0.75rem !important;margin-right:0.75rem !important;padding-left:0 !important;padding-right:0 !important;}'
      )
    }

    if (normalizedSettings.pageMargin === 'wide') {
      cssRules.push(
        'body{box-sizing:border-box !important;margin-left:0 !important;margin-right:0 !important;padding-left:3rem !important;padding-right:3rem !important;}'
      )
    }

    return cssRules.join('\n')
  }

  function applyReaderSettingsToDocument(doc, settings) {
    var styleElement = null
    var target = null

    if (!doc || !doc.createElement) {
      return
    }

    target = doc.head || doc.documentElement

    if (!target) {
      return
    }

    styleElement = doc.getElementById(READER_SETTINGS_STYLE_ID)

    if (!styleElement) {
      styleElement = doc.createElement('style')
      styleElement.id = READER_SETTINGS_STYLE_ID
      styleElement.type = 'text/css'
      target.appendChild(styleElement)
    }

    styleElement.textContent = buildReaderSettingsCss(settings)
  }

  function applyReaderSettingsToRenderedContents(settings) {
    getRenderedContentEntries().forEach(function (entry) {
      applyReaderSettingsToDocument(entry && entry.document ? entry.document : null, settings)
    })
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function escapeRegExp(value) {
    return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  function buildHighlightedTextHtml(value, query) {
    var text = normalizeText(value)
    var normalizedQuery = normalizeText(query)
    var html = ''
    var last = 0

    if (!normalizedQuery) {
      return escapeHtml(text)
    }

    // 원문에서 일치 위치를 찾은 뒤 조각마다 이스케이프해야, 따옴표·& 가 든 검색어도 강조되고 &amp; 같은 표기가 깨지지 않습니다.
    // 캡처 그룹이 있으면 두 번째 인자가 일치 위치가 아니게 되므로 묶지 않습니다.
    text.replace(new RegExp(escapeRegExp(normalizedQuery), 'gi'), function (match, offset) {
      html +=
        escapeHtml(text.slice(last, offset))
        + '<mark class="bg-transparent font-semibold text-stone-900 underline decoration-[#b68454] dark:text-stone-100 dark:decoration-[#d8b16d] decoration-[2px] underline-offset-[0.22em]">'
        + escapeHtml(match)
        + '</mark>'
      last = offset + match.length
      return match
    })

    return html + escapeHtml(text.slice(last))
  }

  function canUseReaderCache() {
    return !!window.indexedDB
  }

  function openReaderCacheDb() {
    return new Promise(function (resolve, reject) {
      var request = null
      var abandoned = false
      var timerId = 0

      if (!canUseReaderCache()) {
        resolve(null)
        return
      }

      request = window.indexedDB.open(READER_CACHE_DB_NAME, READER_CACHE_DB_VERSION)
      timerId = window.setTimeout(function () {
        abandoned = true
        resolve(null)
      }, READER_CACHE_OPEN_TIMEOUT_MS)

      request.onupgradeneeded = function (event) {
        var db = event.target.result
        var store = null

        if (!db.objectStoreNames.contains(READER_CACHE_STORE_NAME)) {
          store = db.createObjectStore(READER_CACHE_STORE_NAME, { keyPath: 'cacheKey' })
        } else {
          store = request.transaction.objectStore(READER_CACHE_STORE_NAME)
        }

        if (!store.indexNames.contains('lastOpenedAt')) {
          store.createIndex('lastOpenedAt', 'lastOpenedAt')
        }
      }

      request.onsuccess = function () {
        var db = request.result

        window.clearTimeout(timerId)
        db.onversionchange = function () {
          db.close()
        }

        if (abandoned) {
          db.close()
          return
        }

        resolve(db)
      }

      request.onblocked = function () {
        window.clearTimeout(timerId)
        abandoned = true
        resolve(null)
      }

      request.onerror = function () {
        window.clearTimeout(timerId)
        reject(request.error || new Error('IndexedDB를 열지 못했습니다.'))
      }
    })
  }

  function readCachedBookBuffer() {
    return openReaderCacheDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var transaction = null
        var store = null
        var request = null

        if (!db) {
          resolve(null)
          return
        }

        transaction = db.transaction(READER_CACHE_STORE_NAME, 'readonly')
        store = transaction.objectStore(READER_CACHE_STORE_NAME)
        request = store.get(readerCacheKey)

        request.onsuccess = function () {
          var cacheEntry = request.result || null

          cachedProgressLocations =
            cacheEntry && cacheEntry.buffer && cacheEntry.progressLocationsVersion === PROGRESS_LOCATIONS_CACHE_VERSION
              ? String(cacheEntry.progressLocations || '')
              : ''

          resolve(cacheEntry && cacheEntry.buffer ? cacheEntry.buffer : null)
        }

        request.onerror = function () {
          reject(request.error || new Error('EPUB 캐시를 읽지 못했습니다.'))
        }
      }).finally(function () {
        if (db) {
          db.close()
        }
      })
    })
  }

  function pruneReaderCache(store) {
    var request = store.index('lastOpenedAt').openKeyCursor(null, 'prev')
    var count = 0

    request.onsuccess = function () {
      var cursor = request.result

      if (!cursor) {
        return
      }

      count += 1

      if (count > READER_CACHE_LIMIT) {
        store.delete(cursor.primaryKey)
      }

      cursor.continue()
    }
  }

  function writeCachedBookBuffer(buffer) {
    return openReaderCacheDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var transaction = null
        var store = null
        var request = null

        if (!db || !buffer) {
          resolve()
          return
        }

        transaction = db.transaction(READER_CACHE_STORE_NAME, 'readwrite')
        store = transaction.objectStore(READER_CACHE_STORE_NAME)

        transaction.oncomplete = function () {
          resolve()
        }

        transaction.onerror = transaction.onabort = function () {
          reject(transaction.error || new Error('EPUB 캐시에 저장하지 못했습니다.'))
        }

        request = store.put({
          cacheKey: readerCacheKey,
          buffer: buffer,
          byteLength: Number(buffer.byteLength || 0),
          lastOpenedAt: Date.now(),
        })

        request.onsuccess = function () {
          pruneReaderCache(store)
        }
      }).finally(function () {
        if (db) {
          db.close()
        }
      })
    })
  }

  function touchCachedBookBuffer() {
    return openReaderCacheDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var transaction = null
        var store = null
        var request = null

        if (!db) {
          resolve()
          return
        }

        transaction = db.transaction(READER_CACHE_STORE_NAME, 'readwrite')
        store = transaction.objectStore(READER_CACHE_STORE_NAME)
        transaction.oncomplete = function () {
          resolve()
        }
        transaction.onabort = function () {
          reject(transaction.error || new Error('EPUB 캐시 갱신에 실패했습니다.'))
        }

        // 최근 순서가 그대로면 시각만 바꾸려고 EPUB 전체를 다시 읽고 쓰지 않습니다.
        request = store.index('lastOpenedAt').openKeyCursor(null, 'prev')
        request.onsuccess = function () {
          var cursor = request.result
          if (cursor && cursor.primaryKey === readerCacheKey) return

          var entryRequest = store.get(readerCacheKey)
          entryRequest.onsuccess = function () {
            var cacheEntry = entryRequest.result
            if (!cacheEntry || !cacheEntry.buffer) return

            cacheEntry.lastOpenedAt = Date.now()
            store.put(cacheEntry)
          }
        }
      }).finally(function () {
        if (db) {
          db.close()
        }
      })
    })
  }

  function deleteCachedBookBuffer() {
    return openReaderCacheDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var transaction = null

        if (!db) {
          resolve()
          return
        }

        transaction = db.transaction(READER_CACHE_STORE_NAME, 'readwrite')
        transaction.oncomplete = function () {
          resolve()
        }
        transaction.onerror = transaction.onabort = function () {
          reject(transaction.error || new Error('EPUB 캐시를 지우지 못했습니다.'))
        }
        transaction.objectStore(READER_CACHE_STORE_NAME).delete(readerCacheKey)
      }).finally(function () {
        if (db) {
          db.close()
        }
      })
    })
  }

  function writeCachedProgressLocations(serializedLocations) {
    return openReaderCacheDb().then(function (db) {
      if (!db) {
        return
      }

      return new Promise(function (resolve, reject) {
        var transaction = db.transaction(READER_CACHE_STORE_NAME, 'readwrite')
        var store = transaction.objectStore(READER_CACHE_STORE_NAME)
        var request = store.get(readerCacheKey)

        transaction.oncomplete = function () {
          resolve()
        }

        transaction.onerror = transaction.onabort = function () {
          reject(transaction.error || new Error('진행률 캐시에 저장하지 못했습니다.'))
        }

        request.onsuccess = function () {
          var cacheEntry = request.result || null

          if (!cacheEntry || !cacheEntry.buffer) {
            return
          }

          cacheEntry.progressLocationsVersion = PROGRESS_LOCATIONS_CACHE_VERSION
          cacheEntry.progressLocations = serializedLocations
          store.put(cacheEntry)
        }
      }).finally(function () {
        db.close()
      })
    })
  }

  function restoreCachedProgressLocations(component) {
    if (!cachedProgressLocations) {
      return
    }

    try {
      var locations = JSON.parse(cachedProgressLocations)
      var valid =
        Array.isArray(locations)
        && locations.length > 0
        && locations.every(function (locator) {
          return (
            typeof locator === 'string'
            && locator.indexOf('epubcfi(') === 0
            && locator.charAt(locator.length - 1) === ')'
            && !!bookInstance.spine.get(locator)
          )
        })

      if (!valid) {
        throw new Error('진행률 캐시의 위치 목록이 올바르지 않습니다.')
      }

      bookInstance.locations.load(locations)
      component.progressLocationsStatus = 'ready'
    } catch (exception) {
      cachedProgressLocations = ''
      console.warn('page/books/[bookId]/read:progress-locations-cache-skipped', {
        message: String(exception && exception.message ? exception.message : exception),
      })
    }
  }

  function fetchBookBuffer() {
    return fetch(readerUrl, {
      method: 'GET',
      credentials: 'same-origin',
    }).then(function (response) {
      console.debug('page/books/[bookId]/read:fetch-response', {
        ok: response.ok,
        status: response.status,
        contentType: response.headers.get('Content-Type') || '',
      })

      if (!response.ok) {
        throw new Error('EPUB 파일 응답이 올바르지 않습니다. status=' + response.status)
      }

      return response.arrayBuffer()
    })
  }

  function isAutoPagingSettling() {
    return Date.now() < settlingUntil
  }

  function setAutoPagingSettling() {
    settlingUntil = Date.now() + AUTO_PAGE_SETTLE_MS
  }

  /**
   * 자동 페이지 전환 의도 상태를 초기화합니다.
   * @returns {void}
   */
  function resetAutoPagingIntent() {
    intentDirection = ''
    intentStartedAt = 0
    window.clearTimeout(intentTimerId)
    intentTimerId = 0
  }

  /**
   * 예약된 자동 페이지 전환 검사와 상태를 초기화합니다.
   * @param {{ keepSettling?: boolean, keepRelease?: boolean, keepInFlight?: boolean }=} options 유지할 상태 옵션
   * @returns {void}
   */
  function resetAutoPagingState(options) {
    var keepSettling = !!(options && options.keepSettling)
    var keepRelease = !!(options && options.keepRelease)
    var keepInFlight = !!(options && options.keepInFlight)

    if (autoPagingCheckFrameId) {
      window.cancelAnimationFrame(autoPagingCheckFrameId)
      autoPagingCheckFrameId = 0
    }

    pendingAutoPagingDirection = ''
    resetAutoPagingIntent()

    if (!keepRelease) {
      releaseRequired = false
      releaseDirection = ''
    }

    if (!keepSettling) {
      settlingUntil = 0
    }

    if (!keepInFlight) {
      autoPagingGeneration += 1
      autoPagingInFlight = false
    }
  }

  /**
   * 수동 이동 전에 자동 페이지 전환 상태를 정리합니다.
   * @returns {void}
   */
  function prepareManualNavigation() {
    resetAutoPagingState()
    setAutoPagingSettling()
  }

  /**
   * 자동 페이지 전환에 사용할 스크롤 대상을 중복 없이 추가합니다.
   * @param {HTMLElement[]} targets 수집 중인 스크롤 대상 목록
   * @param {HTMLElement | null | undefined} target 검사할 DOM 요소
   */
  function appendAutoPagingTarget(targets, target) {
    if (!target || targets.indexOf(target) !== -1) {
      return
    }

    targets.push(target)
  }

  /**
   * 현재 리더에서 스크롤 이벤트를 받을 수 있는 후보들을 반환합니다.
   * @returns {HTMLElement[]} 자동 페이지 전환 후보 목록
   */
  function getAutoPagingTargets() {
    var targets = []
    var rootContainer = document.getElementById('epub-reader')
    var managerContainer = renditionInstance && renditionInstance.manager ? renditionInstance.manager.container : null

    appendAutoPagingTarget(targets, readerContainer)
    appendAutoPagingTarget(targets, rootContainer)
    appendAutoPagingTarget(targets, managerContainer)

    return targets
  }

  /**
   * 스크롤 앵커링을 끄고 상단 prepend 시 점프를 줄입니다.
   * @param {HTMLElement | null | undefined} target 적용할 DOM 요소
   */
  function disableScrollAnchoring(target) {
    if (!target || !target.style) {
      return
    }

    try {
      target.style.overflowAnchor = 'none'
    } catch (exception) {}
  }

  /**
   * 자동 페이지 전환 기준으로 쓸 수 있는 스크롤 컨테이너인지 확인합니다.
   * @param {HTMLElement | null | undefined} target 검사할 DOM 요소
   * @returns {boolean} 스크롤 판단에 사용할 수 있는지 여부
   */
  function isScrollableAutoPagingTarget(target) {
    var overflowY = ''

    if (!target || target.scrollHeight <= target.clientHeight) {
      return false
    }

    try {
      overflowY = window.getComputedStyle(target).overflowY || ''
    } catch (exception) {
      overflowY = ''
    }

    return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
  }

  /**
   * 자동 페이지 전환에 사용할 대표 스크롤 컨테이너를 고릅니다.
   * @returns {HTMLElement | null} 실제 판단 기준이 될 스크롤 컨테이너
   */
  function resolveAutoPagingTarget() {
    var targets = getAutoPagingTargets()
    var i = 0

    for (i = 0; i < targets.length; i += 1) {
      if (isScrollableAutoPagingTarget(targets[i])) {
        return targets[i]
      }
    }

    return targets.length ? targets[0] : null
  }

  /**
   * 현재 자동 페이지 전환 기준 컨테이너와 스크롤 위치 상태를 동기화합니다.
   * @returns {HTMLElement | null} 현재 기준 스크롤 컨테이너
   */
  function syncAutoPagingTarget() {
    var target = resolveAutoPagingTarget()

    if (!target) {
      return null
    }

    if (autoPagingTarget !== target) {
      lastContainerScrollTop = target.scrollTop || 0
    }

    autoPagingTarget = target
    readerContainer = target

    return target
  }

  /**
   * 예약된 리더 레이아웃 재동기화를 정리합니다.
   * @returns {void}
   */
  function resetScheduledReaderLayoutSync() {
    if (readerLayoutSyncFrameId) {
      window.cancelAnimationFrame(readerLayoutSyncFrameId)
      readerLayoutSyncFrameId = 0
    }

    if (readerLayoutSyncTimerId) {
      window.clearTimeout(readerLayoutSyncTimerId)
      readerLayoutSyncTimerId = 0
    }
  }

  /**
   * 현재 리더 레이아웃 기준으로 스크롤 컨테이너를 다시 맞춥니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @returns {void}
   */
  function syncReaderLayout(component) {
    var target = null

    getAutoPagingTargets().forEach(function (candidateTarget) {
      disableScrollAnchoring(candidateTarget)
    })
    target = syncAutoPagingTarget()

    if (target) {
      bindAutoPaging(component, target)
    }
  }

  /**
   * 최초 렌더 직후 늦게 커지는 본문 높이를 반영하기 위해 재측정을 예약합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @param {{ frameCount?: number, delayMs?: number }=} options 재측정 옵션
   * @returns {void}
   */
  function scheduleReaderLayoutSync(component, options) {
    var remainingFrames = options && typeof options.frameCount === 'number' ? Math.max(1, options.frameCount) : 2
    var delayMs = options && typeof options.delayMs === 'number' ? Math.max(0, options.delayMs) : 160

    resetScheduledReaderLayoutSync()

    function runOnNextFrame() {
      readerLayoutSyncFrameId = window.requestAnimationFrame(function () {
        if (remainingFrames > 1) {
          remainingFrames -= 1
          runOnNextFrame()
          return
        }

        readerLayoutSyncFrameId = 0
        syncReaderLayout(component)

        if (delayMs > 0) {
          readerLayoutSyncTimerId = window.setTimeout(function () {
            readerLayoutSyncTimerId = 0
            syncReaderLayout(component)
          }, delayMs)
        }
      })
    }

    runOnNextFrame()
  }

  /**
   * 현재 방향 기준으로 경계까지 남은 거리를 계산합니다.
   * @param {HTMLElement | null} target 현재 스크롤 컨테이너
   * @param {'next' | 'prev'} direction 이동 방향
   * @returns {number} 경계까지 남은 거리
   */
  function getDistanceToEdge(target, direction) {
    if (!target) {
      return Number.POSITIVE_INFINITY
    }

    if (direction === 'prev') {
      return Number(target.scrollTop || 0)
    }

    if (direction === 'next') {
      return Math.max(target.scrollHeight - (target.scrollTop + target.clientHeight), 0)
    }

    return Number.POSITIVE_INFINITY
  }

  /**
   * 자동 페이지 전환을 다시 허용할 만큼 경계에서 벗어났는지 확인합니다.
   * @param {HTMLElement | null} target 현재 스크롤 컨테이너
   * @returns {boolean} 재발동 가능한지 여부
   */
  function hasReleasedAutoPagingEdge(target) {
    if (!releaseRequired || !releaseDirection) {
      return true
    }

    return getDistanceToEdge(target, releaseDirection) > EDGE_RELEASE_DISTANCE
  }

  /**
   * 현재 위치가 자동 페이지 전환 트리거 범위인지 확인합니다.
   * @param {HTMLElement | null} target 현재 스크롤 컨테이너
   * @param {'next' | 'prev'} direction 이동 방향
   * @returns {boolean} 트리거 가능한 경계 근처인지 여부
   */
  function isWithinAutoPagingTrigger(target, direction) {
    return getDistanceToEdge(target, direction) <= EDGE_TRIGGER_DISTANCE
  }

  /**
   * 현재 위치가 자동 페이지 전환의 시작/끝 경계인지 확인합니다.
   * @param {'next' | 'prev'} direction 이동 방향
   * @returns {boolean} 더 이상 자동 이동하면 안 되는지 여부
   */
  function isAutoPagingBoundary(direction) {
    var spineItems =
      bookInstance && bookInstance.spine && bookInstance.spine.spineItems ? bookInstance.spine.spineItems : []
    var start = currentLocation && currentLocation.start ? currentLocation.start : null
    var end = currentLocation && currentLocation.end ? currentLocation.end : null
    var lastSpineIndex = spineItems.length ? spineItems.length - 1 : -1
    var startIndex = start && typeof start.index === 'number' ? start.index : null
    var endIndex = end && typeof end.index === 'number' ? end.index : startIndex
    var displayed = currentLocation && currentLocation.displayed ? currentLocation.displayed : null
    var startDisplayed = start && start.displayed ? start.displayed : null
    var page =
      displayed && typeof displayed.page === 'number'
        ? displayed.page
        : startDisplayed && typeof startDisplayed.page === 'number'
          ? startDisplayed.page
          : null
    var total =
      displayed && typeof displayed.total === 'number'
        ? displayed.total
        : startDisplayed && typeof startDisplayed.total === 'number'
          ? startDisplayed.total
          : null
    var progressPercent = Number(getProgressPercentFromLocator(start && start.cfi ? String(start.cfi) : ''))

    if (direction === 'prev') {
      if (startIndex === 0 && page === 1) {
        return true
      }

      if (startIndex === 0 && (progressPercent === 0 || !isFinite(progressPercent))) {
        return true
      }
    }

    if (direction === 'next') {
      if (lastSpineIndex >= 0 && endIndex === lastSpineIndex && page !== null && total !== null && page >= total) {
        return true
      }

      if (lastSpineIndex >= 0 && endIndex === lastSpineIndex && progressPercent === 100) {
        return true
      }
    }

    return false
  }

  /**
   * 자동 페이지 전환 완료 후 공통 상태를 마무리합니다.
   * @param {'next' | 'prev'} direction 이동 방향
   * @param {HTMLElement | null} target 현재 스크롤 컨테이너
   * @returns {void}
   */
  function finalizeAutoPagingTransition(direction, target) {
    var activeTarget = target || syncAutoPagingTarget()

    autoPagingInFlight = false
    releaseRequired = true
    releaseDirection = direction
    setAutoPagingSettling()
    resetAutoPagingIntent()

    if (activeTarget) {
      lastContainerScrollTop = activeTarget.scrollTop || 0
    }
  }

  // continuous 모드의 연결·위치 보정을 사용해 경계에서 추가 화면 이동이 생기지 않도록 합니다.
  function fillAdjacentSections(component, direction) {
    var manager = renditionInstance && renditionInstance.manager ? renditionInstance.manager : null
    var target = autoPagingTarget || syncAutoPagingTarget()
    var generation = autoPagingGeneration

    if (!renditionInstance || !target || autoPagingInFlight || isAutoPagingSettling()) {
      return
    }

    if (direction !== 'next' && direction !== 'prev') {
      return
    }

    if (isAutoPagingBoundary(direction)) {
      resetAutoPagingIntent()
      if (direction === 'next') {
        scheduleFinishPromptIfNeeded(component)
      }
      return
    }

    if (!manager || typeof manager.fill !== 'function') {
      return
    }

    autoPagingInFlight = true
    resetAutoPagingIntent()
    traceReader('edge-fill', { direction: direction })

    Promise.resolve()
      .then(function () {
        if (generation !== autoPagingGeneration) return
        return manager.fill()
      })
      .then(function () {
        if (generation !== autoPagingGeneration) return
        traceReader('edge-fill-done', { direction: direction })
        finalizeAutoPagingTransition(direction, syncAutoPagingTarget())
        console.debug('page/books/[bookId]/read:auto-page:requested', {
          direction: direction,
        })
      })
      .catch(function (exception) {
        if (generation !== autoPagingGeneration) return
        resetAutoPagingState()
        traceReader('edge-fill-failed', {
          direction: direction,
          message: String(exception && exception.message ? exception.message : exception).slice(0, 200),
        })
        console.warn('page/books/[bookId]/read:auto-page:failed', {
          direction: direction,
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
  }

  /**
   * 스크롤 연속 이벤트를 한 프레임으로 합쳐 자동 페이지 전환을 검사합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @param {'next' | 'prev'} direction 이동 방향
   * @returns {void}
   */
  function scheduleAutoPagingEvaluation(component, direction) {
    if (direction !== 'next' && direction !== 'prev') {
      return
    }

    pendingAutoPagingDirection = direction

    if (autoPagingCheckFrameId) {
      return
    }

    autoPagingCheckFrameId = window.requestAnimationFrame(function () {
      var queuedDirection = pendingAutoPagingDirection

      autoPagingCheckFrameId = 0
      pendingAutoPagingDirection = ''
      evaluateAutoPaging(component, queuedDirection)
    })
  }

  /**
   * 현재 스크롤 위치와 입력 방향을 바탕으로 자동 페이지 전환 여부를 평가합니다.
   * @param {any} component Alpine 컴포넌트 상태
   * @param {'next' | 'prev'} direction 이동 방향
   * @returns {void}
   */
  // 붙인 뒤에도 같은 끝에 그대로 있고 이웃 챕터가 여전히 없으면 붙지 않은 것이라, 큐가 비었을 때 간격을 두고 다시 시도합니다.
  function canRetryEdgeAttach(target, direction) {
    var manager = renditionInstance && renditionInstance.manager ? renditionInstance.manager : null
    var edgeView = null

    if (!manager || !manager.views || !manager.q || releaseDirection !== direction) {
      return false
    }

    edgeView = direction === 'prev' ? manager.views.first() : manager.views.last()

    if (
      getDistanceToEdge(target, direction) > 1
      || !edgeView
      || !edgeView.section
      || !(direction === 'prev' ? edgeView.section.prev() : edgeView.section.next())
      || manager.q.running
      || manager.q.length()
      || Date.now() - lastEdgeRetryAt < EDGE_RETRY_INTERVAL_MS
    ) {
      return false
    }

    lastEdgeRetryAt = Date.now()
    traceReader('edge-retry', { direction: direction })
    return true
  }

  function evaluateAutoPaging(component, direction) {
    var target = autoPagingTarget || syncAutoPagingTarget()

    if (!target || (direction !== 'next' && direction !== 'prev')) {
      resetAutoPagingIntent()
      return
    }

    if (component.loading || isRestoringPosition || autoPagingInFlight || isAutoPagingSettling()) {
      traceEdgeSkip(target, direction, {
        loading: !!component.loading,
        restoring: isRestoringPosition,
        inFlight: autoPagingInFlight,
        settling: isAutoPagingSettling(),
      })
      resetAutoPagingIntent()
      if (getDistanceToEdge(target, direction) <= 1) {
        intentTimerId = window.setTimeout(function () {
          intentTimerId = 0
          scheduleAutoPagingEvaluation(component, direction)
        }, AUTO_PAGE_SETTLE_MS)
      }
      return
    }

    if (releaseRequired) {
      if (!hasReleasedAutoPagingEdge(target) && !canRetryEdgeAttach(target, direction)) {
        traceEdgeSkip(target, direction, { releaseRequired: true, releaseDirection: releaseDirection })
        resetAutoPagingIntent()
        return
      }

      releaseRequired = false
      releaseDirection = ''
    }

    if (!isWithinAutoPagingTrigger(target, direction)) {
      if (intentDirection === direction) {
        resetAutoPagingIntent()
      }

      return
    }

    if (intentDirection !== direction) {
      intentDirection = direction
      intentStartedAt = Date.now()
      // 끝에 닿으면 더 스크롤되지 않아 다음 scroll 이벤트가 오지 않으므로, 머문 시간을 따로 확인합니다.
      intentTimerId = window.setTimeout(function () {
        intentTimerId = 0
        scheduleAutoPagingEvaluation(component, direction)
      }, EDGE_INTENT_MS + 20)
      return
    }

    if (Date.now() - intentStartedAt < EDGE_INTENT_MS) {
      return
    }

    fillAdjacentSections(component, direction)
  }

  function bindAutoPaging(component, target) {
    if (!target) {
      return
    }

    if (boundAutoPagingTarget === target && boundAutoPagingHandler) {
      return
    }

    if (boundAutoPagingTarget && boundAutoPagingHandler) {
      boundAutoPagingTarget.removeEventListener('scroll', boundAutoPagingHandler)
    }

    boundAutoPagingTarget = target
    readerContainer = target
    lastContainerScrollTop = target.scrollTop || 0

    boundAutoPagingHandler = function () {
      var currentScrollTop = boundAutoPagingTarget ? boundAutoPagingTarget.scrollTop || 0 : 0
      var direction = ''

      markReadingSessionActivity(component)
      scheduleReadingAnchorCapture()

      if (currentScrollTop > lastContainerScrollTop) {
        direction = 'next'
      } else if (currentScrollTop < lastContainerScrollTop) {
        direction = 'prev'
      }

      lastContainerScrollTop = currentScrollTop

      if (direction) {
        scheduleAutoPagingEvaluation(component, direction)
      }
    }

    target.addEventListener('scroll', boundAutoPagingHandler, { passive: true })

    if (!target.__booklogEdgeWheelBound) {
      target.__booklogEdgeWheelBound = true
      target.addEventListener('wheel', handleEdgeWheel, { passive: true })
    }
  }

  // 끝에서 계속 굴려도 scroll 이벤트가 생기지 않아, 휠 방향으로 앞뒤 챕터 붙이기를 확인합니다.
  function handleEdgeWheel(event) {
    var target = boundAutoPagingTarget
    var direction = event.deltaY < 0 ? 'prev' : event.deltaY > 0 ? 'next' : ''

    wheelDistance += Number(event.deltaY) || 0

    if (direction && target && activeComponent && getDistanceToEdge(target, direction) <= 1) {
      scheduleAutoPagingEvaluation(activeComponent, direction)
    }
  }

  function startProgressLocationGeneration(component) {
    var locations = bookInstance && bookInstance.locations ? bookInstance.locations : null
    var generationStartedAt = Date.now()

    function handleReady() {
      traceReader('progress-locations-ready', {
        ms: Date.now() - generationStartedAt,
        cached: component.progressLocationsStatus === 'ready',
      })
      component.progressLocationsStatus = 'ready'
      syncCurrentProgressState(component)

      if (readingSessionStartProgress) {
        readingSessionStartProgress.progressPercent = getProgressPercentFromLocator(readingSessionStartProgress.locator)
      }

      scheduleFinishPromptIfNeeded(component)

      persistProgress(component, {
        silent: true,
        skipIfUnchanged: false,
      }).catch(function (exception) {
        console.warn('page/books/[bookId]/read:progress-locations-save:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })

      saveReadingSessionCheckpoint(component, {
        final: true,
      }).catch(function (exception) {
        console.warn('page/books/[bookId]/read:progress-locations-session-save:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
    }

    function handleFailure(exception) {
      traceReader('progress-locations-failed', {
        message: String(exception && exception.message ? exception.message : exception).slice(0, 200),
      })
      component.progressLocationsStatus = 'failed'
      console.warn('page/books/[bookId]/read:progress-locations:failed', {
        message: String(exception && exception.message ? exception.message : exception),
      })
    }

    if (component.progressLocationsStatus === 'ready') {
      handleReady()
      return
    }

    if (!locations || typeof locations.generate !== 'function') {
      handleFailure(new Error('EPUB 진행률 위치를 생성할 수 없습니다.'))
      return
    }

    window.requestAnimationFrame(function () {
      window.setTimeout(function () {
        var generationPromise = null

        try {
          generationPromise = locations.generate(PROGRESS_LOCATION_BREAK)
        } catch (exception) {
          handleFailure(exception)
          return
        }

        Promise.resolve(generationPromise)
          .then(function () {
            handleReady()

            bookCacheWritePromise
              .then(function () {
                return writeCachedProgressLocations(locations.save())
              })
              .catch(function (exception) {
                console.warn('page/books/[bookId]/read:progress-locations-cache-write-skipped', {
                  message: String(exception && exception.message ? exception.message : exception),
                })
              })
          })
          .catch(handleFailure)
      }, 0)
    })
  }

  function renderDownloadedBook(component) {
    return fetchBookBuffer().then(function (buffer) {
      bookCacheWritePromise = writeCachedBookBuffer(buffer).catch(function (exception) {
        console.warn('page/books/[bookId]/read:cache-write-skipped', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
      return renderBookBuffer(component, buffer)
    })
  }

  function discardRenderedBook() {
    var container = document.getElementById('epub-reader')

    traceReader('book-discard', null, { caller: true })

    try {
      if (renditionInstance) {
        renditionInstance.destroy()
      }
      if (bookInstance) {
        bookInstance.destroy()
      }
    } catch (exception) {}

    renditionInstance = null
    bookInstance = null

    if (container) {
      container.innerHTML = ''
    }
  }

  // epub.js는 그림 최대 높이를 본문 높이의 95%로 정하는데, 본문이 높이 100% 상자뿐인 그림 페이지는 그 값이 0이 되어 그림이 사라집니다.
  function restoreCollapsedImages(doc) {
    var win = doc.defaultView
    var container = renditionInstance && renditionInstance.manager ? renditionInstance.manager.container : null
    var screenHeight = container && container.clientHeight ? container.clientHeight : window.innerHeight

    if (!win || !screenHeight) {
      return
    }

    var pictureOnly = !!doc.body && String(doc.body.textContent || '').replace(/\s+/g, '').length < 40
    var fixes = { collapsed: 0, pictureOnly: 0, svg: 0 }

    Array.prototype.forEach.call(doc.querySelectorAll('img, svg'), function (image) {
      var maxHeight = parseFloat(win.getComputedStyle(image).maxHeight)

      // 그림만 있는 페이지는 epub.js가 접힌 본문 높이로 최대 높이를 정해, 그림이 몇 px로 줄어듭니다.
      if (maxHeight === 0 || (pictureOnly && maxHeight < screenHeight * 0.5)) {
        fixes[maxHeight === 0 ? 'collapsed' : 'pictureOnly'] += 1
        image.style.setProperty('max-height', Math.round(screenHeight * 0.95) + 'px', 'important')
      }
    })

    // 높이 100% 상자에 둔 SVG 표지는 본문 높이를 내용에 맞추면 높이가 거의 0이 되어, viewBox 비율로 높이를 정합니다.
    Array.prototype.forEach.call(doc.querySelectorAll('svg[viewBox]'), function (svg) {
      var box = svg.getBoundingClientRect()
      var viewBox = String(svg.getAttribute('viewBox') || '')
        .trim()
        .split(/[\s,]+/)
        .map(Number)

      if (box.height >= 50 || box.width <= 0 || viewBox.length !== 4 || !(viewBox[2] > 0) || !(viewBox[3] > 0)) {
        return
      }

      fixes.svg += 1
      svg.style.setProperty(
        'height',
        Math.round(Math.min(screenHeight * 0.95, (box.width * viewBox[3]) / viewBox[2])) + 'px',
        'important'
      )
    })

    if ((fixes.collapsed || fixes.pictureOnly || fixes.svg) && isReaderTraceOn()) {
      var fixedView = renditionInstance.manager.views.all().find(function (candidate) {
        return candidate.contents && candidate.contents.document === doc
      })

      traceReader(
        'image-height-fix',
        Object.assign({ index: fixedView && fixedView.section ? fixedView.section.index : -1 }, fixes)
      )
    }
  }

  function renderBookBuffer(component, buffer) {
    console.debug('page/books/[bookId]/read:fetch-buffer', {
      byteLength: buffer && buffer.byteLength ? buffer.byteLength : 0,
    })

    renderedBookBuffer = buffer
    bookInstance = window.ePub(buffer)
    renditionInstance = bookInstance.renderTo('epub-reader', {
      width: '100%',
      height: '100%',
      manager: 'continuous',
      flow: 'scrolled',
      // 빠른 관성 스크롤이 챕터 끝에 닿아 끊기기 전에 다음 챕터를 붙이도록 기본 500px보다 넉넉히 둡니다.
      offset: CHAPTER_PRELOAD_OFFSET_PX,
      allowScriptedContent: false,
    })
    var startedRendition = renditionInstance
    var display = startedRendition.display

    // 화면 전체를 다시 그리는 모든 경로(이동·복원·화면 크기 변화)를 호출 경로와 함께 남깁니다.
    startedRendition.display = function (target) {
      var startedAt = Date.now()
      var label = String(target === undefined || target === null ? '' : target).slice(0, 100)

      if (!window.booklogReaderDiagnostics || !window.booklogReaderDiagnostics.isEnabled()) {
        return display.apply(this, arguments)
      }

      traceReader('display-start', { target: label }, { caller: true })

      return Promise.resolve(display.apply(this, arguments)).then(
        function (location) {
          traceReader('display-done', { target: label, ms: Date.now() - startedAt })
          return location
        },
        function (exception) {
          traceReader('display-failed', {
            target: label,
            ms: Date.now() - startedAt,
            message: String(exception && exception.message ? exception.message : exception).slice(0, 200),
          })
          throw exception
        }
      )
    }
    var lastTracedSection = null

    startedRendition.on('relocated', function (location) {
      var start = location && location.start ? location.start : null

      if (start && start.index === lastTracedSection) {
        return
      }

      lastTracedSection = start ? start.index : null
      traceReader('relocated', {
        index: start ? start.index : -1,
        href: start ? String(start.href || '') : '',
        cfi: start ? String(start.cfi || '').slice(0, 80) : '',
      })
    })
    Promise.resolve(startedRendition.started).then(function () {
      patchContinuousViews(startedRendition.manager)
    })
    applyReaderSettings(component, readStoredReaderSettings(), {
      skipStorage: true,
      skipLayoutSync: true,
    })

    getAutoPagingTargets().forEach(function (target) {
      disableScrollAnchoring(target)
    })

    renditionInstance.hooks.content.register(function (contents) {
      var doc = contents && contents.document ? contents.document : null

      if (!doc) {
        return
      }

      upsertRenderedContentEntry(contents)
      applyReaderSettingsToDocument(doc, getComponentReaderSettings(component))
      bindContentSelectionCapture(component, contents)
      bindNoteReferencePopup(component, contents)
      bindUserScrollTracking(doc)

      // 스크롤 방식에서는 챕터 높이가 내용을 따르므로, html·body의 % 높이를 그대로 두면 그 안의 % 높이 상자가 0이 됩니다.
      if (doc.documentElement && doc.documentElement.style) {
        doc.documentElement.style.setProperty('overflow-anchor', 'none', 'important')
        doc.documentElement.style.setProperty('height', 'auto', 'important')
      }

      if (doc.body && doc.body.style) {
        doc.body.style.setProperty('overflow-anchor', 'none', 'important')
        doc.body.style.setProperty('height', 'auto', 'important')
      }

      restoreCollapsedImages(doc)

      if (readAloudPrepared) {
        annotateReadableTextNodes(doc.body || doc)
        ensureReadAloudStyle(doc)
      }

      scheduleReaderLayoutSync(component, {
        frameCount: 2,
        delayMs: 180,
      })
    })

    renditionInstance.on('selected', function (cfiRange, contents) {
      scheduleSelectedHighlightSync(component, contents, cfiRange)
    })

    renditionInstance.on('relocated', function (location) {
      var target = null

      target = syncAutoPagingTarget()
      if (target) {
        bindAutoPaging(component, target)
      }
      updateCurrentLocation(component, location)
    })

    // 깨진 EPUB은 epub.js가 ready를 끝내지 않고 openFailed만 알려, 기다리지 않고 실패로 넘깁니다.
    return new Promise(function (resolve, reject) {
      bookInstance.on('openFailed', function () {
        reject(new Error('EPUB 파일을 열지 못했습니다.'))
      })
      bookInstance.ready.then(resolve, reject)
    }).then(function () {
      restoreCachedProgressLocations(component)

      try {
        registerTocItems(bookInstance.navigation && bookInstance.navigation.toc ? bookInstance.navigation.toc : [])
        syncTocState(
          component,
          bookInstance.navigation && bookInstance.navigation.toc ? bookInstance.navigation.toc : []
        )
      } catch (exception) {}

      return renditionInstance.display().then(function (location) {
        refillSectionsAfterMove()
        syncReaderLayout(component)
        scheduleReaderLayoutSync(component, {
          frameCount: 2,
          delayMs: 180,
        })
        updateCurrentLocation(component, location || renditionInstance.currentLocation())
      })
    })
  }

  function init(component) {
    var container = document.getElementById('epub-reader')

    activeComponent = component
    bindUserScrollTracking(document)

    syncReaderFontSizeState(component, readStoredReaderFontSizePercent())
    syncReaderSettingsState(component, readStoredReaderSettings())
    // 새로고침하면 지금 항목이 이미 보호 항목이라, 또 쌓으면 뒤로가기마다 리더가 다시 열립니다.
    if (!(window.history.state && window.history.state.readerSaveGuard)) {
      window.history.pushState({ readerSaveGuard: true }, '', window.location.href)
    }
    window.addEventListener('popstate', handlePopState)
    window.addEventListener('pageshow', handlePageShow)
    bindReadingSessionActivityTracking(component)
    bindScreenWakeLock(component)

    window.addEventListener('beforeunload', function () {
      sendReadingSessionBeacon(activeComponent)
      stopSpeechPlayback(activeComponent, {
        keepMessage: true,
      })
    })

    window.addEventListener('pagehide', function () {
      persistProgressOnHide(activeComponent)
      sendReadingSessionBeacon(activeComponent)
    })

    if (!container || !window.ePub) {
      component.loading = false
      component.errorMessage = 'EPUB 뷰어를 불러오지 못했습니다.'
      return
    }

    console.debug('page/books/[bookId]/read:init', {
      bookId: bookId,
      readerUrl: readerUrl,
      readerCacheKey: readerCacheKey,
    })

    readerContainer = container
    var initStartedAt = Date.now()

    if (window.booklogReaderDiagnostics) {
      window.booklogReaderDiagnostics.setSnapshot(readerDiagnosticState)
    }
    traceReader('reader-init', { online: navigator.onLine })

    Promise.resolve()
      .then(function () {
        return readCachedBookBuffer()
      })
      .catch(function (exception) {
        console.warn('page/books/[bookId]/read:cache-read-skipped', {
          message: String(exception && exception.message ? exception.message : exception),
        })

        return null
      })
      .then(function (cachedBuffer) {
        if (cachedBuffer) {
          console.debug('page/books/[bookId]/read:cache-hit', {
            bookId: bookId,
            cacheKey: readerCacheKey,
          })
          traceReader('book-cache-hit', { ms: Date.now() - initStartedAt, bytes: cachedBuffer.byteLength || 0 })

          bookCacheWritePromise = touchCachedBookBuffer().catch(function () {})
          return renderBookBuffer(component, cachedBuffer).catch(function (exception) {
            // 기기에 남은 파일이 깨졌으면 매번 같은 실패를 반복하므로, 지우고 서버에서 한 번 더 받습니다.
            console.warn('page/books/[bookId]/read:cache-render-failed', {
              message: String(exception && exception.message ? exception.message : exception),
            })
            discardRenderedBook()
            cachedProgressLocations = ''
            return deleteCachedBookBuffer()
              .catch(function () {})
              .then(function () {
                return renderDownloadedBook(component)
              })
          })
        }

        console.debug('page/books/[bookId]/read:cache-miss', {
          bookId: bookId,
          cacheKey: readerCacheKey,
        })
        traceReader('book-cache-miss', { ms: Date.now() - initStartedAt })

        return renderDownloadedBook(component)
      })
      .then(function () {
        component.loadingSavedPosition = true
        traceReader('book-rendered', { ms: Date.now() - initStartedAt })

        return restoreInitialPosition(component).finally(function () {
          component.loadingSavedPosition = false
        })
      })
      .then(function () {
        refillSectionsAfterMove()
        component.loading = false
        component.bookReady = true
        scheduleFinishPromptIfNeeded(component)
        startAutoSave(component)
        startReadingSession(component)
        startProgressLocationGeneration(component)
        restoreSavedHighlightAnnotations()
        traceReader('reader-ready', { ms: Date.now() - initStartedAt })
        console.debug('page/books/[bookId]/read:rendered', {
          bookId: bookId,
        })
      })
      .catch(function (exception) {
        component.loading = false
        component.errorMessage = String(exception && exception.message ? exception.message : exception)
        traceReader('reader-failed', { ms: Date.now() - initStartedAt, message: component.errorMessage.slice(0, 200) })
        console.error('page/books/[bookId]/read:failed', {
          message: component.errorMessage,
        })
      })
  }

  function startReadAloud(component) {
    var synth = getSpeechSynthesisInstance()

    prepareReadAloud(component)

    if (!component || !synth) {
      if (component) {
        component.readAloudMessage = '이 브라우저는 책 듣기 기능을 지원하지 않습니다.'
      }
      return
    }

    if (!component.readAloudVoices.length) {
      syncSpeechVoices(component)
    }

    if (!component.readAloudVoices.length) {
      component.readAloudMessage = '사용 가능한 한국어 음성을 찾지 못했습니다.'
      return
    }

    stopSpeechPlayback(component, {
      keepMessage: true,
    })
    resumeFollowNow()

    component.readAloudBusy = true
    component.readAloudPlaying = false
    component.readAloudMessage = '현재 챕터를 준비하는 중입니다.'
    speechActiveToken += 1
    speechCurrentComponent = component
    var currentToken = speechActiveToken

    buildReadAloudQueue(component)
      .then(function (queue) {
        if (speechCurrentComponent !== component || currentToken !== speechActiveToken) {
          return
        }

        speechQueue = queue
        speechQueueIndex = 0
        speakQueueItem(component, currentToken)
      })
      .catch(function (exception) {
        if (currentToken !== speechActiveToken) return
        resetReadAloudState(component, {
          keepMessage: true,
        })
        component.readAloudMessage = String(exception && exception.message ? exception.message : exception)
      })
  }

  function startCloudAudio(component, fromBeginning) {
    var progress = getCurrentProgressPayload(component)
    var section = bookInstance && progress.href ? bookInstance.section(progress.href) : null
    if (!section || !window.booklogAudio) {
      component.cloudAudioMessage = '리더가 준비된 후 다시 시도해 주세요.'
      return
    }
    stopBrowserSpeech(component, { keepMessage: true })
    resumeFollowNow()
    window.booklogAudio.start(component, section.index, !!fromBeginning)
  }

  function goToListeningPosition(component) {
    var anchor = window.booklogAudio ? window.booklogAudio.currentAnchor() : null
    var section = anchor && bookInstance && bookInstance.spine ? bookInstance.spine.get(anchor.sectionIndex) : null
    if (!section || !renditionInstance) {
      component.cloudAudioMessage = '듣는 위치를 아직 확인하지 못했습니다.'
      return
    }
    component.readAloudOpen = false
    component.loading = true
    traceReader('listen-go-to-position', { index: anchor.sectionIndex })
    resumeFollowNow()
    prepareManualNavigation()
    Promise.resolve(section.load(bookInstance.load.bind(bookInstance)))
      .then(function () {
        var cfi = ''
        // 인라인 태그로 나뉜 문장은 긴 검색어가 맞지 않아, 문장 앞부분을 점점 짧게 줄여 가며 찾습니다.
        ;[24, 14, 8].some(function (length) {
          var query = anchor.text.slice(0, length).trim()
          var found = query ? section.find(query) || [] : []
          cfi = found.length ? String(found[0].cfi || '') : ''
          return !!cfi
        })
        markProgrammaticScroll()
        return displayAt(cfi || section.href)
      })
      .then(function () {
        markProgrammaticScroll()
        resumeFollowNow()
        component.loading = false
      })
      .catch(function (exception) {
        component.loading = false
        console.error('page/books/[bookId]/read:goto-listening-position:failed', {
          message: String(exception && exception.message ? exception.message : exception),
          sectionIndex: anchor.sectionIndex,
        })
      })
      .finally(function () {
        try {
          section.unload()
        } catch (exception) {}
      })
  }

  function clearListeningHighlight() {
    if (listeningFollow.node) listeningFollow.node.classList.remove('booklog-listen-active')
    listeningFollow = { key: '', node: null, openedSection: -1, deferred: false }
  }

  function findListeningNode(doc, key) {
    if (!doc || doc.__booklogMissingSentence === key) return null

    var nodes = collectReadableTextNodes(doc.body || doc)
    var previous = listeningFollow.node ? nodes.indexOf(listeningFollow.node) : -1
    // 같은 문장이 여러 번 나오는 책도 있어, 직전에 강조한 문단부터 뒤쪽으로 먼저 찾습니다.
    var ordered = previous >= 0 ? nodes.slice(previous).concat(nodes.slice(0, previous)) : nodes
    var match = ordered.find(function (node) {
      return getReadableText(node).replace(/\s+/g, '').indexOf(key) >= 0
    })
    if (match || !doc.body) return match || null

    // 같은 문장을 매초 다시 찾지 않되, 본문이나 각주가 바뀌면 일시정지 중에도 다시 찾습니다.
    if (!doc.__booklogMissingSentence) {
      var observer = new MutationObserver(function () {
        observer.disconnect()
        doc.__booklogMissingSentence = ''
      })
      observer.observe(doc, {
        subtree: true,
        childList: true,
        characterData: true,
        attributeFilter: ['href', 'data-booklog-note-href'],
      })
    }
    doc.__booklogMissingSentence = key
    return null
  }

  // AI 오디오북이 읽는 문단을 강조하고, 로컬 읽어주기와 같은 규칙으로 보고 있던 사용자만 화면을 따라 옮깁니다.
  function followListeningPosition() {
    var component = activeComponent
    var anchor =
      component && component.cloudAudioSession && window.booklogAudio ? window.booklogAudio.currentAnchor() : null
    var key = anchor && anchor.text ? anchor.text.replace(/\s+/g, '').slice(0, 16) : ''
    if (!key || !bookInstance || !bookInstance.spine) {
      if (listeningFollow.node || listeningFollow.key) clearListeningHighlight()
      return
    }
    var followKey = anchor.sectionIndex + ':' + key
    // 멀리 스크롤해 챕터 화면이 내려졌다 다시 그려지면 강조한 문단이 사라지므로, 같은 문장이어도 새 화면에서 다시 찾습니다.
    if (listeningFollow.key === followKey && listeningFollow.node && listeningFollow.node.isConnected) {
      revealDeferredFollow(listeningFollow, FOLLOW_TARGET_TOP_RATIO)
      return
    }
    var paused = isFollowPaused()
    var watching = !paused && (!listeningFollow.node || isNodeOnScreen(listeningFollow.node))
    var section = bookInstance.spine.get(anchor.sectionIndex)
    var view =
      renditionInstance && renditionInstance.manager
        ? renditionInstance.manager.views.all().find(function (candidate) {
            return candidate.section && candidate.section.index === anchor.sectionIndex && candidate.contents
          })
        : null
    var node = view ? findListeningNode(view.contents.document, key) : null
    if (!node) {
      // 다음 챕터로 넘어갔는데 아직 화면에 없으면, 보고 있던 경우에만 한 번 그 챕터를 엽니다.
      if (!view && watching && section && listeningFollow.openedSection !== anchor.sectionIndex) {
        listeningFollow.openedSection = anchor.sectionIndex
        traceReader('listen-follow-open-section', { index: anchor.sectionIndex })
        prepareManualNavigation()
        markProgrammaticScroll()
        displayAt(section.href)
          .then(markProgrammaticScroll)
          .catch(function () {})
      }
      return
    }
    var target = findHighlightTarget(node) || node
    if (listeningFollow.node && listeningFollow.node !== target) {
      listeningFollow.node.classList.remove('booklog-listen-active')
    }
    ensureReadAloudStyle(target.ownerDocument)
    target.classList.add('booklog-listen-active')
    listeningFollow = { key: followKey, node: target, openedSection: -1, deferred: paused }
    revealFollowedNode(target, watching, FOLLOW_TARGET_TOP_RATIO)
  }

  function toggleCloudAudio(component) {
    if (window.booklogAudio && window.booklogAudio.toggle()) return
    startCloudAudio(component, false)
  }

  function startCloudAudioAtReadingPosition(component) {
    var progress = getCurrentProgressPayload(component)
    var section = bookInstance && progress.href ? bookInstance.section(progress.href) : null
    if (!section || !window.booklogAudio) {
      component.cloudAudioMessage = '리더가 준비된 후 다시 시도해 주세요.'
      return
    }
    stopBrowserSpeech(component, { keepMessage: true })
    window.booklogAudio.stop()
    // 기준 문장을 찾는 동안 iOS가 사용자 동작을 잊으므로, 누른 순간 재생 권한부터 얻어 둡니다.
    window.booklogAudio.unlock()
    resumeFollowNow()
    component.cloudAudioBusy = true
    component.cloudAudioMessage = ''
    buildReadAloudQueue(component)
      .then(function (queue) {
        var anchor = ''
        var first = queue[0]
        var start = findVisibleSentenceStart(first.text, first.visibleOffset || 0)
        // 화면 첫 문단이 이전 페이지에서 이어진 경우, 안 보이는 앞부분이 아니라 화면 안의 첫 문장부터 듣게 합니다.
        var texts = queue.map(function (item) {
          return item.text
        })
        if (start > 0) texts[0] = first.text.slice(start)
        else if (start < 0 && texts.length > 1) texts.shift()
        // 짧은 제목·대사만으로는 같은 문장이 여러 구간에 있을 수 있어 40자 이상 모읍니다.
        for (var index = 0; index < texts.length && anchor.replace(/\s+/g, '').length < 40; index += 1) {
          anchor += ' ' + texts[index]
        }
        component.cloudAudioBusy = false
        window.booklogAudio.start(component, section.index, true, normalizeText(anchor).slice(0, 200))
      })
      .catch(function () {
        component.cloudAudioBusy = false
        // 그림만 있는 페이지처럼 기준 문장이 없으면 현재 챕터에서 시작하고, 낭독 구간이 없으면 다음 본문 챕터로 넘어갑니다.
        window.booklogAudio.start(component, section.index, true)
      })
  }

  function audioChapterLabel(sectionIndex) {
    if (!bookInstance || !bookInstance.spine) return ''
    // 한 챕터를 여러 파일로 나눈 책은 뒤쪽 파일이 목차에 없어, 가장 가까운 앞쪽 목차 이름을 씁니다.
    for (var index = sectionIndex; index >= 0; index -= 1) {
      var section = bookInstance.spine.get(index)
      var label = section ? getChapterLabelForSection(section) : ''
      if (label) return label
    }
    return ''
  }

  function stopReadAloud(component) {
    stopSpeechPlayback(component, {
      keepMessage: true,
    })

    if (component) {
      component.readAloudMessage = '책 듣기를 멈췄습니다.'
    }
  }

  function performSearch(component) {
    var query = normalizeText(component.searchQuery)
    var spineItems = null
    var resultsBySection = []
    var searchPromises = []
    var token = 0

    if (!query) {
      component.searchResults = []
      component.searchMessage = '검색어를 입력해 주세요.'
      return
    }

    if (!bookInstance || !bookInstance.spine) {
      component.searchResults = []
      component.searchMessage = '리더가 아직 준비되지 않았습니다.'
      return
    }

    spineItems = bookInstance.spine.spineItems || []

    if (!spineItems.length) {
      component.searchResults = []
      component.searchMessage = '검색할 본문이 없습니다.'
      return
    }

    // 늦게 끝난 이전 검색이 새 검색 결과를 덮지 않도록, 마지막 검색의 결과만 화면에 씁니다.
    token = searchToken += 1
    component.searching = true
    component.searchMessage = ''
    component.searchResults = []

    spineItems.forEach(function (section, position) {
      if (!section || typeof section.find !== 'function') {
        return
      }

      // 이어서 검색하면 같은 챕터를 두 검색이 함께 쓰므로, 마지막으로 쓰던 검색이 끝날 때만 본문을 비웁니다.
      section.__booklogSearchUsers = (section.__booklogSearchUsers || 0) + 1

      searchPromises.push(
        Promise.resolve(section.load(bookInstance.load.bind(bookInstance)))
          .then(function () {
            var found = section.find(query) || []
            var chapterLabel = getChapterLabelForSection(section)

            resultsBySection[position] = found.map(function (item) {
              return {
                cfi: String(item && item.cfi ? item.cfi : ''),
                excerpt: normalizeText(item && item.excerpt ? item.excerpt : ''),
                chapterLabel: chapterLabel,
                excerptHtml: buildHighlightedTextHtml(item && item.excerpt ? item.excerpt : '', query),
              }
            })
          })
          .catch(function (exception) {
            console.warn('page/books/[bookId]/read:search-section-skipped', {
              href: section && section.href ? section.href : '',
              message: String(exception && exception.message ? exception.message : exception),
            })
          })
          .finally(function () {
            section.__booklogSearchUsers -= 1

            if (section.__booklogSearchUsers > 0) {
              return
            }

            try {
              section.unload()
            } catch (exception) {}
          })
      )
    })

    Promise.all(searchPromises)
      .then(function () {
        var results = []

        if (token !== searchToken) {
          return
        }

        // 챕터마다 끝나는 순서가 달라, 모은 결과를 책 순서대로 이어 붙입니다.
        resultsBySection.forEach(function (sectionResults) {
          if (sectionResults) {
            results = results.concat(sectionResults)
          }
        })

        component.searching = false
        component.searchResults = results
        component.searchMessage = results.length ? results.length + '개의 결과를 찾았습니다.' : '검색 결과가 없습니다.'
      })
      .catch(function (exception) {
        if (token !== searchToken) {
          return
        }

        component.searching = false
        component.searchResults = []
        component.searchMessage = '검색 중 오류가 발생했습니다.'
        console.error('page/books/[bookId]/read:search-failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
  }

  // 여러 곳을 연달아 확인해도 처음 읽던 위치만 남깁니다. 자동 이동과 복귀는 이 경로를 거치지 않습니다.
  function displayReaderJump(component, target, fallbackHref) {
    var locator = component.returnPosition ? '' : readTopLocator()
    var movement = displayAt(target)
    if (fallbackHref) {
      movement = movement.catch(function () {
        return displayAt(fallbackHref)
      })
    }
    return movement.then(function (location) {
      if (locator && !component.returnPosition) {
        component.returnPosition = { locator: locator, percent: getProgressPercentFromLocator(locator) }
      }
      return location
    })
  }

  function returnToReadingPosition(component) {
    if (!component.returnPosition || component.loading || component.jumpingProgress || component.loadingSavedPosition)
      return

    component.loading = true
    stopLocalReadAloud(component)
    prepareManualNavigation()
    displayAt(component.returnPosition.locator)
      .then(function (location) {
        updateCurrentLocation(component, location || renditionInstance.currentLocation())
        component.returnPosition = null
      })
      .catch(function (exception) {
        component.showSavePositionMessage('읽던 곳으로 돌아가지 못했습니다.')
        console.error('page/books/[bookId]/read:return-position:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
      .finally(function () {
        component.loading = false
      })
  }

  function goToSearchResult(component, result) {
    var target = result && result.cfi ? String(result.cfi) : ''

    if (!target || !renditionInstance) {
      return
    }

    component.loading = true
    component.searchOpen = false
    stopLocalReadAloud(component)
    prepareManualNavigation()

    displayReaderJump(component, target)
      .then(function () {
        component.loading = false
      })
      .catch(function (exception) {
        var message = String(exception && exception.message ? exception.message : exception)

        component.loading = false
        component.showSavePositionMessage(message)
        console.error('page/books/[bookId]/read:goto-search-result:failed', {
          message: message,
          cfi: target,
        })
      })
  }

  function goToTocItem(component, item) {
    var target = item && item.href ? String(item.href) : ''

    if (!target || !renditionInstance) {
      return
    }

    component.tocOpen = false
    component.controlsVisible = false
    component.loading = true
    stopLocalReadAloud(component)
    prepareManualNavigation()

    displayReaderJump(component, target)
      .then(function (location) {
        updateCurrentLocation(component, location || renditionInstance.currentLocation())
        component.loading = false
      })
      .catch(function (exception) {
        var message = String(exception && exception.message ? exception.message : exception)

        component.loading = false
        component.showSavePositionMessage(message)
        console.error('page/books/[bookId]/read:goto-toc-item:failed', {
          message: message,
          href: target,
        })
      })
  }

  function isActiveTocItem(component, item) {
    var activeKey = component && component.activeTocKey ? String(component.activeTocKey) : ''
    var itemKey = item && item.key ? String(item.key) : ''

    return !!activeKey && !!itemKey && activeKey === itemKey
  }

  /**
   * 인상 깊은 문구 저장 요청을 보냅니다.
   *
   * @param {{quoteText:string,noteText?:string,locator?:string,href?:string,chapterLabel?:string}} input 저장할 문구
   * @returns {Promise<any>} 저장 응답
   */
  function requestSaveHighlight(input) {
    var formData = new FormData()

    formData.set('bookId', bookId)
    formData.set('quoteText', input.quoteText)
    formData.set('noteText', input.noteText || '')
    formData.set('locator', input.locator || '')
    formData.set('href', input.href || '')
    formData.set('chapterLabel', input.chapterLabel || '')

    return fetch('/api/books/save-highlight', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin',
    })
      .then(function (response) {
        return response
          .json()
          .then(function (payload) {
            return {
              ok: response.ok,
              status: response.status,
              payload: payload || {},
            }
          })
          .catch(function () {
            return {
              ok: response.ok,
              status: response.status,
              payload: {},
            }
          })
      })
      .then(function (result) {
        if (!result.ok) {
          throw new Error(
            String(result.payload && result.payload.message ? result.payload.message : '문구 저장에 실패했습니다.')
          )
        }

        return result.payload || {}
      })
  }

  /**
   * 선택 문구의 강조를 등록해 해당 챕터가 표시될 때 복원합니다.
   *
   * @param {string} locator EPUB CFI
   */
  function addSavedHighlightAnnotation(locator) {
    var normalizedLocator = String(locator || '').trim()

    if (
      !normalizedLocator
      || normalizedLocator.indexOf('epubcfi(') !== 0
      || normalizedLocator.indexOf(',') < 0
      || savedHighlightLocators[normalizedLocator]
      || !renditionInstance
      || !renditionInstance.annotations
      || typeof renditionInstance.annotations.highlight !== 'function'
    ) {
      return
    }

    try {
      renditionInstance.annotations.highlight(normalizedLocator, {}, null, 'booklog-saved-highlight', {
        'fill': '#facc15',
        'fill-opacity': '0.36',
        'mix-blend-mode': 'multiply',
      })
      savedHighlightLocators[normalizedLocator] = true
    } catch (exception) {
      console.warn('page/books/[bookId]/read:highlight-annotation-skip', {
        message: String(exception && exception.message ? exception.message : exception),
      })
    }
  }

  function clearSelectedHighlight(component) {
    if (!component || component.selectedHighlightSaving) {
      return
    }

    clearActiveReaderSelection()
    component.selectedHighlightOpen = false
    component.selectedHighlightNoteOpen = false
    component.selectedHighlightNoteText = ''
    component.selectedHighlightMessage = ''
    component.selectedHighlightQuoteText = ''
    component.selectedHighlightLocator = ''
    component.selectedHighlightHref = ''
    component.selectedHighlightChapterLabel = ''
    activeSelectionContents = null
  }

  function saveHighlight(component) {
    var progress = getCurrentProgressPayload(component)
    var quoteText = normalizeText(component.highlightQuoteText)

    component.highlightMessage = ''

    if (!quoteText) {
      component.highlightMessage = '문구를 입력해 주세요.'
      return
    }

    if (quoteText.length > HIGHLIGHT_QUOTE_MAX_LENGTH) {
      component.highlightMessage = '문구는 10000자 이하로 저장해 주세요.'
      return
    }

    component.savingHighlight = true

    requestSaveHighlight({
      quoteText: component.highlightQuoteText,
      noteText: component.highlightNoteText,
      locator: progress.locator,
      href: progress.href,
      chapterLabel: progress.chapterLabel,
    })
      .then(function (payload) {
        component.savingHighlight = false
        component.highlightOpen = false
        component.highlightQuoteText = ''
        component.highlightNoteText = ''
        component.highlightMessage = ''
        loadHighlights(component)
        component.showSavePositionMessage(
          String(payload && payload.message ? payload.message : '인상 깊은 문구를 저장했습니다.')
        )
      })
      .catch(function (exception) {
        component.savingHighlight = false
        component.highlightMessage = String(exception && exception.message ? exception.message : exception)
        console.error('page/books/[bookId]/read:save-highlight:failed', {
          message: component.highlightMessage,
        })
      })
  }

  function saveSelectedHighlight(component) {
    var quoteText =
      component && component.selectedHighlightQuoteText ? normalizeText(component.selectedHighlightQuoteText) : ''
    var locator =
      component && component.selectedHighlightLocator ? String(component.selectedHighlightLocator).trim() : ''
    var href = component && component.selectedHighlightHref ? String(component.selectedHighlightHref).trim() : ''
    var chapterLabel =
      component && component.selectedHighlightChapterLabel ? String(component.selectedHighlightChapterLabel).trim() : ''

    if (!component || component.selectedHighlightSaving) {
      return
    }

    component.selectedHighlightMessage = ''

    if (!quoteText) {
      component.selectedHighlightMessage = '선택한 문구가 없습니다.'
      return
    }

    if (quoteText.length > HIGHLIGHT_QUOTE_MAX_LENGTH) {
      component.selectedHighlightMessage = '문구는 10000자 이하로 저장해 주세요.'
      return
    }

    component.selectedHighlightSaving = true

    requestSaveHighlight({
      quoteText: quoteText,
      noteText: component.selectedHighlightNoteText,
      locator: locator,
      href: href,
      chapterLabel: chapterLabel || getChapterLabelForHref(href),
    })
      .then(function (payload) {
        component.selectedHighlightSaving = false
        clearSelectedHighlight(component)
        addSavedHighlightAnnotation(locator)
        loadHighlights(component)
        component.showSavePositionMessage(
          String(payload && payload.message ? payload.message : '인상 깊은 문구를 저장했습니다.')
        )
      })
      .catch(function (exception) {
        component.selectedHighlightSaving = false
        component.selectedHighlightMessage = String(exception && exception.message ? exception.message : exception)
        console.error('page/books/[bookId]/read:save-selected-highlight:failed', {
          message: component.selectedHighlightMessage,
        })
      })
  }

  function saveBookmark(component) {
    var progress = getCurrentProgressPayload(component)

    // 목록을 받는 중에 저장하면 늦게 온 목록이 방금 저장한 책갈피를 덮어써 빠뜨립니다.
    if (!component || component.bookmarksSaving || component.bookmarksLoading) {
      return
    }

    component.bookmarksMessage = ''

    if (!progress.locator && !progress.href) {
      component.bookmarksMessage = '아직 저장할 위치를 찾지 못했습니다.'
      return
    }

    component.bookmarksSaving = true

    requestSaveBookmark(progress)
      .then(function (payload) {
        var bookmark = payload && payload.bookmark ? payload.bookmark : null

        component.bookmarksSaving = false

        if (bookmark) {
          component.bookmarks = [bookmark].concat(component.bookmarks || [])
        }

        component.bookmarksMessage = String(payload && payload.message ? payload.message : '책갈피를 저장했습니다.')
      })
      .catch(function (exception) {
        component.bookmarksSaving = false
        component.bookmarksMessage = String(exception && exception.message ? exception.message : exception)
        console.error('page/books/[bookId]/read:save-bookmark:failed', {
          message: component.bookmarksMessage,
        })
      })
  }

  function goToBookmark(component, bookmark) {
    var locator = bookmark && bookmark.locator ? String(bookmark.locator) : ''
    var href = bookmark && bookmark.href ? String(bookmark.href) : ''
    var target = locator || href

    if (!target || !renditionInstance) {
      if (component) {
        component.bookmarksMessage = '이동할 책갈피 위치가 없습니다.'
      }
      return
    }

    component.bookmarksOpen = false
    component.controlsVisible = false
    component.loading = true
    stopLocalReadAloud(component)
    prepareManualNavigation()

    displayReaderJump(component, target, locator && href)
      .then(function (location) {
        updateCurrentLocation(component, location || renditionInstance.currentLocation())
        component.showSavePositionMessage('책갈피 위치로 이동했습니다.')
      })
      .catch(function (exception) {
        component.bookmarksOpen = true
        component.bookmarksMessage = String(exception && exception.message ? exception.message : exception)
        console.error('page/books/[bookId]/read:go-to-bookmark:failed', {
          message: component.bookmarksMessage,
        })
      })
      .finally(function () {
        component.loading = false
      })
  }

  function goToHighlight(component, highlight) {
    var locator = highlight && highlight.locator ? String(highlight.locator) : ''
    var href = highlight && highlight.href ? String(highlight.href) : ''
    var target = locator || href

    if (!target || !renditionInstance) {
      if (component) {
        component.highlightsMessage = '이동할 문구 위치가 없습니다.'
      }
      return
    }

    component.highlightsOpen = false
    component.controlsVisible = false
    component.loading = true
    stopLocalReadAloud(component)
    prepareManualNavigation()

    displayReaderJump(component, target, locator && href)
      .then(function (location) {
        updateCurrentLocation(component, location || renditionInstance.currentLocation())
        addSavedHighlightAnnotation(locator)
        component.showSavePositionMessage('문구 위치로 이동했습니다.')
      })
      .catch(function (exception) {
        component.highlightsOpen = true
        component.highlightsMessage = String(exception && exception.message ? exception.message : exception)
        console.error('page/books/[bookId]/read:go-to-highlight:failed', {
          message: component.highlightsMessage,
        })
      })
      .finally(function () {
        component.loading = false
      })
  }

  function deleteBookmark(component, bookmark) {
    var bookmarkId = bookmark && bookmark.id ? String(bookmark.id) : ''

    if (!component || !bookmarkId || component.deletingBookmarkId) {
      return
    }

    if (!window.confirm('이 책갈피를 삭제하시겠습니까?')) {
      return
    }

    component.bookmarksMessage = ''
    component.deletingBookmarkId = bookmarkId

    requestDeleteBookmark(bookmarkId)
      .then(function (payload) {
        component.bookmarks = (component.bookmarks || []).filter(function (item) {
          return item && String(item.id || '') !== bookmarkId
        })
        component.bookmarksMessage = String(payload && payload.message ? payload.message : '책갈피를 삭제했습니다.')
      })
      .catch(function (exception) {
        component.bookmarksMessage = String(exception && exception.message ? exception.message : exception)
        console.error('page/books/[bookId]/read:delete-bookmark:failed', {
          message: component.bookmarksMessage,
        })
      })
      .finally(function () {
        component.deletingBookmarkId = ''
      })
  }

  function saveCurrentPosition(component) {
    component.showSavePositionMessage('')

    component.savingPosition = true

    persistProgress(component, {
      silent: false,
      skipIfUnchanged: false,
    })
      .then(function () {
        component.savingPosition = false
      })
      .catch(function (exception) {
        component.savingPosition = false
        component.showSavePositionMessage(String(exception && exception.message ? exception.message : exception))
        console.error('page/books/[bookId]/read:save-progress:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
  }

  function openedFrom(path) {
    return hasSameOriginReferrer() && new URL(document.referrer).pathname === path
  }

  // 홈의 이어 읽기로 들어왔으면 홈으로 돌아가고, 그 밖에는 책 상세로 갑니다.
  function goBack(component) {
    leaveReader(component, openedFrom('/') || openedFrom('/books/' + bookId))
  }

  function goToBookDetail(component) {
    leaveReader(component, openedFrom('/books/' + bookId))
  }

  function leaveReader(component, returnsToOpener) {
    // 화살표를 누르면 아직 뒤로가기가 시작되지 않았으므로 저장 보호 항목까지 건너뜁니다.
    var guarded = window.history.state && window.history.state.readerSaveGuard
    leavePageWithSavedProgress(component, {
      historyDelta: returnsToOpener ? (guarded ? -2 : -1) : 0,
      nextLocation: '/books/' + bookId,
      saveOptions: {
        silent: true,
        skipIfUnchanged: false,
        skipOnConflict: true,
      },
    })
  }

  function markBookFinished(component) {
    if (!component || component.finishingBook || bookMarkedFinished) {
      return
    }

    component.finishingBook = true
    component.finishPromptMessage = ''

    persistProgress(component, {
      silent: true,
      skipIfUnchanged: false,
      skipOnConflict: true,
    })
      .catch(function (exception) {
        console.warn('page/books/[bookId]/read:finish-progress-save-skipped', {
          message: String(exception && exception.message ? exception.message : exception),
        })
        return false
      })
      .then(function () {
        return requestMarkBookFinished()
      })
      .then(function () {
        bookMarkedFinished = true
        component.finishPromptDismissed = true
        component.finishPromptSucceeded = true

        window.setTimeout(function () {
          component.finishPromptOpen = false
        }, 2000)
      })
      .catch(function (exception) {
        component.finishPromptMessage = String(
          exception && exception.message ? exception.message : '완독 처리에 실패했습니다.'
        )
        console.error('page/books/[bookId]/read:finish-book:failed', {
          message: component.finishPromptMessage,
        })
      })
      .finally(function () {
        component.finishingBook = false
      })
  }

  function loadSavedPosition(component) {
    if (!renditionInstance) {
      component.showSavePositionMessage('리더가 아직 준비되지 않았습니다.')
      return
    }

    component.loadingSavedPosition = true
    component.loading = true
    stopLocalReadAloud(component)

    restoreSavedPosition(component, {
      silent: false,
    })
      .then(function () {
        component.loadingSavedPosition = false
        component.loading = false
      })
      .catch(function (exception) {
        component.loadingSavedPosition = false
        component.loading = false
        component.showSavePositionMessage(String(exception && exception.message ? exception.message : exception))
        console.error('page/books/[bookId]/read:load-progress:failed', {
          message: String(exception && exception.message ? exception.message : exception),
        })
      })
  }

  function goToProgress(component) {
    var progressValue = parseProgressJumpValue(component.progressJumpValue)
    var locator = ''

    if (!renditionInstance || !bookInstance || !bookInstance.locations) {
      component.showSavePositionMessage('리더가 아직 준비되지 않았습니다.')
      return
    }

    if (component.progressLocationsStatus !== 'ready') {
      component.showSavePositionMessage(
        component.progressLocationsStatus === 'pending'
          ? '진행률을 계산하고 있습니다.'
          : '이 책은 진행률 이동을 지원하지 않습니다.'
      )
      return
    }

    if (progressValue === null) {
      component.showSavePositionMessage('0부터 100 사이의 진행률을 입력해 주세요.')
      return
    }

    if (typeof bookInstance.locations.cfiFromPercentage !== 'function') {
      component.showSavePositionMessage('진행률 이동을 지원하지 않는 책입니다.')
      return
    }

    component.jumpingProgress = true
    component.progressJumpValue = String(progressValue)
    component.progressJumpEditing = false

    try {
      locator = String(bookInstance.locations.cfiFromPercentage(progressValue / 100) || '')
    } catch (exception) {
      locator = ''
    }

    if (!locator) {
      component.jumpingProgress = false
      component.showSavePositionMessage('해당 진행률 위치를 찾지 못했습니다.')
      return
    }

    prepareManualNavigation()
    stopLocalReadAloud(component)

    displayReaderJump(component, locator)
      .then(function (location) {
        updateCurrentLocation(component, location || renditionInstance.currentLocation())
        component.showSavePositionMessage(progressValue + '% 지점으로 이동했습니다.')
      })
      .catch(function (exception) {
        component.showSavePositionMessage(
          String(exception && exception.message ? exception.message : '진행률 이동에 실패했습니다.')
        )
        console.error('page/books/[bookId]/read:go-to-progress:failed', {
          message: String(exception && exception.message ? exception.message : exception),
          progressValue: progressValue,
        })
      })
      .finally(function () {
        component.jumpingProgress = false
      })
  }

  return {
    init: init,
    prepareToc: prepareToc,
    prepareReadAloud: prepareReadAloud,
    performSearch: performSearch,
    returnToReadingPosition: returnToReadingPosition,
    goToSearchResult: goToSearchResult,
    goToTocItem: goToTocItem,
    isActiveTocItem: isActiveTocItem,
    scrollActiveTocItemIntoView: scrollActiveTocItemIntoView,
    startReadAloud: startReadAloud,
    startCloudAudio: startCloudAudio,
    toggleCloudAudio: toggleCloudAudio,
    goToListeningPosition: goToListeningPosition,
    startCloudAudioAtReadingPosition: startCloudAudioAtReadingPosition,
    audioChapterLabel: audioChapterLabel,
    stopReadAloud: stopReadAloud,
    loadHighlights: loadHighlights,
    goToHighlight: goToHighlight,
    loadBookmarks: loadBookmarks,
    saveBookmark: saveBookmark,
    goToBookmark: goToBookmark,
    deleteBookmark: deleteBookmark,
    saveHighlight: saveHighlight,
    saveSelectedHighlight: saveSelectedHighlight,
    clearSelectedHighlight: clearSelectedHighlight,
    saveCurrentPosition: saveCurrentPosition,
    goBack: goBack,
    goToBookDetail: goToBookDetail,
    markBookFinished: markBookFinished,
    loadSavedPosition: loadSavedPosition,
    acceptServerPosition: acceptServerPosition,
    keepLocalPosition: keepLocalPosition,
    goToProgress: goToProgress,
    decreaseReaderFontSize: decreaseReaderFontSize,
    increaseReaderFontSize: increaseReaderFontSize,
    resetReaderFontSize: resetReaderFontSize,
    setReaderTheme: setReaderTheme,
    setReaderFontFamily: setReaderFontFamily,
    setReaderLineHeight: setReaderLineHeight,
    setReaderPageMargin: setReaderPageMargin,
    resetReaderSettings: resetReaderSettings,
  }
})()
