import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { waitFor } from "@testing-library/react"

import { encodeKey, encrypt, genKey } from "../utils/encryption.js"
import { parseFragment, renderEncryptedMarkdown, sectionHref } from "../pages/render/encryptedMarkdown.js"
import { ENCRYPTED_MARKDOWN_ID } from "../../shared/constants.js"

const doc = `# Title

Intro with a [link to usage](#usage).

## Install

\`\`\`js
console.log(1)
\`\`\`

## Usage

Text.

## Notes

More.
`

async function setup(content: string, embed = false): Promise<{ key: string; root: HTMLElement }> {
  const cryptoKey = await genKey("AES-GCM")
  const ciphertext = await encrypt("AES-GCM", cryptoKey, new TextEncoder().encode(content))
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(ciphertext as BlobPart))),
  )
  document.body.innerHTML =
    `<div class="page"><article class="markdown-body">` +
    `<div id="${ENCRYPTED_MARKDOWN_ID}" data-src="/abcd" data-scheme="AES-GCM"` +
    (embed ? ` data-ciphertext="${btoa(String.fromCharCode(...ciphertext))}"` : "") +
    `></div>` +
    `</article></div>`
  return { key: await encodeKey(cryptoKey), root: document.getElementById(ENCRYPTED_MARKDOWN_ID)! }
}

// the dialog errors show in, if it is open
function errorDialog(): HTMLDialogElement | null {
  const dialog = document.querySelector<HTMLDialogElement>("dialog.error-dialog")
  return dialog?.open ? dialog : null
}

describe("encrypted markdown page", () => {
  const scrolled: string[] = []

  beforeEach(() => {
    scrolled.length = 0
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id)
    }
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.open = false
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    history.replaceState(null, "", "/")
    document.body.innerHTML = ""
  })

  it("parses key and section from the fragment", () => {
    expect(parseFragment("#abc")).toStrictEqual({ key: "abc" })
    expect(parseFragment("#abc:usage")).toStrictEqual({ key: "abc", section: "usage" })
    expect(parseFragment("#abc:")).toStrictEqual({ key: "abc" })
    expect(parseFragment(sectionHref("abc", "使い方 a:b"))).toStrictEqual({ key: "abc", section: "使い方 a:b" })
    expect(parseFragment("")).toStrictEqual({ key: "" })
  })

  it("decrypts, renders, and keeps the key in in-page links", async () => {
    const { key, root } = await setup(doc)
    history.replaceState(null, "", `/a/abcd#${key}:usage`)
    await renderEncryptedMarkdown(root)

    expect(fetch).toHaveBeenCalledWith("/abcd")
    expect(document.title).toStrictEqual("Title")
    expect(root.querySelector("h2#install")).not.toBeNull()
    expect(root.querySelector("code.language-js")).not.toBeNull()
    expect(document.querySelector(".page")!.classList.contains("has-toc")).toStrictEqual(true)

    // the table of contents, heading anchors and links in the text all carry the key
    const tocHrefs = Array.from(document.querySelectorAll(".toc a"), (a) => a.getAttribute("href"))
    expect(tocHrefs).toStrictEqual([`#${key}:install`, `#${key}:usage`, `#${key}:notes`])
    expect(root.querySelector("h2#notes .header-anchor")!.getAttribute("href")).toStrictEqual(`#${key}:notes`)
    expect(root.querySelector('p a[href*="usage"]')!.getAttribute("href")).toStrictEqual(`#${key}:usage`)

    // the section in the initial fragment is scrolled to, and so are later ones
    expect(scrolled).toStrictEqual(["usage"])
    location.hash = `${key}:notes`
    await waitFor(() => expect(scrolled).toStrictEqual(["usage", "notes"]))
    expect(parseFragment(location.hash).key).toStrictEqual(key)
  })

  it("uses the embedded ciphertext without fetching", async () => {
    const { key, root } = await setup(doc, true)
    history.replaceState(null, "", `/a/abcd#${key}`)
    await renderEncryptedMarkdown(root)
    expect(fetch).not.toHaveBeenCalled()
    expect(document.title).toStrictEqual("Title")
  })

  it("offers to reload without the cache when the paste does not decrypt", async () => {
    // the page and the paste in the browser cache are of an old version, under another key
    const { root } = await setup("# Old", true)
    const newKey = await genKey("AES-GCM")
    const current = await encrypt("AES-GCM", newKey, new TextEncoder().encode(doc))
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      Promise.resolve(new Response((init?.cache === "reload" ? current : new Uint8Array()) as BlobPart)),
    )
    vi.stubGlobal("fetch", fetchMock)
    history.replaceState(null, "", `/a/abcd#${await encodeKey(newKey)}`)
    await renderEncryptedMarkdown(root)

    expect(errorDialog()!.textContent).toContain("Decryption failed")
    // the page shows nothing that reads like the paste
    expect(root.textContent).toStrictEqual("")
    expect(fetchMock).not.toHaveBeenCalled()
    Array.from(errorDialog()!.querySelectorAll("button"))
      .find((b) => b.textContent === "Reload without cache")!
      .click()
    expect(errorDialog()).toBeNull()

    // the title may be left from an earlier test: wait for the content
    await waitFor(() => expect(root.querySelector("h2#install")).not.toBeNull())
    expect(document.title).toStrictEqual("Title")
    // the paste is fetched without the cache, and the cached page is refreshed too
    expect(fetchMock).toHaveBeenCalledWith("/abcd", { cache: "reload" })
    expect(fetchMock).toHaveBeenCalledWith("/a/abcd", { cache: "reload" })
  })

  it("shows an error without a key or with a wrong key", async () => {
    const { root } = await setup(doc)
    history.replaceState(null, "", "/a/abcd")
    await renderEncryptedMarkdown(root)
    expect(errorDialog()!.textContent).toContain("including the key")
    // only a wrong key or a stale cache warrants a reload
    expect(Array.from(errorDialog()!.querySelectorAll("button"), (b) => b.textContent)).toStrictEqual(["Close"])
    expect(root.textContent).toStrictEqual("")
    expect(fetch).not.toHaveBeenCalled()
    errorDialog()!.querySelector("button")!.click()
    expect(errorDialog()).toBeNull()

    const other = await setup(doc)
    history.replaceState(null, "", `/a/abcd#${await encodeKey(await genKey("AES-GCM"))}`)
    await renderEncryptedMarkdown(other.root)
    expect(errorDialog()!.textContent).toContain("Decryption failed")
    expect(other.root.textContent).not.toContain("Install")
  })
})
