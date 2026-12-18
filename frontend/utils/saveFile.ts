// Kept for a while so the browser can start reading a large download
const DOWNLOAD_URL_LIFETIME_MS = 10_000

// Hands `blob` to the browser as a download named `filename`
export function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS)
}
