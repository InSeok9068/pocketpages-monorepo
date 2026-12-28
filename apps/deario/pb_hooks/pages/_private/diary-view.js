const { addDiaryDays, contentVersion, todayDate } = require('./diary-data')

const WEEKDAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일']
const SNIPPET_BEFORE = 3
const SNIPPET_AFTER = 4
const SNIPPET_FALLBACK = 15

/**
 * 날짜의 요일을 반환합니다.
 * @param {string} date YYYYMMDD
 * @returns {string} 예: 월요일
 */
function weekday(date) {
  const day = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8))))
  return WEEKDAYS[day.getUTCDay()]
}

/**
 * 편집 화면에 표시할 하루 값을 만듭니다.
 * @param {string} date YYYYMMDD
 * @param {any | null} diary 일기 Record
 * @returns {types.DiaryDay} 화면 값
 */
function buildDiaryDay(date, diary) {
  const content = diary ? String(diary.get('content') || '') : ''
  return {
    date: date,
    prevDate: addDiaryDays(date, -1),
    nextDate: addDiaryDays(date, 1),
    today: todayDate(),
    dateLabel: Number(date.slice(4, 6)) + '월 ' + Number(date.slice(6, 8)) + '일',
    content: content,
    version: contentVersion(content),
    mood: (diary && String(diary.get('mood') || '')) || '0',
    hasAi: !!diary && !!(diary.get('ai_feedback') || diary.get('ai_image')),
    hasImages: !!diary && diary.get('images').length > 0,
  }
}

/**
 * 목록용 날짜를 만듭니다.
 * @param {string} date YYYYMMDD
 * @returns {string} 예: 2026년 01월 05일 월요일
 */
function formatLongDate(date) {
  return date.slice(0, 4) + '년 ' + date.slice(4, 6) + '월 ' + date.slice(6, 8) + '일 ' + weekday(date)
}

/**
 * 검색 결과용 짧은 날짜를 만듭니다.
 * @param {string} date YYYYMMDD
 * @returns {string} 예: 26년 1월 5일 월
 */
function formatShortDate(date) {
  return (
    date.slice(2, 4) + '년 ' + Number(date.slice(4, 6)) + '월 ' + Number(date.slice(6, 8)) + '일 ' + weekday(date)[0]
  )
}

/**
 * 본문에서 검색어와 앞뒤 몇 글자만 잘라 냅니다.
 * @param {string} content 일기 본문
 * @param {string} keyword 검색어
 * @returns {types.DiarySnippet} 검색어 앞, 검색어, 뒤
 */
function buildSnippet(content, keyword) {
  const matchIndex = content.toLowerCase().indexOf(keyword.toLowerCase())
  if (matchIndex === -1) {
    const characters = Array.from(content)
    const isLong = characters.length > SNIPPET_FALLBACK
    return { prefix: characters.slice(0, SNIPPET_FALLBACK).join('') + (isLong ? '...' : ''), match: '', suffix: '' }
  }

  // 이모지가 반으로 잘리지 않게 글자 단위로 자릅니다.
  const before = Array.from(content.slice(0, matchIndex))
  const after = Array.from(content.slice(matchIndex + keyword.length))
  return {
    prefix: (before.length > SNIPPET_BEFORE ? '...' : '') + before.slice(-SNIPPET_BEFORE).join(''),
    match: content.slice(matchIndex, matchIndex + keyword.length),
    suffix: after.slice(0, SNIPPET_AFTER).join('') + (after.length > SNIPPET_AFTER ? '...' : ''),
  }
}

module.exports = {
  buildDiaryDay,
  buildSnippet,
  formatLongDate,
  formatShortDate,
}
