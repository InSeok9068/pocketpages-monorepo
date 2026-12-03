/** 운동 id별 이름, 분류, 단위, 기본 목표, 좌우 여부, 자세 안내 */
export const exercises = {
  'squat': {
    name: '스쿼트',
    group: '맨몸',
    unit: '회',
    target: 10,
    cue: '발바닥을 바닥에 두고, 엉덩이를 내려갔다가 일어나세요.',
  },
  'push-up': {
    name: '푸시업',
    group: '맨몸',
    unit: '회',
    target: 8,
    cue: '몸통을 곧게 유지하고, 팔꿈치를 굽혀 내려갔다가 올라오세요.',
  },
  'plank': {
    name: '플랭크',
    group: '맨몸',
    unit: '초',
    target: 20,
    cue: '팔꿈치를 어깨 아래에 두고, 몸통을 유지하며 호흡하세요.',
  },
  'glute-bridge': {
    name: '글루트 브리지',
    group: '맨몸',
    unit: '회',
    target: 12,
    cue: '발바닥으로 바닥을 밀며, 어깨부터 무릎까지 곧아지게 엉덩이를 올리세요.',
  },
  'reverse-lunge': {
    name: '리버스 런지',
    group: '맨몸',
    unit: '회',
    target: 8,
    sided: true,
    cue: '한 발을 뒤로 보내며 내려갔다가, 앞발로 바닥을 밀며 돌아오세요.',
  },
  'dead-bug': {
    name: '데드버그',
    group: '맨몸',
    unit: '회',
    target: 8,
    sided: true,
    cue: '허리를 바닥에 붙인 채, 한 팔과 반대쪽 다리를 함께 뻗으세요.',
  },
  'dumbbell-row': {
    name: '덤벨 로우',
    group: '덤벨',
    unit: '회',
    target: 10,
    sided: true,
    cue: '등을 곧게 펴고 숙인 뒤, 팔꿈치를 엉덩이 쪽으로 당기세요.',
  },
  'romanian-deadlift': {
    name: '루마니안 데드리프트',
    group: '덤벨',
    unit: '회',
    target: 10,
    cue: '무릎을 살짝 굽히고, 등을 편 채 엉덩이를 뒤로 보냈다가 일어나세요.',
  },
  'shoulder-press': {
    name: '숄더프레스',
    group: '덤벨',
    unit: '회',
    target: 10,
    cue: '허리를 젖히지 말고, 덤벨을 어깨 옆에서 머리 위로 밀어 올리세요.',
  },
  'lateral-raise': {
    name: '사이드 레터럴 레이즈',
    group: '덤벨',
    unit: '회',
    target: 12,
    cue: '팔꿈치를 살짝 굽히고, 덤벨을 어깨 높이까지 옆으로 올리세요.',
  },
  'band-pull-apart': {
    name: '밴드 풀어파트',
    group: '밴드',
    unit: '회',
    target: 15,
    cue: '밴드를 가슴 앞에 들고, 어깨를 으쓱하지 않으며 양옆으로 벌리세요.',
  },
  'band-row': {
    name: '밴드 로우',
    group: '밴드',
    unit: '회',
    target: 12,
    cue: '발에 밴드를 단단히 걸고, 허리를 세운 채 팔꿈치를 뒤로 당기세요.',
  },
  'band-knee-raise': {
    name: '밴드 니 레이즈',
    group: '밴드',
    unit: '회',
    target: 10,
    sided: true,
    cue: '의자에 앉아 양발에 밴드를 걸고, 한쪽 무릎을 천천히 올렸다 내리세요.',
  },
}

/** 1회 시간을 정하지 않은 운동의 기본값(초) */
export const defaultRepSeconds = 3

/**
 * 운동 설정의 목표를 화면에 보일 글로 만듭니다.
 * @param {{ exercise: string, target: number | string }} row 운동 설정
 * @returns {string}
 */
export function describeTarget(row) {
  const { sided, unit } = exercises[row.exercise]
  return `${sided ? '한쪽 ' : ''}${row.target}${unit}`
}
