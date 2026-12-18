import { describe, it, expect, beforeAll, afterEach, afterAll, vi } from "vitest"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import { renderToString } from "react-dom/server"
import { DisplayPaste } from "../pages/DisplayPaste.js"
import { DisplayPasteView } from "../pages/DisplayPasteView.js"

import "@testing-library/jest-dom/vitest"
import { userEvent } from "@testing-library/user-event"
import { setupServer } from "msw/node"
import { http, HttpResponse } from "msw"
import { encodeKey, encrypt, genKey } from "../utils/encryption.js"
import { stubBrowerFunctions, unStubBrowerFunctions } from "./testUtils.js"
import { MAX_AUTO_FETCH_BYTES } from "../../shared/constants.js"
import type { SerializedPasteData } from "../../shared/interfaces.js"

interface RespInit {
  body: ArrayBuffer
  headers: Record<string, string>
}

function mockPaste(pasteName: string, init: RespInit) {
  const headers = { ...init.headers, "Content-Length": String(init.body.byteLength) }
  return [
    http.head(`/${pasteName}`, () => new HttpResponse(null, { headers })),
    http.get(`/${pasteName}`, () => HttpResponse.arrayBuffer(init.body, { headers })),
  ]
}

const server = setupServer()

beforeAll(() => {
  stubBrowerFunctions()
  globalThis.URL.createObjectURL = () => "blob:mock"
  server.listen()
})

afterEach(() => {
  vi.restoreAllMocks()
  server.resetHandlers()
  cleanup()
  delete (window as Window & { __PASTE_DATA__?: SerializedPasteData }).__PASTE_DATA__
})

afterAll(() => {
  unStubBrowerFunctions()
  server.close()
})

describe("DisplayPaste", () => {
  it("auto-fetches and highlights small plain text", async () => {
    const text = "hello world"
    server.use(
      ...mockPaste("abcd", {
        body: new TextEncoder().encode(text).buffer,
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const article = await screen.findByRole("article")
    expect(article.textContent).toStrictEqual(text)
  })

  it("wraps long lines on demand and remembers the choice", async () => {
    const text = "first line\n\nthird line"
    server.use(
      ...mockPaste("abcd", {
        body: new TextEncoder().encode(text).buffer,
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))
    localStorage.removeItem("wrapLines")

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const article = await screen.findByRole("article")
    expect(article.querySelector("pre")).not.toBeNull()
    const toggle = screen.getByRole("button", { name: "Wrap lines" })
    expect(toggle).toHaveAttribute("aria-pressed", "false")

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-pressed", "true")
    const wrapped = screen.getByRole("article")
    expect(wrapped.querySelector("pre")).toBeNull()
    expect(wrapped.querySelectorAll(".line-number")).toHaveLength(3)
    expect(localStorage.getItem("wrapLines")).toStrictEqual("true")

    // a later page starts wrapped
    cleanup()
    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Wrap lines" })).toHaveAttribute("aria-pressed", "true"),
    )
    localStorage.removeItem("wrapLines")
  })

  it("renders plain image via raw URL without downloading bytes", async () => {
    // Body is irrelevant: the frontend should not GET it. We still provide a
    // GET handler that would fail loudly if it were called.
    let getCalled = false
    server.use(
      http.head("/abcd", () => {
        return new HttpResponse(null, {
          headers: {
            "Content-Type": "image/png",
            "Content-Length": "12345",
            "Content-Disposition": "inline; filename*=UTF-8''cat.png",
          },
        })
      }),
      http.get("/abcd", () => {
        getCalled = true
        return new HttpResponse(null, { status: 500 })
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const img = await screen.findByRole("img")
    expect(img.getAttribute("src")).toStrictEqual("/abcd")
    expect(getCalled).toStrictEqual(false)
  })

  it("renders plain audio via raw URL without downloading bytes", async () => {
    let getCalled = false
    server.use(
      http.head("/abcd", () => {
        return new HttpResponse(null, {
          headers: { "Content-Type": "audio/mpeg", "Content-Length": "999999" },
        })
      }),
      http.get("/abcd", () => {
        getCalled = true
        return new HttpResponse(null, { status: 500 })
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const audio = await screen.findByLabelText("abcd")
    expect(audio.tagName.toLowerCase()).toStrictEqual("audio")
    expect(audio.getAttribute("src")).toStrictEqual("/abcd")
    expect(audio.hasAttribute("controls")).toStrictEqual(true)
    expect(getCalled).toStrictEqual(false)
  })

  it("renders plain video via raw URL without downloading bytes", async () => {
    let getCalled = false
    server.use(
      http.head("/abcd", () => {
        return new HttpResponse(null, {
          headers: {
            "Content-Type": "video/mp4",
            "Content-Length": "9999999",
            "Content-Disposition": "inline; filename*=UTF-8''clip.mp4",
          },
        })
      }),
      http.get("/abcd", () => {
        getCalled = true
        return new HttpResponse(null, { status: 500 })
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const video = await screen.findByLabelText("clip.mp4")
    expect(video.tagName.toLowerCase()).toStrictEqual("video")
    expect(video.getAttribute("src")).toStrictEqual("/abcd")
    expect(video.hasAttribute("controls")).toStrictEqual(true)
    expect(getCalled).toStrictEqual(false)
  })

  it("auto-decrypts and renders small encrypted audio via blob URL", async () => {
    const scheme = "AES-GCM"
    const key = await genKey(scheme)
    const fakeAudio = new Uint8Array([0xff, 0xfb, 0x90, 0x44])
    const encryptedBytes = await encrypt(scheme, key, fakeAudio)
    server.use(
      ...mockPaste("abcd", {
        body: encryptedBytes.buffer as ArrayBuffer,
        headers: {
          "X-PB-Encryption-Scheme": "AES-GCM",
          "X-PB-Decrypted-Content-Type": "audio/mpeg",
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "inline; filename*=UTF-8''song.mp3.encrypted",
        },
      }),
    )
    vi.stubGlobal("location", new URL(`https://example.com/d/abcd#${await encodeKey(key)}`))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const audio = await screen.findByLabelText("song.mp3")
    expect(audio.tagName.toLowerCase()).toStrictEqual("audio")
    await waitFor(() => expect(audio.getAttribute("src")).toStrictEqual("blob:mock"))
  })

  it("auto-decrypts and renders a small encrypted image via blob URL", async () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    const scheme = "AES-GCM"
    const key = await genKey(scheme)
    const encryptedBytes = await encrypt(scheme, key, pngHeader)
    server.use(
      ...mockPaste("abcd", {
        body: encryptedBytes.buffer as ArrayBuffer,
        headers: {
          "X-PB-Encryption-Scheme": "AES-GCM",
          "X-PB-Decrypted-Content-Type": "image/png",
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "inline; filename*=UTF-8''photo.png.encrypted",
        },
      }),
    )
    vi.stubGlobal("location", new URL(`https://example.com/d/abcd#${await encodeKey(key)}`))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const img = await screen.findByRole("img")
    await waitFor(() => expect(img.getAttribute("src")).toStrictEqual("blob:mock"))
    expect(img.getAttribute("alt")).toStrictEqual("photo.png")
  })

  it("auto-decrypts and renders a small encrypted text paste", async () => {
    const text = "encrypted hello"
    const scheme = "AES-GCM"
    const key = await genKey(scheme)
    const encryptedBytes = await encrypt(scheme, key, new TextEncoder().encode(text))
    server.use(
      ...mockPaste("abcd", {
        body: encryptedBytes.buffer as ArrayBuffer,
        headers: {
          "X-PB-Encryption-Scheme": "AES-GCM",
          "X-PB-Decrypted-Content-Type": "text/plain;charset=UTF-8",
          "Content-Type": "application/octet-stream",
        },
      }),
    )
    vi.stubGlobal("location", new URL(`https://example.com/d/abcd#${await encodeKey(key)}`))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const article = await screen.findByRole("article")
    expect(article.textContent).toStrictEqual(text)
  })

  it("offers to reload a paste without the cache when the cached one does not decrypt", async () => {
    // the paste was updated under a new key; the browser cache still has the old ciphertext
    const scheme = "AES-GCM"
    const oldKey = await genKey(scheme)
    const newKey = await genKey(scheme)
    const stale = await encrypt(scheme, oldKey, new TextEncoder().encode("old version"))
    const current = await encrypt(scheme, newKey, new TextEncoder().encode("new version"))
    const headers = {
      "X-PB-Encryption-Scheme": "AES-GCM",
      "X-PB-Decrypted-Content-Type": "text/plain;charset=UTF-8",
      "Content-Type": "application/octet-stream",
      "Content-Length": String(current.byteLength),
    }
    const cacheModes: string[] = []
    server.use(
      http.head("/abcd", () => new HttpResponse(null, { headers })),
      http.get("/abcd", ({ request }) => {
        cacheModes.push(request.cache)
        const body = request.cache === "reload" ? current : stale
        return HttpResponse.arrayBuffer(body.buffer as ArrayBuffer, { headers })
      }),
    )
    vi.stubGlobal("location", new URL(`https://example.com/d/abcd#${await encodeKey(newKey)}`))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const reload = await screen.findByRole("button", { name: "Reload without cache" })
    expect(screen.getByText("Decryption failed")).toBeInTheDocument()
    await userEvent.click(reload)

    const article = await screen.findByRole("article")
    expect(article.textContent).toStrictEqual("new version")
    expect(cacheModes).toStrictEqual(["default", "reload"])
  })

  it("shows the paste fullscreen until Escape", async () => {
    server.use(
      ...mockPaste("abcd", {
        body: new TextEncoder().encode("hello world").buffer,
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)
    await screen.findByRole("article")

    await userEvent.click(screen.getByRole("button", { name: "Enter fullscreen" }))
    expect(screen.getByRole("button", { name: "Exit fullscreen" })).toBeInTheDocument()
    expect(document.body.style.overflow).toStrictEqual("hidden")
    expect(screen.getByRole("article")).toBeInTheDocument()

    await userEvent.keyboard("{Escape}")
    expect(screen.queryByRole("button", { name: "Exit fullscreen" })).toBeNull()
    expect(document.body.style.overflow).toStrictEqual("")
  })

  it("shows placeholder with load-anyway for oversized text", async () => {
    const oversized = new Uint8Array(MAX_AUTO_FETCH_BYTES + 1)
    let getCalled = false
    server.use(
      http.head("/abcd", () => {
        return new HttpResponse(null, {
          headers: {
            "Content-Type": "text/plain;charset=UTF-8",
            "Content-Length": String(oversized.byteLength),
          },
        })
      }),
      http.get("/abcd", () => {
        getCalled = true
        return HttpResponse.arrayBuffer(oversized.buffer)
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    expect(await screen.findByText("load anyway")).toBeInTheDocument()
    expect(screen.getByText("Download raw")).toBeInTheDocument()
    expect(getCalled).toStrictEqual(false)
  })

  it("shows filename from Content-Disposition in the title even with a bare URL", async () => {
    const filename = "track.flac"
    server.use(
      http.head("/abcd", () => {
        return new HttpResponse(null, {
          headers: {
            "Content-Type": "audio/flac",
            "Content-Length": "27207192",
            "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(filename)}`,
          },
        })
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const heading = await screen.findByRole("heading")
    expect(heading.textContent).toContain(filename)
  })

  it("hydrates from SSR-injected __PASTE_DATA__ and shows metadata filename in title", async () => {
    const text = "ssr-injected hello"
    const base64 = btoa(text)
    const injected: SerializedPasteData = {
      content: base64,
      name: "abcd",
      isBinary: false,
      guessedEncoding: "UTF-8",
      metadata: {
        lastModifiedAt: "",
        createdAt: "",
        expireAt: "",
        sizeBytes: text.length,
        location: "KV",
        filename: "ssr.txt",
      },
    }
    window.__PASTE_DATA__ = injected
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const article = await screen.findByRole("article")
    expect(article.textContent).toStrictEqual(text)
    const heading = await screen.findByRole("heading")
    expect(heading.textContent).toContain("ssr.txt")
  })

  it("fetches and renders content when user clicks load anyway on oversized text", async () => {
    const oversized = new TextEncoder().encode("a".repeat(MAX_AUTO_FETCH_BYTES + 4))
    server.use(
      ...mockPaste("abcd", {
        body: oversized.buffer,
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const loadAnyway = await screen.findByText("load anyway")
    await userEvent.click(loadAnyway)

    const article = await screen.findByRole("article")
    expect(article.textContent?.length).toBeGreaterThan(MAX_AUTO_FETCH_BYTES)
  })

  it("auto-decrypts and renders small encrypted video via blob URL", async () => {
    const scheme = "AES-GCM"
    const key = await genKey(scheme)
    const fakeVideo = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
    const encryptedBytes = await encrypt(scheme, key, fakeVideo)
    server.use(
      ...mockPaste("abcd", {
        body: encryptedBytes.buffer as ArrayBuffer,
        headers: {
          "X-PB-Encryption-Scheme": "AES-GCM",
          "X-PB-Decrypted-Content-Type": "video/mp4",
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "inline; filename*=UTF-8''clip.mp4.encrypted",
        },
      }),
    )
    vi.stubGlobal("location", new URL(`https://example.com/d/abcd#${await encodeKey(key)}`))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    const video = await screen.findByLabelText("clip.mp4")
    expect(video.tagName.toLowerCase()).toStrictEqual("video")
    await waitFor(() => expect(video.getAttribute("src")).toStrictEqual("blob:mock"))
  })

  it("falls back to placeholder when Content-Length is missing on text", async () => {
    let getCalled = false
    server.use(
      http.head("/abcd", () => {
        // No Content-Length header at all (e.g. chunked response).
        return new HttpResponse(null, {
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
        })
      }),
      http.get("/abcd", () => {
        getCalled = true
        return new HttpResponse(null, { status: 500 })
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    expect(await screen.findByText("load anyway")).toBeInTheDocument()
    expect(getCalled).toStrictEqual(false)
  })

  it("shows placeholder for non-text non-image content", async () => {
    server.use(
      ...mockPaste("abcd", {
        body: new ArrayBuffer(8),
        headers: { "Content-Type": "application/pdf" },
      }),
    )
    vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

    render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

    expect(await screen.findByText(/Not a renderable file/)).toBeInTheDocument()
    expect(screen.getByText("Download raw")).toBeInTheDocument()
  })
  describe("download button", () => {
    const encryptedHeaders = (filename: string, decryptedType: string) => ({
      "X-PB-Encryption-Scheme": "AES-GCM",
      "X-PB-Decrypted-Content-Type": decryptedType,
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `inline; filename*=UTF-8''${filename}.encrypted`,
    })

    it("is a link itself, not one nested in a button", async () => {
      server.use(
        ...mockPaste("abcd", {
          body: new TextEncoder().encode("hello").buffer,
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
        }),
      )
      vi.stubGlobal("location", new URL("https://example.com/d/abcd/hello.txt"))

      render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

      const link = await screen.findByRole("link", { name: "Download" })
      await waitFor(() => expect(link).toHaveAttribute("href", "blob:mock"))
      expect(link).toHaveAttribute("download", "hello.txt")
      expect(link.closest("button")).toBeNull()
      expect(screen.queryByRole("button", { name: "Download" })).toBeNull()
    })

    it("names a decrypted paste after the plaintext", async () => {
      const scheme = "AES-GCM"
      const key = await genKey(scheme)
      const encryptedBytes = await encrypt(scheme, key, new TextEncoder().encode("secret"))
      server.use(
        ...mockPaste("abcd", {
          body: encryptedBytes.buffer as ArrayBuffer,
          headers: encryptedHeaders("secret.txt", "text/plain;charset=UTF-8"),
        }),
      )
      vi.stubGlobal("location", new URL(`https://example.com/d/abcd#${await encodeKey(key)}`))

      render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

      await screen.findByRole("article")
      expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute("download", "secret.txt")
    })

    it("keeps the .encrypted suffix on a paste fetched without the key", async () => {
      const scheme = "AES-GCM"
      const key = await genKey(scheme)
      const encryptedBytes = await encrypt(scheme, key, new TextEncoder().encode("secret"))
      server.use(
        ...mockPaste("abcd", {
          body: encryptedBytes.buffer as ArrayBuffer,
          headers: encryptedHeaders("secret.txt", "text/plain;charset=UTF-8"),
        }),
      )
      vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

      render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

      const link = await screen.findByRole("link", { name: "Download" })
      await waitFor(() => expect(link).toHaveAttribute("href", "blob:mock"))
      expect(link).toHaveAttribute("download", "secret.txt.encrypted")
    })

    it("keeps the .encrypted suffix on an encrypted paste too large to fetch, without the key", async () => {
      server.use(
        ...mockPaste("abcd", {
          body: new ArrayBuffer(MAX_AUTO_FETCH_BYTES + 1),
          headers: encryptedHeaders("archive.zip", "application/zip"),
        }),
      )
      vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

      render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

      expect(await screen.findByText("load anyway")).toBeInTheDocument()
      const link = screen.getByRole("link", { name: "Download" })
      expect(link).toHaveAttribute("href", "/abcd")
      expect(link).toHaveAttribute("download", "archive.zip.encrypted")
      expect(screen.getByText("Download raw")).toBeInTheDocument()
      expect(screen.getByRole("heading").textContent).toContain("(Encrypted)")
    })

    // Captures what the page hands the browser to save
    function spySaves() {
      const saves: { name: string; blob: Blob }[] = []
      const blobs = new Map<string, Blob>()
      vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
        const url = `blob:save-${blobs.size}`
        blobs.set(url, blob as Blob)
        return url
      })
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
        saves.push({ name: this.download, blob: blobs.get(this.getAttribute("href")!)! })
      })
      return saves
    }

    it.each(["header button", "placeholder link"])(
      "decrypts an encrypted paste too large to fetch when downloaded from the %s",
      async (via) => {
        const saves = spySaves()
        const scheme = "AES-GCM"
        const key = await genKey(scheme)
        const plaintext = new Uint8Array(MAX_AUTO_FETCH_BYTES + 1).fill(7)
        const encryptedBytes = await encrypt(scheme, key, plaintext)
        server.use(
          ...mockPaste("abcd", {
            body: encryptedBytes.buffer as ArrayBuffer,
            headers: encryptedHeaders("archive.zip", "application/zip"),
          }),
        )
        vi.stubGlobal("location", new URL(`https://example.com/d/abcd#${await encodeKey(key)}`))

        render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

        expect(await screen.findByText("load anyway")).toBeInTheDocument()
        expect(screen.queryByText("Download raw")).toBeNull()
        expect(screen.queryByRole("link", { name: "Download" })).toBeNull()
        await userEvent.click(
          via === "header button"
            ? screen.getByRole("button", { name: "Download" })
            : screen.getByRole("button", { name: "Download decrypted" }),
        )

        await waitFor(() => expect(saves).toHaveLength(1))
        expect(saves[0].name).toStrictEqual("archive.zip")
        expect(saves[0].blob.type).toStrictEqual("application/zip")
        expect(new Uint8Array(await saves[0].blob.arrayBuffer())).toStrictEqual(plaintext)
        // the paste is saved, not shown
        expect(screen.getByText("load anyway")).toBeInTheDocument()
      },
    )

    it("offers to download again without the cache when the cached paste does not decrypt", async () => {
      const saves = spySaves()
      const scheme = "AES-GCM"
      const oldKey = await genKey(scheme)
      const newKey = await genKey(scheme)
      const big = (fill: number) => new Uint8Array(MAX_AUTO_FETCH_BYTES + 1).fill(fill)
      const stale = await encrypt(scheme, oldKey, big(1))
      const current = await encrypt(scheme, newKey, big(2))
      const headers = {
        ...encryptedHeaders("archive.zip", "application/zip"),
        "Content-Length": String(current.byteLength),
      }
      const cacheModes: string[] = []
      server.use(
        http.head("/abcd", () => new HttpResponse(null, { headers })),
        http.get("/abcd", ({ request }) => {
          cacheModes.push(request.cache)
          const body = request.cache === "reload" ? current : stale
          return HttpResponse.arrayBuffer(body.buffer as ArrayBuffer, { headers })
        }),
      )
      vi.stubGlobal("location", new URL(`https://example.com/d/abcd#${await encodeKey(newKey)}`))

      render(<DisplayPaste config={__WRANGLER_CONFIG__} />)

      await userEvent.click(await screen.findByRole("button", { name: "Download decrypted" }))
      const reload = await screen.findByRole("button", { name: "Reload without cache" })
      expect(saves).toHaveLength(0)
      await userEvent.click(reload)

      await waitFor(() => expect(saves).toHaveLength(1))
      expect(new Uint8Array(await saves[0].blob.arrayBuffer())).toStrictEqual(big(2))
      expect(cacheModes).toStrictEqual(["default", "reload"])
    })

    it("is disabled in the server-rendered page, before the blob URL exists", () => {
      const html = renderToString(
        <DisplayPasteView
          pasteFile={new File(["hello"], "hello.txt")}
          pasteContentBuffer={new TextEncoder().encode("hello")}
          isFileBinary={false}
          guessedEncoding="UTF-8"
          isDecrypted="not encrypted"
          forceShowBinary={false}
          setForceShowBinary={vi.fn()}
          isLoading={false}
          name="abcd"
          config={__WRANGLER_CONFIG__}
        />,
      )
      const { container } = render(<div dangerouslySetInnerHTML={{ __html: html }} />)
      expect(screen.getByRole("button", { name: "Download" })).toBeDisabled()
      expect(container.querySelector("a[download]")).toBeNull()
    })
  })

  describe("a slow paste", () => {
    // Serves `body` in two halves, the second only once `release` is called
    function mockSlowPaste(body: Uint8Array, headers: Record<string, string>) {
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      const half = Math.floor(body.byteLength / 2)
      const allHeaders = { ...headers, "Content-Length": String(body.byteLength) }
      server.use(
        http.head("/abcd", () => new HttpResponse(null, { headers: allHeaders })),
        http.get("/abcd", () => {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(body.slice(0, half))
              await released
              controller.enqueue(body.slice(half))
              controller.close()
            },
          })
          return new HttpResponse(stream, { headers: allHeaders })
        }),
      )
      return { release, expectedPercent: String(Math.floor((half / body.byteLength) * 100)) }
    }

    const text = "a".repeat(MAX_AUTO_FETCH_BYTES + 1)

    it("shows how much of it has arrived while loading it", async () => {
      const { release, expectedPercent } = mockSlowPaste(new TextEncoder().encode(text), {
        "Content-Type": "text/plain;charset=UTF-8",
      })
      vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

      render(<DisplayPaste config={__WRANGLER_CONFIG__} />)
      await userEvent.click(await screen.findByText("load anyway"))

      const bar = await screen.findByRole("progressbar")
      await waitFor(() => expect(bar).toHaveAttribute("aria-valuenow", expectedPercent))
      expect(screen.getByText(/Downloading… 128\.00 KB \/ 256\.00 KB \(49%\)/)).toBeInTheDocument()

      release()
      const article = await screen.findByRole("article")
      expect(article.textContent).toStrictEqual(text)
      expect(screen.queryByRole("progressbar")).toBeNull()
    })

    it("goes back to the placeholder when loading it is cancelled", async () => {
      const { release } = mockSlowPaste(new TextEncoder().encode(text), {
        "Content-Type": "text/plain;charset=UTF-8",
      })
      vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

      render(<DisplayPaste config={__WRANGLER_CONFIG__} />)
      await userEvent.click(await screen.findByText("load anyway"))
      await screen.findByRole("progressbar")
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }))

      expect(await screen.findByText("load anyway")).toBeInTheDocument()
      expect(screen.queryByRole("progressbar")).toBeNull()
      expect(screen.queryByRole("dialog")).toBeNull()
      release()
      // the rest of the paste arriving changes nothing
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(screen.queryByRole("article")).toBeNull()
    })

    it("keeps the placeholder when loading it fails", async () => {
      server.use(
        http.head(
          "/abcd",
          () =>
            new HttpResponse(null, {
              headers: { "Content-Type": "text/plain", "Content-Length": String(MAX_AUTO_FETCH_BYTES + 1) },
            }),
        ),
        http.get("/abcd", () => new HttpResponse("storage is down", { status: 500 })),
      )
      vi.stubGlobal("location", new URL("https://example.com/d/abcd"))

      render(<DisplayPaste config={__WRANGLER_CONFIG__} />)
      await userEvent.click(await screen.findByText("load anyway"))

      expect(await screen.findByText(/storage is down/)).toBeInTheDocument()
      expect(screen.getByText("load anyway")).toBeInTheDocument()
      expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute("href", "/abcd")
    })

    it("shows progress while downloading it decrypted, which can be cancelled", async () => {
      const saves: string[] = []
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
        saves.push(this.download)
      })
      const scheme = "AES-GCM"
      const key = await genKey(scheme)
      const encryptedBytes = await encrypt(scheme, key, new TextEncoder().encode(text))
      const { release, expectedPercent } = mockSlowPaste(encryptedBytes, {
        "X-PB-Encryption-Scheme": "AES-GCM",
        "X-PB-Decrypted-Content-Type": "text/plain;charset=UTF-8",
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "inline; filename*=UTF-8''big.txt.encrypted",
      })
      vi.stubGlobal("location", new URL(`https://example.com/d/abcd#${await encodeKey(key)}`))

      render(<DisplayPaste config={__WRANGLER_CONFIG__} />)
      await userEvent.click(await screen.findByRole("button", { name: "Download decrypted" }))

      const bar = await screen.findByRole("progressbar")
      await waitFor(() => expect(bar).toHaveAttribute("aria-valuenow", expectedPercent))
      expect(screen.getByRole("button", { name: "Download" })).toBeDisabled()
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }))

      expect(await screen.findByRole("button", { name: "Download decrypted" })).toBeInTheDocument()
      expect(screen.queryByRole("progressbar")).toBeNull()
      expect(screen.getByRole("button", { name: "Download" })).toBeEnabled()
      release()
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(saves).toStrictEqual([])
    })
  })
})
