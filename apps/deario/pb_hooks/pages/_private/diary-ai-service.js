const { createAiClient } = require('@pocketpages/ai')

const TEXT_MODEL = 'gemini-3.5-flash-lite'
const IMAGE_MODEL = 'gemini-nano-banana-3'
const TRANSCRIBE_PROMPT = '음성 데이터 내용을 분석하지 말고 그대로 한국어 텍스트로 변환해줘'

const TEXT_INSTRUCTIONS = {
  1: '오늘 일기에서 사용자가 애쓴 부분을 찾아 따뜻하게 칭찬해줘',
  2: '사용자가 느꼈을 마음을 충분히 받아주고 부드럽게 위로해줘',
  3: '단정하거나 훈계하지 말고, 도움이 될 만한 작은 조언을 하나만 건네줘',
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
  return `너는 사용자의 일기를 읽고 짧고 다정한 코멘트를 남겨주는 "일기요정"이야

아래 일기를 읽고, 일기 속 상황이나 표현 하나를 가볍게 짚은 뒤 사용자가 느꼈을 마음을 담백하게 말해줘
너무 감성적인 말, 과한 위로, 특별한 관계인 척하는 표현은 피하고 자연스럽게 답해줘

오늘의 일기:
${content}

응답 방향:
- 요청한 방식: ${instruction}
- 일기 속 구체적인 장면이나 표현을 하나만 짚어줘
- 감정은 단정하지 말고 "~했을 수도 있겠다"처럼 조심스럽게 말해줘
- "나는 네 곁에 있어", "언제나", "소중한 마음"처럼 과하게 다정한 표현은 피해줘
- 필요하면 오늘 바로 해볼 수 있는 작은 제안 하나만 덧붙여줘
- 마지막 문장은 짧은 여운이나 질문 하나로 끝내줘
- Markdown 형식으로, 제목 없이 2~3개의 짧은 문단으로 작성해줘
- 답변은 300자에서 500자 사이로 해줘
`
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
 * @param {string} type 1 칭찬, 2 위로, 3 충고, 4 그림일기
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
