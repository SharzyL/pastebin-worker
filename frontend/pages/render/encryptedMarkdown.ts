// Renders an encrypted markdown paste on /a/<name>, whose page arrives empty.
// The URL fragment is "#<key>" or "#<key>:<section>"; neither part is sent to
// the server. See doc/paste-crypto.md.
import type { EncryptionScheme } from "../../utils/encryption.js"
import { decodeKey, decrypt } from "../../utils/encryption.js"
import { highlightCodeBlocks } from "../../utils/highlight-client.js"
import { renderMarkdownDoc } from "../../../shared/markdownDoc.js"
import { initScrollSpy } from "./scrollSpy.js"
import { fetchPaste, RELOAD_WITHOUT_CACHE } from "../../utils/fetchPaste.js"

// Keys are base64 without "/" or padding, so they never contain this
const SECTION_SEP = ":"

interface Fragment {
  key: string
  section?: string
}

declare global {
  interface Window {
    MathJax?: { startup?: { promise: Promise<void> }; typesetPromise?: (elements?: Element[]) => Promise<void> }
  }
}

function decodeSection(s: string): string | undefined {
  try {
    return decodeURIComponent(s) || undefined
  } catch {
    return undefined
  }
}

// `hash` includes the leading "#"
export function parseFragment(hash: string): Fragment {
  const raw = hash.slice(1)
  const sep = raw.indexOf(SECTION_SEP)
  if (sep < 0) return { key: raw }
  const section = decodeSection(raw.slice(sep + 1))
  return section === undefined ? { key: raw.slice(0, sep) } : { key: raw.slice(0, sep), section }
}

export function sectionHref(key: string, section: string): string {
  return `#${key}${SECTION_SEP}${encodeURIComponent(section)}`
}

function dialogButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button")
  button.type = "button"
  button.textContent = label
  button.addEventListener("click", onClick)
  return button
}

// Errors show in a dialog over the empty page, as on the display page, so
// they do not read as the content of the paste. With `retry`, the dialog
// offers to load the paste again without the cache.
function showError(root: HTMLElement, title: string, detail: string, retry?: () => void) {
  root.replaceChildren()
  document.querySelector(".error-dialog")?.remove()
  const dialog = document.createElement("dialog")
  dialog.className = "error-dialog"
  const heading = document.createElement("h2")
  heading.textContent = title
  const paragraph = document.createElement("p")
  paragraph.textContent = detail
  const actions = document.createElement("div")
  actions.className = "actions"
  if (retry) {
    actions.appendChild(
      dialogButton(RELOAD_WITHOUT_CACHE, () => {
        dialog.close()
        dialog.remove()
        retry()
      }),
    )
  }
  actions.appendChild(dialogButton("Close", () => dialog.close()))
  dialog.appendChild(heading)
  dialog.appendChild(paragraph)
  dialog.appendChild(actions)
  document.body.appendChild(dialog)
  dialog.showModal()
}

function scrollToSection(section: string | undefined) {
  if (section !== undefined) document.getElementById(section)?.scrollIntoView()
}

// MathJax loads asynchronously. If it is still starting, its first pass picks
// the rendered math up; otherwise the new content is typeset explicitly.
async function typesetMath(root: HTMLElement) {
  const mathJax = window.MathJax
  if (!mathJax?.typesetPromise) return
  await mathJax.startup?.promise
  await mathJax.typesetPromise([root])
}

// Small pastes come embedded in the page as base64
function embeddedCiphertext(root: HTMLElement): Uint8Array | undefined {
  const embedded = root.dataset.ciphertext
  return embedded === undefined ? undefined : Uint8Array.from(atob(embedded), (c) => c.charCodeAt(0))
}

async function fetchCiphertext(root: HTMLElement, src: string, bypassCache: boolean): Promise<Uint8Array | null> {
  const resp = await fetchPaste(src, bypassCache)
  if (!resp.ok) {
    showError(root, "Failed to fetch the paste", `${resp.status} ${await resp.text()}`)
    return null
  }
  return new Uint8Array(await resp.arrayBuffer())
}

async function decryptPaste(root: HTMLElement, key: string, bypassCache: boolean): Promise<string | null> {
  const src = root.dataset.src!
  const scheme = root.dataset.scheme as EncryptionScheme
  if (!key) {
    showError(root, "Encrypted paste", 'Open this paste with the full link, including the key after "#".')
    return null
  }
  let cryptoKey: CryptoKey
  try {
    cryptoKey = await decodeKey(scheme, key)
  } catch (e) {
    showError(root, "Invalid decryption key", (e as Error).message)
    return null
  }
  // The ciphertext embedded in the page is as old as the page, which the
  // browser may have cached too: without the cache, fetch the paste instead,
  // and refresh the cached page for the next time it is opened
  const embedded = bypassCache ? undefined : embeddedCiphertext(root)
  if (bypassCache && root.dataset.ciphertext !== undefined) {
    void fetch(location.pathname + location.search, { cache: "reload" }).catch(() => undefined)
  }
  const ciphertext = embedded ?? (await fetchCiphertext(root, src, bypassCache))
  if (ciphertext === null) return null
  const plaintext = await decrypt(scheme, cryptoKey, ciphertext)
  if (plaintext === null) {
    showError(
      root,
      "Decryption failed",
      "Could not decrypt the paste with the key in the URL. The key may be wrong, or the paste was updated " +
        "and your browser still has the old version: reload it without the cache.",
      () => void renderEncryptedMarkdown(root, true),
    )
    return null
  }
  return new TextDecoder().decode(plaintext)
}

export async function renderEncryptedMarkdown(root: HTMLElement, bypassCache = false) {
  const { key, section } = parseFragment(location.hash)
  const content = await decryptPaste(root, key, bypassCache)
  if (content === null) return

  const doc = renderMarkdownDoc(content)
  document.title = doc.title
  root.innerHTML = doc.html
  const page = root.closest(".page")
  if (doc.tocHtml && page) {
    page.insertAdjacentHTML("afterbegin", doc.tocHtml)
    page.classList.add("has-toc")
  }

  // Point in-page links at "#<key>:<section>", so following, copying or
  // opening them keeps the key in the URL
  document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach((a) => {
    const target = decodeSection(a.getAttribute("href")!.slice(1))
    if (target !== undefined) a.setAttribute("href", sectionHref(key, target))
  })

  initScrollSpy((hash) => parseFragment(hash).section)
  // The browser looks for an element with the id "<key>:<section>" and does
  // not find one, so scrolling is up to us
  window.addEventListener("hashchange", () => {
    const next = parseFragment(location.hash)
    if (next.key !== key) location.reload()
    else scrollToSection(next.section)
  })
  scrollToSection(section)

  await highlightCodeBlocks(root)
  await typesetMath(root)
}
