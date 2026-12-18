// A paste updated under a fresh key keeps its URL, and the browser may answer
// a fetch of it from its cache (see CACHE_PASTE_AGE) with the old ciphertext,
// which the new key cannot decrypt. When decryption fails, pages offer to
// fetch the paste again without the cache.
export const RELOAD_WITHOUT_CACHE = "Reload without cache"

// Ends a sentence in `parent` with a link-like button to retry without the
// cache, which pages style as a link: as a button, it would break the text
export function appendReloadLink(parent: HTMLElement, retry: () => void) {
  const button = document.createElement("button")
  button.type = "button"
  button.className = "reload-link"
  button.textContent = "reload it without the cache"
  button.addEventListener("click", () => {
    button.disabled = true
    retry()
  })
  parent.appendChild(document.createTextNode(" "))
  parent.appendChild(button)
  parent.appendChild(document.createTextNode("."))
}

// With `bypassCache`, the browser skips its cache and stores the response it
// gets, so that later loads of the paste get the current content too
export function fetchPaste(url: string, bypassCache = false, signal?: AbortSignal): Promise<Response> {
  const init: RequestInit = {}
  if (bypassCache) init.cache = "reload"
  if (signal) init.signal = signal
  return Object.keys(init).length > 0 ? fetch(url, init) : fetch(url)
}

// Reads the whole body, calling `onProgress` with the bytes read so far. These
// are the decoded bytes, so a gzip-encoded paste reads more than its
// Content-Length says. Throws once `signal` aborts.
export async function readBody(
  resp: Response,
  onProgress: (loaded: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (resp.body === null) return new Uint8Array(await resp.arrayBuffer())
  const reader = resp.body.getReader()
  // an aborted fetch should error its body too, but not every fetch does
  const stop = () => void reader.cancel(signal!.reason).catch(() => undefined)
  signal?.addEventListener("abort", stop, { once: true })
  const chunks: Uint8Array[] = []
  let loaded = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      chunks.push(value)
      loaded += value.byteLength
      onProgress(loaded)
    }
  } finally {
    signal?.removeEventListener("abort", stop)
  }
  const bytes = new Uint8Array(loaded)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}
