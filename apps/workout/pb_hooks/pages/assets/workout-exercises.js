/** 운동 id별 이름, 분류, 단위, 새로 추가할 때의 기본 목표·세트·휴식(초), 좌우 여부, 버티는 동안 안내, 자세 안내, 자극 부위, 주의할 점 */
export const exercises = {
  'squat': {
    name: '스쿼트',
    group: '맨몸',
    unit: '회',
    target: 20,
    sets: 3,
    rest: 60,
    transitionRest: 60,
    cue: '발바닥 전체로 딛고, 엉덩이를 뒤로 빼며 앉았다가 일어나세요.',
    focus: '허벅지 앞·엉덩이',
    caution: '무릎이 안으로 모이지 않게',
  },
  'push-up': {
    name: '푸시업',
    group: '맨몸',
    unit: '회',
    target: 12,
    sets: 3,
    rest: 75,
    transitionRest: 60,
    cue: '팔꿈치를 굽혀 내려갔다가, 바닥을 밀며 올라오세요.',
    focus: '가슴·팔 뒤쪽',
    caution: '허리가 처지지 않게',
  },
  'plank': {
    name: '플랭크',
    group: '맨몸',
    unit: '초',
    target: 40,
    sets: 2,
    rest: 45,
    transitionRest: 30,
    cue: '팔꿈치를 어깨 아래에 두고, 몸을 곧게 유지하며 호흡하세요.',
    focus: '복부',
    caution: '엉덩이가 처지거나 솟지 않게',
  },
  'side-plank': {
    name: '사이드 플랭크',
    group: '맨몸',
    unit: '초',
    target: 30,
    sets: 2,
    rest: 45,
    transitionRest: 30,
    sided: true,
    cue: '옆으로 누워 팔꿈치를 어깨 아래에 두고, 엉덩이를 들어 버티세요.',
    focus: '옆구리',
    caution: '엉덩이가 처지지 않게',
  },
  'glute-bridge': {
    name: '글루트 브리지',
    group: '맨몸',
    unit: '회',
    target: 20,
    sets: 3,
    rest: 45,
    transitionRest: 45,
    cue: '발바닥으로 바닥을 밀며, 어깨부터 무릎까지 곧아지게 엉덩이를 올리세요.',
    focus: '엉덩이',
    caution: '허리를 꺾어 올리지 않게',
  },
  'reverse-lunge': {
    name: '리버스 런지',
    group: '맨몸',
    unit: '회',
    target: 12,
    sets: 3,
    rest: 60,
    transitionRest: 60,
    sided: true,
    cue: '한 발을 뒤로 보내며 내려갔다가, 앞발로 바닥을 밀며 돌아오세요.',
    focus: '앞다리 허벅지·엉덩이',
    caution: '앞 무릎이 흔들리지 않게',
  },
  'dead-bug': {
    name: '데드버그',
    group: '맨몸',
    unit: '회',
    target: 10,
    sets: 2,
    rest: 45,
    transitionRest: 30,
    sided: true,
    cue: '팔과 무릎을 들고 누워, 한 팔과 반대쪽 다리를 함께 뻗으세요.',
    focus: '복부 깊은 곳',
    caution: '허리가 바닥에서 뜨지 않게',
  },
  'dumbbell-row': {
    name: '덤벨 로우',
    group: '덤벨',
    unit: '회',
    target: 15,
    sets: 3,
    rest: 60,
    transitionRest: 60,
    sided: true,
    cue: '등을 곧게 펴고 숙인 뒤, 팔꿈치를 엉덩이 쪽으로 당기세요.',
    focus: '등 옆쪽',
    caution: '몸통을 비틀지 않게',
  },
  'romanian-deadlift': {
    name: '루마니안 데드리프트',
    group: '덤벨',
    unit: '회',
    target: 15,
    sets: 3,
    rest: 60,
    transitionRest: 60,
    cue: '무릎을 살짝 굽히고, 엉덩이를 뒤로 보냈다가 일어나세요.',
    focus: '엉덩이·허벅지 뒤',
    caution: '허리가 둥글게 말리지 않게',
  },
  'shoulder-press': {
    name: '숄더프레스',
    group: '덤벨',
    unit: '회',
    target: 12,
    sets: 3,
    rest: 75,
    transitionRest: 60,
    cue: '덤벨을 어깨 옆에서 머리 위로 밀어 올렸다가 천천히 내리세요.',
    focus: '어깨',
    caution: '허리를 젖히지 않게',
  },
  'lateral-raise': {
    name: '사이드 레터럴 레이즈',
    group: '덤벨',
    unit: '회',
    target: 15,
    sets: 3,
    rest: 45,
    transitionRest: 45,
    cue: '팔꿈치를 살짝 굽히고, 덤벨을 어깨 높이까지 옆으로 올리세요.',
    focus: '어깨 옆',
    caution: '반동을 쓰지 않게',
  },
  'dumbbell-curl': {
    name: '덤벨 컬',
    group: '덤벨',
    unit: '회',
    target: 15,
    sets: 3,
    rest: 45,
    transitionRest: 45,
    cue: '팔꿈치를 옆구리에 붙이고, 덤벨을 어깨 쪽으로 올리세요.',
    focus: '팔 앞쪽',
    caution: '몸을 흔들지 않게',
  },
  'band-pull-apart': {
    name: '밴드 풀어파트',
    group: '밴드',
    unit: '회',
    target: 20,
    sets: 3,
    rest: 45,
    transitionRest: 45,
    cue: '밴드를 가슴 앞에 들고, 양옆으로 벌렸다가 천천히 돌아오세요.',
    focus: '등 위쪽·어깨 뒤',
    caution: '어깨를 으쓱하지 않게',
  },
  'band-row': {
    name: '밴드 로우',
    group: '밴드',
    unit: '회',
    target: 15,
    sets: 3,
    rest: 60,
    transitionRest: 60,
    cue: '발에 밴드를 단단히 걸고, 팔꿈치를 뒤로 당기세요.',
    focus: '등 가운데',
    caution: '몸을 뒤로 젖히지 않게',
  },
  'band-lat-pulldown': {
    name: '밴드 랫풀다운',
    group: '밴드',
    unit: '회',
    target: 15,
    sets: 3,
    rest: 60,
    transitionRest: 60,
    cue: '닫힌 문 위쪽에 밴드를 단단히 고정하고, 팔꿈치를 아래로 당기세요.',
    focus: '등 옆쪽',
    caution: '허리를 젖히지 않게',
  },
  'band-knee-raise': {
    name: '밴드 니 레이즈',
    group: '밴드',
    unit: '회',
    target: 12,
    sets: 2,
    rest: 45,
    transitionRest: 30,
    sided: true,
    cue: '의자에 앉아 양발에 밴드를 걸고, 한쪽 무릎을 천천히 올렸다 내리세요.',
    focus: '엉덩이 앞쪽',
    caution: '상체를 뒤로 눕히지 않게',
  },
  'hamstring-stretch': {
    name: '햄스트링 스트레칭',
    group: '스트레칭',
    unit: '초',
    target: 30,
    sets: 1,
    rest: 20,
    transitionRest: 20,
    sided: true,
    hold: '편하게 늘려 주세요',
    cue: '한 다리를 펴고 앉아, 등을 편 채 상체를 앞으로 숙이세요.',
    focus: '허벅지 뒤',
    caution: '등을 둥글게 말지 않게',
  },
  'lunge-stretch': {
    name: '런지 스트레칭',
    group: '스트레칭',
    unit: '초',
    target: 30,
    sets: 1,
    rest: 20,
    transitionRest: 20,
    sided: true,
    hold: '편하게 늘려 주세요',
    cue: '한쪽 무릎을 바닥에 대고, 골반을 앞으로 천천히 미세요.',
    focus: '뒤쪽 다리의 엉덩이 앞',
    caution: '허리를 꺾지 않게',
  },
  'figure-four-stretch': {
    name: '4자 엉덩이 스트레칭',
    group: '스트레칭',
    unit: '초',
    target: 30,
    sets: 1,
    rest: 20,
    transitionRest: 20,
    sided: true,
    hold: '편하게 늘려 주세요',
    cue: '누워서 한쪽 발목을 반대쪽 무릎에 올리고, 아래쪽 허벅지를 당기세요.',
    focus: '엉덩이',
    caution: '무릎이 아프지 않게',
  },
  'chest-stretch': {
    name: '벽 가슴 스트레칭',
    group: '스트레칭',
    unit: '초',
    target: 30,
    sets: 1,
    rest: 20,
    transitionRest: 20,
    sided: true,
    hold: '편하게 늘려 주세요',
    cue: '팔뚝을 벽에 대고, 몸을 벽 반대쪽으로 살짝 돌리세요.',
    focus: '가슴·어깨 앞',
    caution: '어깨가 아프지 않게',
  },
  'child-pose': {
    name: '아기 자세',
    group: '스트레칭',
    unit: '초',
    target: 30,
    sets: 1,
    rest: 20,
    transitionRest: 20,
    hold: '편하게 늘려 주세요',
    cue: '무릎 꿇고 엉덩이를 발뒤꿈치에 붙인 뒤, 팔을 뻗고 숙이세요.',
    focus: '등·허리',
    caution: '숨을 참지 않게',
  },
  'free-stretch': {
    name: '자유 스트레칭',
    group: '스트레칭',
    unit: '초',
    target: 180,
    sets: 1,
    rest: 20,
    transitionRest: 20,
    hold: '자유롭게 스트레칭해 주세요',
    cue: '특정 자세 없이, 뻐근한 곳을 자유롭게 스트레칭해 주세요.',
    focus: '뻐근한 곳',
    caution: '아프지 않은 만큼만',
  },
}

/**
 * 운동 단위에 따른 최대 목표를 반환합니다.
 * @param {{ unit: string }} exercise 운동 정보
 * @returns {number} 최대 횟수 또는 시간(초)
 */
export function targetMax(exercise) {
  return exercise.unit === '초' ? 600 : 100
}

const durationFormatter =
  typeof Intl.DurationFormat === 'function' ? new Intl.DurationFormat('ko-KR', { style: 'narrow' }) : null

/**
 * 실제 소요 시간을 화면에 표시합니다.
 * @param {number} totalSeconds 실제 소요 시간(초)
 * @returns {string} 시·분·초 안내
 */
export function formatElapsedDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor(totalSeconds / 60) % 60
  const seconds = totalSeconds % 60
  if (durationFormatter && totalSeconds > 0) return durationFormatter.format({ hours, minutes, seconds })
  return [hours && `${hours}시간`, minutes && `${minutes}분`, (seconds || totalSeconds === 0) && `${seconds}초`]
    .filter(Boolean)
    .join(' ')
}

/** 운동별 시범 준비 시간(초) */
export const prepSeconds = 10

/** 1회 시간을 정하지 않은 운동의 기본값(초) */
export const defaultRepSeconds = 3

/**
 * 한쪽 기준 세트 타이머 시간을 반환합니다.
 * @param {{ exercise: string, target: number, repSeconds?: number }} row 운동 설정
 * @returns {number} 타이머 시간(초), 직접 완료 방식이면 0
 */
export function getSetSideSeconds(row) {
  return exercises[row.exercise].unit === '초' ? row.target : row.target * (row.repSeconds ?? defaultRepSeconds)
}

/**
 * 설정된 시범, 운동, 휴식 시간으로 루틴의 예상 소요 시간을 표시합니다.
 * 직접 완료하는 세트는 기본 1회 시간으로 어림합니다.
 * @param {{ exercise: string, sets: number, target: number, repSeconds?: number, rest: number, transitionRest?: number }[]} rows 운동 구성
 * @returns {string} 예상 소요 시간 안내
 */
export function describeRoutineDuration(rows) {
  const seconds = rows.reduce((total, row, index) => {
    const sideSeconds = getSetSideSeconds(row) || row.target * defaultRepSeconds
    const sides = exercises[row.exercise].sided ? 2 : 1
    const transition = index < rows.length - 1 ? (row.transitionRest ?? row.rest) : 0
    return total + prepSeconds + row.sets * sideSeconds * sides + (row.sets - 1) * row.rest + transition
  }, 0)
  const minutes = Math.round(seconds / 60)
  const duration = seconds < 60 ? `${seconds}초` : `${minutes}분`
  return `약 ${duration}`
}

/**
 * 운동 설정의 목표를 화면에 보일 글로 만듭니다.
 * @param {{ exercise: string, target: number | string }} row 운동 설정
 * @returns {string}
 */
export function describeTarget(row) {
  const { sided, unit } = exercises[row.exercise]
  return `${sided ? '한쪽 ' : ''}${row.target}${unit}`
}
