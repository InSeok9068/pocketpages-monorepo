/* global Chart */
;(function () {
  const moodSets = [
    { label: '😁', key: 'mood1', color: '#ffeb3b' },
    { label: '🙂', key: 'mood2', color: '#8bc34a' },
    { label: '😐', key: 'mood3', color: '#03a9f4' },
    { label: '😣', key: 'mood4', color: '#ff9800' },
    { label: '😭', key: 'mood5', color: '#f44336' },
  ]

  document.addEventListener('DOMContentLoaded', initStatisticPage)

  function initStatisticPage() {
    const data = JSON.parse(document.querySelector('[data-statistics]').dataset.statistics)
    const labels = data.months.map(formatMonth)

    renderDiaryCountChart(document.getElementById('countChart'), labels, data)
    renderMoodStackChart(document.getElementById('moodStackChart'), labels, data)
  }

  function renderDiaryCountChart(canvas, labels, data) {
    new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: '작성 수',
            data: data.diaryCount,
            backgroundColor: 'rgba(33,150,243,0.5)',
          },
        ],
      },
    })
  }

  function renderMoodStackChart(canvas, labels, data) {
    new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels,
        datasets: moodSets.map((mood) => ({
          label: mood.label,
          data: data[mood.key],
          backgroundColor: mood.color,
        })),
      },
      options: {
        scales: {
          x: { stacked: true },
          y: { stacked: true, beginAtZero: true },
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
