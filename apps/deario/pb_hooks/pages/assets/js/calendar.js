/* global flatpickr */
;(function () {
  let calendar
  document.addEventListener('deario:dialog-open', (event) => {
    if (event.target.id !== 'calendar-picker') return
    if (!calendar) return initCalendar()
    calendar.setDate(selectedDate())
    loadDiaryDates(calendar)
  })

  function initCalendar() {
    const el = document.getElementById('calendar-picker')
    if (!el) return

    calendar = flatpickr(el, {
      inline: true,
      disableMobile: true,
      ariaDateFormat: 'Y년 n월 j일',
      dateFormat: 'Ymd',
      appendTo: el,
      locale: 'ko',
      defaultDate: selectedDate(),
      onChange: (_selectedDates, dateStr) => {
        if (!dateStr) return
        window.dearioEditor.navigate(`/?date=${dateStr}`, el)
      },
      onMonthChange: (_selectedDates, _dateStr, instance) => {
        loadDiaryDates(instance)
      },
      onYearChange: (_selectedDates, _dateStr, instance) => {
        loadDiaryDates(instance)
      },
      onReady: (_selectedDates, _dateStr, instance) => {
        loadDiaryDates(instance)
      },
    })
  }

  function selectedDate() {
    return document.getElementById('diary-main')?.dataset.dearioDate || 'today'
  }

  async function loadDiaryDates(instance) {
    const year = instance.currentYear
    const month = String(instance.currentMonth + 1).padStart(2, '0')

    try {
      const response = await fetch(`/api/diary/month?month=${year}${month}`)
      if (!response.ok) return
      const { dates } = await response.json()
      if (year === instance.currentYear && month === String(instance.currentMonth + 1).padStart(2, '0')) {
        highlightDates(instance, dates)
      }
    } catch (err) {
      console.error(err)
    }
  }

  function highlightDates(instance, dates) {
    const diaryDates = new Set(dates)

    instance.days.querySelectorAll('.flatpickr-day').forEach((dayEl) => {
      const date = dayEl.dateObj
      if (!date) return

      const hasDiary = diaryDates.has(formatDate(date))
      dayEl.classList.toggle('has-diary', hasDiary)
      const label = instance.formatDate(date, instance.config.ariaDateFormat)
      dayEl.setAttribute('aria-label', hasDiary ? `${label}, 일기 있음` : label)
    })
  }

  function formatDate(date) {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}${month}${day}`
  }
})()
