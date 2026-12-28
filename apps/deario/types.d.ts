declare namespace types {
  /** 일기 변경이 거절된 이유입니다. */
  type DiaryRejection = {
    status: number
    message: string
  }

  /** 일기 편집 화면 하루치 값입니다. */
  type DiaryDay = {
    date: string
    prevDate: string
    nextDate: string
    today: string
    dateLabel: string
    content: string
    version: string
    mood: string
    hasAi: boolean
    hasImages: boolean
  }

  /** 검색 결과에서 검색어 앞뒤를 나눈 값입니다. */
  type DiarySnippet = {
    prefix: string
    match: string
    suffix: string
  }

  /** 월별 작성 수와 기분 분포입니다. */
  type DiaryStatistics = {
    months: string[]
    diaryCount: number[]
    mood1: number[]
    mood2: number[]
    mood3: number[]
    mood4: number[]
    mood5: number[]
  }

  /** 일기요정이 만든 결과입니다. 글과 그림 중 하나만 채워집니다. */
  type DiaryAiResult = {
    text: string
    imageSrc: string
  }
}
