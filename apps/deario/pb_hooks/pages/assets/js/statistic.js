/* global Chart */
;(function () {
  const moodSets = [
    { label: '😁', key: 'mood1', color: '#d6aa58' },
    { label: '🙂', key: 'mood2', color: '#839b77' },
    { label: '😐', key: 'mood3', color: '#7895a8' },
    { label: '😣', key: 'mood4', color: '#cf8060' },
    { label: '😭', key: 'mood5', color: '#9c7894' },
  ]

  document.addEventListener('DOMContentLoaded', initStatisticPage)

  function initStatisticPage() {
    const page = document.querySelector('[data-statistics]')
    const data = JSON.parse(page.dataset.statistics)
    if (!data.months.length) return

    const labels = data.months.map(formatMonth)
    const style = getComputedStyle(page)
    const primary = getComputedStyle(page.querySelector('.paper-kicker')).color
    const muted = getComputedStyle(page.querySelector('.paper-note')).color
    const line = getComputedStyle(page.querySelector('.paper-sheet')).borderTopColor

    function chartOptions(stacked) {
      const ticks = { color: muted, font: { family: style.fontFamily }, maxRotation: 0 }
      return {
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: {
            display: stacked,
            position: 'bottom',
            labels: { color: style.color, usePointStyle: true, boxHeight: 8, padding: 14, font: { size: 15 } },
          },
        },
        scales: {
          x: { stacked, ticks, grid: { display: false }, border: { display: false } },
          y: {
            stacked,
            beginAtZero: true,
            ticks: { ...ticks, precision: 0, maxTicksLimit: 6 },
            grid: { color: line },
            border: { display: false },
          },
        },
      }
    }

    new Chart(document.getElementById('countChart'), {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: '작성 수', data: data.diaryCount, backgroundColor: primary, borderRadius: 5, maxBarThickness: 36 },
        ],
      },
      options: chartOptions(false),
    })

    new Chart(document.getElementById('moodStackChart'), {
      type: 'bar',
      data: {
        labels,
        datasets: moodSets.map((mood) => ({
          label: mood.label,
          data: data[mood.key],
          backgroundColor: mood.color,
          maxBarThickness: 36,
          borderRadius: 4,
        })),
      },
      options: chartOptions(true),
    })
  }

  function formatMonth(monthStr) {
    const year = monthStr.substring(2, 4)
    const month = parseInt(monthStr.substring(4, 6), 10)
    return `${year}년 ${month}월`
  }
})()
