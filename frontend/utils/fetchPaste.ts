// A paste updated under a fresh key keeps its URL, and the browser may answer
// a fetch of it from its cache (see CACHE_PASTE_AGE) with the old ciphertext,
// which the new key cannot decrypt. When decryption fails, pages offer to
// fetch the paste again without the cache.
export const RELOAD_WITHOUT_CACHE = "Reload without cache"

// With `bypassCache`, the browser skips its cache and stores the response it
// gets, so that later loads of the paste get the current content too
export function fetchPaste(url: string, bypassCache = false): Promise<Response> {
  return bypassCache ? fetch(url, { cache: "reload" }) : fetch(url)
}
