/* global Chart */
;(function () {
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
    const ticks = { color: muted, font: { family: style.fontFamily }, maxRotation: 0 }

    new Chart(document.getElementById('countChart'), {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: '작성 수', data: data.diaryCount, backgroundColor: primary, borderRadius: 5, maxBarThickness: 36 },
        ],
      },
      options: {
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks, grid: { display: false }, border: { display: false } },
          y: {
            beginAtZero: true,
            ticks: { ...ticks, precision: 0, maxTicksLimit: 6 },
            grid: { color: line },
            border: { display: false },
          },
        },
      },
    })
  }

  function formatMonth(monthStr) {
    const year = monthStr.substring(2, 4)
    const month = parseInt(monthStr.substring(4, 6), 10)
    return `${year}년 ${month}월`
  }
})()
