/*
 * 저장 위치: 브라우저 IndexedDB, DB 이름 'workout' (버전 3)
 * 직접 보기: 개발자 도구 > Application > IndexedDB > workout
 *
 * saved-routines: 저장한 루틴 (루틴 1개 = 항목 1개)
 * {
 *   "id": 1,                  // 자동 증가 키
 *   "name": "저녁 홈트",
 *   "order": 1,               // 화면에 보이는 순서. 작은 값이 먼저
 *   "checkOnly": false,       // true면 운동 진행 없이 완료만 기록
 *   "rows": [                 // 운동 순서. checkOnly면 빈 배열이거나 이전 설정 유지
 *     {
 *       "exercise": "squat",  // 운동 id. 전체 목록은 workout-exercises.js
 *       "sets": 2,
 *       "target": 10,         // 횟수. 초 단위 운동은 유지 시간. 좌우 운동은 한쪽 기준
 *       "repSeconds": 3,      // 1회 시간(초). 0이면 타이머 없음, 초 단위 운동은 사용 안 함
 *       "rest": 20,           // 세트 사이 휴식(초)
 *       "transitionRest": 20  // 다음 운동 전 휴식(초)
 *     }
 *   ]
 * }
 * 예전 항목에는 order, checkOnly, repSeconds, transitionRest가 없을 수 있음
 * (없으면 각각 id, false, 3, rest 값으로 처리)
 *
 * completed-workouts: 완료 기록 (완료 1회 = 항목 1개)
 * {
 *   "id": 1,                             // 자동 증가 키
 *   "routineId": 1,                      // saved-routines의 id. 루틴이 삭제돼도 값은 유지
 *   "name": "저녁 홈트",                 // 완료 당시 루틴 이름
 *   "rows": [],                          // 완료 당시 운동 설정 사본 (saved-routines의 rows와 같은 구조)
 *                                        // 실측값이 아닌 목표값. 체크만 하는 루틴은 항상 빈 배열
 *   "elapsedSeconds": 90,                // 시작부터 완료까지 걸린 초. 시간을 재지 않은 기록은 null
 *   "date": "2026-12-03T10:30:00.000Z"   // 완료 시각 (UTC)
 * }
 * 예전 기록에는 routineId, rows가 없을 수 있음 (빈 배열과 달리 내용을 알 수 없는 기록)
 *
 * routines: 버전 1의 단일 루틴. 버전 1 사용자에게만 남아 있으며 saved-routines로 옮긴 뒤 사용 안 함
 */

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('workout', 3)
  request.onupgradeneeded = (event) => {
    const db = request.result
    db.createObjectStore('completed-workouts', { keyPath: 'id', autoIncrement: true })
    if (event.oldVersion < 2) {
      const store = db.createObjectStore('saved-routines', { keyPath: 'id', autoIncrement: true })
      if (event.oldVersion === 1) {
        const legacy = request.transaction.objectStore('routines').get('current')
        legacy.onsuccess = () => {
          if (legacy.result?.length) store.add({ name: '내 루틴', rows: legacy.result })
        }
      }
    }
  }
  request.onsuccess = () => {
    const db = request.result
    db.onversionchange = () => db.close()
    resolve(db)
  }
  request.onerror = () => reject(request.error)
  request.onblocked = () => reject(new Error('IndexedDB open blocked'))
})

async function accessStore(storeName, mode, operation) {
  const db = await database
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode)
    const request = operation(transaction.objectStore(storeName))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error)
  })
}

/**
 * 루틴과 완료 기록을 모두 읽습니다.
 * @returns {Promise<{ routines: object[], records: object[] }>}
 */
export async function readAll() {
  const db = await database
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['saved-routines', 'completed-workouts'], 'readonly')
    const routines = transaction.objectStore('saved-routines').getAll()
    const records = transaction.objectStore('completed-workouts').getAll()
    transaction.oncomplete = () => resolve({ routines: routines.result, records: records.result })
    transaction.onabort = () => reject(transaction.error)
  })
}

/**
 * 루틴과 완료 기록을 모두 교체합니다. 실패하면 기존 데이터를 유지합니다.
 * @param {{ routines: object[], records: object[] }} data 검증된 백업 데이터
 * @returns {Promise<void>}
 */
export async function replaceAll(data) {
  const db = await database
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['saved-routines', 'completed-workouts'], 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    try {
      for (const [storeName, entries] of [
        ['saved-routines', data.routines],
        ['completed-workouts', data.records],
      ]) {
        const store = transaction.objectStore(storeName)
        store.clear()
        for (const entry of entries) store.put(entry)
      }
    } catch {
      transaction.abort()
    }
  })
}

/**
 * 브라우저가 저장 공간을 임의로 지우지 않도록 요청합니다.
 * @returns {Promise<boolean>} 보호 여부
 */
export async function protectStorage() {
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist())
  } catch {
    return false
  }
}

/**
 * 저장한 루틴을 정한 순서대로 반환합니다.
 * @returns {Promise<object[]>}
 */
export async function listRoutines() {
  const routines = await accessStore('saved-routines', 'readonly', (store) => store.getAll())
  return routines
    .map((routine) => ({ ...routine, order: routine.order ?? routine.id }))
    .sort((a, b) => a.order - b.order || a.id - b.id)
}

/**
 * 루틴 순서를 저장합니다.
 * @param {number[]} ids 보여 줄 순서대로 나열한 루틴 id
 * @returns {Promise<void>}
 */
export async function saveRoutineOrder(ids) {
  await accessStore('saved-routines', 'readwrite', (store) => {
    const request = store.getAll()
    request.onsuccess = () => {
      for (const routine of request.result) {
        const index = ids.indexOf(routine.id)
        if (index !== -1) store.put({ ...routine, order: index + 1 })
      }
    }
    return request
  })
}

/**
 * 루틴을 등록하거나 수정하고 id를 반환합니다.
 * @param {object} routine 저장할 루틴. id가 있으면 수정
 * @returns {Promise<number>}
 */
export function saveRoutine(routine) {
  return accessStore('saved-routines', 'readwrite', (store) => store.put(routine))
}

/**
 * 루틴을 삭제합니다.
 * @param {number} id 삭제할 루틴 id
 * @returns {Promise<void>}
 */
export function deleteRoutine(id) {
  return accessStore('saved-routines', 'readwrite', (store) => store.delete(id))
}

/**
 * 완료 기록을 오래된 순으로 반환합니다.
 * @returns {Promise<object[]>}
 */
export function listRecords() {
  return accessStore('completed-workouts', 'readonly', (store) => store.getAll())
}

/**
 * 완료 기록을 삭제합니다.
 * @param {number} id 삭제할 기록 id
 * @returns {Promise<void>}
 */
export function deleteRecord(id) {
  return accessStore('completed-workouts', 'readwrite', (store) => store.delete(id))
}

/**
 * 완료 기록을 추가합니다.
 * @param {object} routine 완료한 루틴
 * @param {number | null} elapsedSeconds 실제 소요 시간(초), 측정하지 않으면 null
 * @param {number} [completedAt] 완료 시각(ms)
 * @param {boolean} [retry] 저장 도중 중단된 기록인지 여부
 * @returns {Promise<void>}
 */
export async function addRecord(routine, elapsedSeconds, completedAt = Date.now(), retry = false) {
  const record = {
    routineId: routine.id,
    name: routine.name,
    rows: routine.checkOnly ? [] : routine.rows,
    elapsedSeconds,
    date: new Date(completedAt).toISOString(),
  }
  await accessStore('completed-workouts', 'readwrite', (store) => {
    if (!retry) return store.add(record)
    // 저장 직후 탭이 닫혀 임시본만 남아도 같은 트랜잭션에서 중복을 걸러냅니다.
    const request = store.getAll()
    request.onsuccess = () => {
      if (request.result.some((item) => item.date === record.date && item.routineId === record.routineId)) return
      try {
        store.add(record)
      } catch {
        store.transaction.abort()
      }
    }
    return request
  })
}
