/* global htmx, showError */
;(function () {
  const PREVIEW_SELECTOR = "[data-deario-image-preview]"
  const UPLOAD_SELECTOR = "[data-deario-image-upload]"
  const PENDING_PREVIEW_SELECTOR = '[data-role="pending-preview"]'

  document.addEventListener("change", handlePreviewChange)
  document.addEventListener("click", handleUploadClick)

  function handlePreviewChange(event) {
    const input = event.target.closest?.(PREVIEW_SELECTOR)
    if (!input) return

    previewDiaryImage(input)
  }

  function handleUploadClick(event) {
    const button = event.target.closest?.(UPLOAD_SELECTOR)
    if (!button || button.disabled || button.hasAttribute("aria-busy")) return

    uploadDiaryImage(button)
  }

  function previewDiaryImage(input) {
    const preview = document.getElementById("diary-image-content")
    if (!preview) return
    clearPreviewDiaryImage(preview)
    const file = input.files[0]
    if (file && validImage(file)) preview.insertBefore(imagePreview(file), preview.firstChild)
  }

  function validImage(file) {
    if (file && /^image\/(jpeg|png|webp|gif|avif)$/.test(file.type) && file.size > 0 && file.size <= 5 * 1024 * 1024) return true
    showError("5MB 이하의 JPG, PNG, WebP, GIF, AVIF 이미지를 선택해 주세요.")
    return false
  }

  async function uploadDiaryImage(button) {
    const main = button.closest("#diary-main")
    const date = button.dataset.date
    const input = main?.querySelector("#diary-image-file")
    const content = main?.querySelector("#diary-image-content")
    const loading = main?.querySelector("#diary-image-loading")
    if (!date || !input || input.disabled || !content) return
    const file = input.files[0]
    function current() {
      return main.isConnected && main.dataset.dearioDate === date && main.contains(button) &&
        main.contains(input) && main.contains(content) && input.files[0] === file
    }
    if (!current() || !validImage(file)) return
    if (content.querySelectorAll("img:not([data-role='pending-preview'])").length >= 3) {
      showError("이미지는 최대 3장까지 저장할 수 있습니다.")
      return
    }

    button.setAttribute("aria-busy", "true")
    button.disabled = input.disabled = true
    showLoading(loading, true)
    try {
      if (!(await window.dearioEditor.flush()) || !current()) return
      const data = new FormData()
      data.append("date", date)
      data.append("file", file)
      const response = await fetch("/xapi/diary/image-upload", {
        method: "POST",
        headers: { "HX-Request": "true" },
        body: data,
      })
      const redirectTo = response.headers.get("HX-Redirect")
      if (redirectTo) return location.assign(redirectTo)
      const trigger = response.headers.get("HX-Trigger")
      if (trigger) return showError(JSON.parse(trigger)["deario:error"].message)
      const result = await response.text()
      if (!response.ok || !result.includes('id="diary-image-content"')) throw new Error("이미지 응답 오류")
      if (!current()) return
      htmx.swap(content, result, { swapStyle: "outerHTML" }, { eventInfo: { target: content } })
      input.value = ""
    } catch {
      if (current()) showError("이미지 업로드에 실패했습니다.")
    } finally {
      button.disabled = input.disabled = false
      button.removeAttribute("aria-busy")
      showLoading(loading, false)
    }
  }

  function imagePreview(file) {
    const img = document.createElement("img")
    img.className = "small-width small-height"
    img.dataset.role = "pending-preview"
    img.src = URL.createObjectURL(file)
    img.onload = img.onerror = () => URL.revokeObjectURL(img.src)
    return img
  }

  function clearPreviewDiaryImage(preview) {
    preview?.querySelector(PENDING_PREVIEW_SELECTOR)?.remove()
  }

  function showLoading(el, visible) {
    if (el) {
      el.style.display = visible ? "block" : "none"
    }
  }

})()
