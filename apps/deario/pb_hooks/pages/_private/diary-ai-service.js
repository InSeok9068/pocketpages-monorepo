const { createAiClient } = require('@pocketpages/ai')

const TEXT_MODEL = 'gemini-3.5-flash-lite'
const IMAGE_MODEL = 'gemini-nano-banana-3'
const TRANSCRIBE_PROMPT = '음성 데이터 내용을 분석하지 말고 그대로 한국어 텍스트로 변환해줘'

const TEXT_INSTRUCTIONS = {
  1: `결과뿐 아니라 작은 노력이나 선택, 태도, 배려에서 좋은 점을 찾아 왜 칭찬할 만한지 구체적으로 말해줘.
잘못한 행동까지 두둔하거나 과장하지 말고, 조언이나 개선점은 덧붙이지 마.`,
  2: `일기를 쓴 사람이 어떤 순간에 어떤 마음이었는지 헤아리고 부드럽게 위로해줘.
남과 비교하거나 억지로 긍정적인 의미를 찾지 말고, 조언이나 해결책은 제시하지 마.
편안하거나 기쁜 날이라면 숨은 어려움을 찾지 말고 그 마음을 함께 느껴줘.`,
  3: `일기를 쓴 사람의 입장을 이해하되 무조건 동조하지는 마. 놓친 관점이나 아쉬운 행동이 있다면 사람을 탓하지 말고 솔직하게 짚어줘.
훈계하지 말고 현실적으로 실천할 수 있는 조언을 하나만 건네줘. 별다른 문제가 없다면 억지로 잘못을 찾지 마.`,
}

const IMAGE_INSTRUCTION = `Create a vertical (1x4) comic strip in a single image
The image should contain 4 equal rectangular panels arranged vertically from top to bottom.

Requirements
- Divide a single image into 4 equal vertical rectangular panels, arranged from top to bottom (1x4 layout).
- Use only visual storytelling — composition, colors, lighting, and facial expressions should convey the story and emotions.
- No text, captions, speech bubbles, signs, or any written language at all.
- Maintain visual consistency across all panels.
- Each panel should focus on one meaningful moment or emotion.
- The four panels together must tell a complete story.
- The story should have a clear beginning (introduction), development, conflict or change, and resolution.
- The situation or emotion should be simple, relatable, and easy to understand without words.`

/**
 * 일기요정 글 프롬프트를 만듭니다.
 * @param {string} content 일기 본문
 * @param {string} instruction 요청한 방식
 * @returns {string} 프롬프트
 */
function buildFeedbackPrompt(content, instruction) {
  return `너는 일기를 읽고 짧은 답장을 남기는 "일기요정"이야.

오늘의 일기:
${content}

요청한 답장 방식:
${instruction}

답장 기준:
- 일기 속 구체적인 장면이나 표현 하나를 중심으로 써줘.
- 직접 표현한 감정은 그대로 받아들여. 일기에 없는 사실을 지어내거나 드러나지 않은 감정과 상대의 의도를 단정하지 마.
- 다정하고 자연스러운 반말로 써줘. 상투적인 위로나 과장된 친밀감, 이모지는 피해줘.
- 억지로 질문이나 교훈을 덧붙이지 말고 자연스럽게 마무리해줘.
- 제목 없이 짧은 편지처럼 1~3문단으로 써줘. 보통 150~400자 정도면 충분하고, 짧은 일기에는 더 짧게 답해도 좋아.`
}

/**
 * Gemini 응답에서 이미지를 꺼냅니다.
 * @param {Record<string, any>} responseJson Gemini 응답
 * @returns {string} 이미지 data URL. 없으면 빈 문자열
 */
function findImageSrc(responseJson) {
  const candidate = (responseJson.candidates || [])[0] || {}
  const parts = (candidate.content && candidate.content.parts) || []
  // 생각 과정에서 만든 중간 그림은 결과가 아닙니다.
  const imagePart = parts.find(function (part) {
    return part.inlineData && !part.thought
  })
  if (!imagePart) return ''

  const mimeType = String(imagePart.inlineData.mimeType || '')
  const data = String(imagePart.inlineData.data || '')
  if (!/^image\/(png|jpeg|webp)$/.test(mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return ''
  return 'data:' + mimeType + ';base64,' + data
}

/**
 * 지원하는 일기요정 요청인지 확인합니다.
 * @param {string} type 요청 유형
 * @returns {boolean} 1~4면 true
 */
function isFeedbackType(type) {
  return /^[1-4]$/.test(type)
}

/**
 * 일기로 피드백 글이나 그림일기를 만듭니다.
 * @param {string} type 1 칭찬, 2 위로, 3 조언, 4 그림일기
 * @param {string} content 일기 본문
 * @returns {types.DiaryAiResult} 만든 결과
 */
function generateFeedback(type, content) {
  const ai = createAiClient()

  if (type === '4') {
    const imageResult = ai.gemini({
      model: IMAGE_MODEL,
      input: IMAGE_INSTRUCTION + '\n\ncontent : ' + content,
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '9:16' } },
      timeoutSeconds: 120,
      maxAttempts: 1,
    })
    if (!imageResult.ok)
      throw new Error('그림일기 요청 실패: ' + imageResult.statusCode + ' ' + imageResult.errorMessage)
    const imageSrc = findImageSrc(imageResult.responseJson)
    if (!imageSrc) throw new Error('그림일기 응답에 이미지가 없습니다.')
    return { text: '', imageSrc: imageSrc }
  }

  const result = ai.gemini({
    model: TEXT_MODEL,
    input: buildFeedbackPrompt(content, TEXT_INSTRUCTIONS[type]),
    timeoutSeconds: 60,
    maxAttempts: 2,
  })
  if (!result.ok || !result.text) throw new Error('피드백 요청 실패: ' + result.statusCode + ' ' + result.errorMessage)
  return { text: result.text, imageSrc: '' }
}

/**
 * 녹음을 한국어 글로 바꿉니다.
 * @param {string} mimeType 음성 MIME 타입
 * @param {string} data base64 음성
 * @returns {string} 변환한 글
 */
function transcribeAudio(mimeType, data) {
  const result = createAiClient().gemini({
    model: TEXT_MODEL,
    contents: [{ parts: [{ text: TRANSCRIBE_PROMPT }, { inlineData: { mimeType: mimeType, data: data } }] }],
    timeoutSeconds: 60,
    maxAttempts: 1,
  })
  if (!result.ok || !result.text)
    throw new Error('음성 변환 요청 실패: ' + result.statusCode + ' ' + result.errorMessage)
  return result.text
}

module.exports = {
  generateFeedback,
  isFeedbackType,
  transcribeAudio,
}
