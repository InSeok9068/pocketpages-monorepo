/* global showError */
;(function () {
  const FORM_ID = 'diary-image-form'

  document.addEventListener('change', (event) => {
    if (event.target.id === 'diary-image-file') previewImage(event.target)
  })

  // 업로드 전에 파일을 확인하고, 방금 쓴 본문부터 저장합니다.
  document.addEventListener('htmx:confirm', async (event) => {
    const form = event.target
    if (form.id !== FORM_ID) return
    event.preventDefault()
    if (!validImage(form.elements.file.files[0])) return
    if (document.querySelectorAll('#diary-image-content a img').length >= 3) {
      showError('이미지는 최대 3장까지 저장할 수 있습니다.')
      return
    }
    if (await window.dearioEditor.flush()) event.detail.issueRequest(true)
  })

  document.addEventListener('htmx:afterRequest', (event) => {
    const { elt, successful, xhr } = event.detail
    if (elt.id === FORM_ID && successful && xhr.getResponseHeader('HX-Reswap') !== 'none') elt.reset()
  })

  function previewImage(input) {
    const content = document.getElementById('diary-image-content')
    content.querySelector('[data-pending-preview]')?.remove()
    const file = input.files[0]
    if (!file || !validImage(file)) return

    const img = document.createElement('img')
    img.className = 'small-width small-height'
    img.alt = '업로드할 이미지'
    img.dataset.pendingPreview = ''
    img.src = URL.createObjectURL(file)
    img.onload = img.onerror = () => URL.revokeObjectURL(img.src)
    content.prepend(img)
  }

  function validImage(file) {
    if (file && /^image\/(jpeg|png|webp|gif|avif)$/.test(file.type) && file.size > 0 && file.size <= 5 * 1024 * 1024)
      return true
    showError('5MB 이하의 JPG, PNG, WebP, GIF, AVIF 이미지를 선택해 주세요.')
    return false
  }
})()
