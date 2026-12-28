const { dateutil } = require('@pocketpages/utils')

const COLLECTION = 'diaries'
const IMAGE_LIMIT = 3
const CONTENT_LIMIT = 100000
const PAGE_SIZE = 7
const SEARCH_LIMIT = 20

/**
 * YYYYMMDD 날짜만 통과시킵니다.
 * @param {unknown} value 요청 날짜
 * @returns {string} 실제 있는 날짜면 YYYYMMDD, 아니면 빈 문자열
 */
function toDiaryDate(value) {
  const text = String(value === undefined || value === null ? '' : value).trim()
  if (!/^\d{8}$/.test(text)) return ''

  const year = Number(text.slice(0, 4))
  const month = Number(text.slice(4, 6))
  const day = Number(text.slice(6, 8))
  const date = new Date(Date.UTC(year, month - 1, day))
  const isRealDate =
    year >= 1000 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  return isRealDate ? text : ''
}

/**
 * 한국 시간 기준 오늘 날짜를 반환합니다.
 * @returns {string} YYYYMMDD
 */
function todayDate() {
  return dateutil.formatDate(new Date(), 'YYYYMMDD')
}

/**
 * 일기 날짜에 일 수를 더합니다.
 * @param {string} date YYYYMMDD
 * @param {number} amount 더할 일 수
 * @returns {string} YYYYMMDD
 */
function addDiaryDays(date, amount) {
  const isoDate = date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6, 8)
  return dateutil.formatDate(dateutil.addDays(isoDate, amount), 'YYYYMMDD')
}

/**
 * 본문 충돌 확인용 버전을 만듭니다. 기분이나 사진 변경은 버전을 바꾸지 않습니다.
 * @param {string} content 일기 본문
 * @returns {string} sha256 문자열
 */
function contentVersion(content) {
  return $security.sha256(content)
}

/**
 * 사용자의 하루 일기를 찾습니다.
 * @param {any} app PocketBase 앱 또는 트랜잭션
 * @param {string} userId 사용자 id
 * @param {string} date YYYYMMDD
 * @returns {any | null} 일기 Record
 */
function findDiary(app, userId, date) {
  const records = app.findRecordsByFilter(COLLECTION, 'user_id = {:userId} && entry_date = {:date}', '', 1, 0, {
    userId: userId,
    date: date,
  })
  return records[0] || null
}

/**
 * 본문, 기분, 사진, AI 결과가 모두 비었는지 확인합니다.
 * @param {any} diary 일기 Record
 * @returns {boolean} 남길 내용이 없으면 true
 */
function isEmptyDiary(diary) {
  return (
    !diary.get('content')
    && !diary.get('mood')
    && !diary.get('ai_feedback')
    && !diary.get('ai_image')
    && diary.get('images').length === 0
  )
}

/**
 * 하루 일기를 바꾸고, 남은 내용이 없으면 일기를 지웁니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} date YYYYMMDD
 * @param {(diary: any, isNew: boolean) => types.DiaryRejection | null} change 변경 함수. 거절 이유를 반환하면 저장하지 않습니다.
 * @returns {types.DiaryRejection | null} 거절 이유. 저장했으면 null
 */
function changeDiary(app, userId, date, change) {
  /** @type {types.DiaryRejection | null} */
  let rejection = null

  app.runInTransaction(function (txApp) {
    const existing = findDiary(txApp, userId, date)
    const diary = existing || new Record(txApp.findCollectionByNameOrId(COLLECTION))
    if (!existing) {
      diary.set('user_id', userId)
      diary.set('entry_date', date)
    }

    rejection = change(diary, !existing)
    if (rejection) return

    if (!isEmptyDiary(diary)) {
      txApp.save(diary)
    } else if (existing) {
      txApp.delete(diary)
    }
  })

  return rejection
}

/**
 * 일기 본문을 저장합니다. 다른 화면에서 먼저 바꾼 본문은 덮어쓰지 않습니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} date YYYYMMDD
 * @param {string} rawContent 입력한 본문
 * @param {string} version 편집을 시작한 본문의 버전
 * @returns {{ version: string, rejection: types.DiaryRejection | null }} 저장한 본문 버전과 거절 이유
 */
function saveContent(app, userId, date, rawContent, version) {
  const normalized = rawContent.replace(/\r\n/g, '\n')
  const content = normalized.trim() ? normalized : ''

  if (content.length > CONTENT_LIMIT) {
    return { version: '', rejection: { status: 413, message: '일기는 10만 자까지 저장할 수 있습니다.' } }
  }

  const rejection = changeDiary(app, userId, date, function (diary) {
    const current = String(diary.get('content') || '')
    // 응답만 유실된 저장 요청은 이전 버전으로 다시 보내도 성공입니다.
    if (current !== content && version !== contentVersion(current)) {
      return {
        status: 409,
        message: '다른 화면에서 일기가 변경되었습니다. 작성 중인 내용을 복사한 뒤 새로고침해 주세요.',
      }
    }
    diary.set('content', content)
    return null
  })

  return { version: contentVersion(content), rejection: rejection }
}

/**
 * 하루의 기분을 저장합니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} date YYYYMMDD
 * @param {string} mood 1~5, 선택 해제는 0
 */
function saveMood(app, userId, date, mood) {
  changeDiary(app, userId, date, function (diary) {
    diary.set('mood', mood === '0' ? '' : mood)
    return null
  })
}

/**
 * 일기에 사진을 더합니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} date YYYYMMDD
 * @param {any} file 업로드 파일
 * @returns {types.DiaryRejection | null} 거절 이유
 */
function addImage(app, userId, date, file) {
  return changeDiary(app, userId, date, function (diary, isNew) {
    if (isNew) return { status: 404, message: '일기나 기분을 먼저 기록해 주세요.' }
    if (diary.get('images').length >= IMAGE_LIMIT) {
      return { status: 409, message: '이미지는 최대 3장까지 저장할 수 있습니다.' }
    }
    diary.set('images+', file)
    return null
  })
}

/**
 * 일기에서 사진을 지웁니다. 파일은 PocketBase가 저장 후 함께 지웁니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} date YYYYMMDD
 * @param {string} name 저장된 파일 이름
 * @returns {types.DiaryRejection | null} 거절 이유
 */
function removeImage(app, userId, date, name) {
  return changeDiary(app, userId, date, function (diary) {
    if (diary.get('images').indexOf(name) === -1) {
      return { status: 409, message: '이미지가 변경되었습니다. 새로고침해 주세요.' }
    }
    diary.set('images-', name)
    return null
  })
}

/**
 * 일기요정 결과를 저장합니다. 글과 그림 중 하나만 남깁니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} date YYYYMMDD
 * @param {string} feedback 피드백 글
 * @param {any | null} imageFile 그림일기 파일
 * @returns {types.DiaryRejection | null} 거절 이유
 */
function saveAiResult(app, userId, date, feedback, imageFile) {
  return changeDiary(app, userId, date, function (diary, isNew) {
    if (isNew) return { status: 404, message: '작성한 일기가 없습니다.' }
    diary.set('ai_feedback', feedback)
    diary.set('ai_image', imageFile)
    return null
  })
}

/**
 * 저장한 일기요정 결과를 지웁니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} date YYYYMMDD
 */
function deleteAiResult(app, userId, date) {
  changeDiary(app, userId, date, function (diary) {
    diary.set('ai_feedback', '')
    diary.set('ai_image', null)
    return null
  })
}

/**
 * 작성한 날짜를 최신순으로 한 쪽씩 조회합니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {number} page 1부터 시작하는 쪽 번호
 * @returns {{ dates: string[], nextPage: number }} 날짜 목록과 다음 쪽 번호. 마지막이면 0
 */
function listDates(app, userId, page) {
  const records = app.findRecordsByFilter(
    COLLECTION,
    'user_id = {:userId}',
    '-entry_date',
    PAGE_SIZE + 1,
    (page - 1) * PAGE_SIZE,
    { userId: userId }
  )
  const dates = records.map(function (record) {
    return String(record.get('entry_date'))
  })
  return { dates: dates.slice(0, PAGE_SIZE), nextPage: dates.length > PAGE_SIZE ? page + 1 : 0 }
}

/**
 * 한 달 동안 작성한 날짜를 조회합니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} month YYYYMM
 * @returns {string[]} YYYYMMDD 목록
 */
function listMonthDates(app, userId, month) {
  return app
    .findRecordsByFilter(
      COLLECTION,
      'user_id = {:userId} && entry_date >= {:start} && entry_date <= {:end}',
      'entry_date',
      31,
      0,
      { userId: userId, start: month + '01', end: month + '31' }
    )
    .map(function (record) {
      return String(record.get('entry_date'))
    })
}

/**
 * 최근 기간에서 일기 하나를 무작위로 고릅니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {number} rangeDays 오늘부터 거슬러 올라갈 일 수
 * @returns {any | null} 일기 Record
 */
function findRandomDiary(app, userId, rangeDays) {
  const records = app.findRecordsByFilter(
    COLLECTION,
    'user_id = {:userId} && entry_date >= {:start}',
    '@random',
    1,
    0,
    { userId: userId, start: addDiaryDays(todayDate(), -rangeDays) }
  )
  return records[0] || null
}

/**
 * 본문에 검색어가 있는 일기를 최신순으로 찾습니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @param {string} keyword 검색어
 * @returns {any[]} 일기 Record 목록
 */
function searchDiaries(app, userId, keyword) {
  const records = arrayOf(new Record())
  app
    .recordQuery(COLLECTION)
    .andWhere($dbx.hashExp({ user_id: userId }))
    .andWhere($dbx.like('content', keyword))
    .orderBy('entry_date DESC')
    .limit(SEARCH_LIMIT)
    .all(records)
  return records.map(function (record) {
    return record
  })
}

/**
 * 기록이 있는 최근 6개월의 작성 수와 기분 분포를 집계합니다.
 * @param {any} app PocketBase 앱
 * @param {string} userId 사용자 id
 * @returns {types.DiaryStatistics} 월 오름차순 통계
 */
function loadStatistics(app, userId) {
  const rows = arrayOf(
    new DynamicModel({ month: '', diary_count: 0, mood1: 0, mood2: 0, mood3: 0, mood4: 0, mood5: 0 })
  )
  app
    .db()
    .newQuery(
      'SELECT substr(entry_date, 1, 6) AS month, COUNT(*) AS diary_count,'
        + " SUM(mood = '1') AS mood1, SUM(mood = '2') AS mood2, SUM(mood = '3') AS mood3,"
        + " SUM(mood = '4') AS mood4, SUM(mood = '5') AS mood5"
        + ' FROM diaries WHERE user_id = {:userId}'
        + ' GROUP BY substr(entry_date, 1, 6) ORDER BY month DESC LIMIT 6'
    )
    .bind({ userId: userId })
    .all(rows)

  /** @type {types.DiaryStatistics} */
  const statistics = { months: [], diaryCount: [], mood1: [], mood2: [], mood3: [], mood4: [], mood5: [] }
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]
    statistics.months.push(String(row.month))
    statistics.diaryCount.push(Number(row.diary_count))
    statistics.mood1.push(Number(row.mood1))
    statistics.mood2.push(Number(row.mood2))
    statistics.mood3.push(Number(row.mood3))
    statistics.mood4.push(Number(row.mood4))
    statistics.mood5.push(Number(row.mood5))
  }
  return statistics
}

module.exports = {
  addDiaryDays,
  addImage,
  contentVersion,
  deleteAiResult,
  findDiary,
  findRandomDiary,
  listDates,
  listMonthDates,
  loadStatistics,
  removeImage,
  saveAiResult,
  saveContent,
  saveMood,
  searchDiaries,
  toDiaryDate,
  todayDate,
}
