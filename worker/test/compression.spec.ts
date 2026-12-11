import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createExecutionContext, env } from "cloudflare:test"
import { gunzipSync } from "node:zlib"
import { addRole, BASE_URL, genRandomBlob, upload, workerFetch } from "./testUtils.js"
import { parseSize } from "../../shared/parsers.js"
import { acceptsGzip } from "../handlers/handleRead.js"
import type { PasteMetadata } from "../storage/storage.js"
import type { MetaResponse } from "../../shared/interfaces.js"

const mutableEnv = env as { COMPRESS_PASTE: boolean }
const originalCompressPaste = mutableEnv.COMPRESS_PASTE

function withCompression(enabled: boolean) {
  beforeEach(() => {
    mutableEnv.COMPRESS_PASTE = enabled
  })
  afterEach(() => {
    mutableEnv.COMPRESS_PASTE = originalCompressPaste
  })
}

// Numeric CSV, like a typical log or data dump: compressible, but not trivially
function genCsv(len: number): string {
  const lines: string[] = []
  let size = 0
  for (let i = 0; size < len; i++) {
    const line = `${i},${Math.floor(Math.random() * 100000)},${Math.floor(Math.random() * 1e8)}\n`
    lines.push(line)
    size += line.length
  }
  return lines.join("").slice(0, len)
}

function nameOf(url: string): string {
  return url.slice(BASE_URL.length + 1)
}

async function kvMetadata(name: string): Promise<PasteMetadata> {
  const item = await env.PB.getWithMetadata<PasteMetadata>(name)
  return item.metadata!
}

function isGzip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x1f && bytes[1] === 0x8b
}

function get(url: string, acceptEncoding?: string): Request {
  return new Request(url, { headers: acceptEncoding ? { "Accept-Encoding": acceptEncoding } : {} })
}

const threshold = parseSize(env.R2_THRESHOLD)!

describe("compression disabled", () => {
  withCompression(false)

  it("stores the content as is", async () => {
    const ctx = createExecutionContext()
    const content = genCsv(threshold / 2)
    const name = nameOf((await upload(ctx, { c: new Blob([content]) })).url)

    const meta = await kvMetadata(name)
    expect(meta.compressedBy).toBeUndefined()
    expect(meta.storedBytes).toBeUndefined()
    const stored = await env.PB.get(name, "text")
    expect(stored).toStrictEqual(content)
    const metaResp = JSON.parse(await (await workerFetch(ctx, `${BASE_URL}/m/${name}`)).text()) as object
    expect(metaResp).not.toHaveProperty("compressedBy")
    expect(metaResp).not.toHaveProperty("storedBytes")

    const resp = await workerFetch(ctx, get(`${BASE_URL}/${name}`, "gzip"))
    expect(resp.headers.get("Content-Encoding")).toBeNull()
    expect(resp.headers.get("Vary")).toBeNull()
    expect(await resp.text()).toStrictEqual(content)
  })
})

describe("compression enabled", () => {
  withCompression(true)

  it("compresses into KV what is over the threshold only before compression", async () => {
    const ctx = createExecutionContext()
    const content = genCsv(threshold * 1.5)
    const resp = await upload(ctx, { c: new Blob([content]) })
    const name = nameOf(resp.url)
    expect(resp.sizeBytes).toStrictEqual(content.length)
    expect(resp.location).toStrictEqual("KV")

    const meta = await kvMetadata(name)
    expect(meta.compressedBy).toStrictEqual("gzip")
    expect(meta.sizeBytes).toStrictEqual(content.length)
    expect(meta.storedBytes).toBeLessThan(threshold)
    const stored = new Uint8Array((await env.PB.get(name, "arrayBuffer"))!)
    expect(isGzip(stored)).toStrictEqual(true)
    expect(stored.byteLength).toStrictEqual(meta.storedBytes)

    // a client without gzip gets the decompressed content
    const plain = await workerFetch(ctx, get(resp.url))
    expect(plain.status).toStrictEqual(200)
    expect(plain.headers.get("Content-Encoding")).toBeNull()
    expect(plain.headers.get("Vary")).toStrictEqual("Accept-Encoding")
    expect(await plain.text()).toStrictEqual(content)

    // a client with gzip gets the stored bytes as they are
    const gz = await workerFetch(ctx, get(resp.url, "gzip, deflate, br"))
    expect(gz.headers.get("Content-Encoding")).toStrictEqual("gzip")
    expect(gz.headers.get("Vary")).toStrictEqual("Accept-Encoding")
    const body = new Uint8Array(await gz.arrayBuffer())
    expect(body).toStrictEqual(stored)
    expect(gunzipSync(body).toString()).toStrictEqual(content)

    // the size reported is that of the paste, along with how it is stored
    expect(resp.compressedBy).toStrictEqual("gzip")
    expect(resp.storedBytes).toStrictEqual(meta.storedBytes)
    const meta2 = JSON.parse(await (await workerFetch(ctx, addRole(resp.url, "m"))).text()) as MetaResponse
    expect(meta2.sizeBytes).toStrictEqual(content.length)
    expect(meta2.compressedBy).toStrictEqual("gzip")
    expect(meta2.storedBytes).toStrictEqual(meta.storedBytes)
    const head = await workerFetch(
      ctx,
      new Request(resp.url, { method: "HEAD", headers: { "Accept-Encoding": "gzip" } }),
    )
    expect(head.headers.get("Content-Length")).toStrictEqual(content.length.toString())
  })

  it("decompresses for the pages built from the paste", async () => {
    const ctx = createExecutionContext()
    const content = "# Title\n\n" + genCsv(4096)
    const url = (await upload(ctx, { c: new Blob([content]) })).url
    expect((await kvMetadata(nameOf(url))).compressedBy).toStrictEqual("gzip")

    for (const role of ["a", "d"]) {
      const resp = await workerFetch(ctx, get(addRole(url, role), "gzip"))
      expect(resp.status).toStrictEqual(200)
      expect(resp.headers.get("Content-Encoding")).toBeNull()
      const page = await resp.text()
      expect(page).toContain("Title")
      expect(page).toContain(content.split("\n")[5])
    }
  })

  it("compresses into R2 what stays over the threshold", async () => {
    const ctx = createExecutionContext()
    const content = genCsv(threshold * 20)
    const resp = await upload(ctx, { c: new Blob([content]) })
    const name = nameOf(resp.url)
    expect(resp.location).toStrictEqual("R2")

    const meta = await kvMetadata(name)
    expect(meta.compressedBy).toStrictEqual("gzip")
    const object = (await env.R2.get(name))!
    const stored = new Uint8Array(await object.arrayBuffer())
    expect(isGzip(stored)).toStrictEqual(true)
    expect(stored.byteLength).toStrictEqual(meta.storedBytes)
    expect(stored.byteLength).toBeLessThan(content.length * 0.9)

    const plain = await workerFetch(ctx, get(resp.url))
    expect(plain.headers.get("Content-Encoding")).toBeNull()
    expect(await plain.text()).toStrictEqual(content)

    const gz = await workerFetch(ctx, get(resp.url, "gzip"))
    expect(gz.headers.get("Content-Encoding")).toStrictEqual("gzip")
    expect(gunzipSync(new Uint8Array(await gz.arrayBuffer())).toString()).toStrictEqual(content)

    // the two representations do not share an ETag
    expect(gz.headers.get("etag")).toStrictEqual(object.httpEtag)
    expect(plain.headers.get("etag")).not.toStrictEqual(object.httpEtag)
  })

  it("stores incompressible content as is", async () => {
    const ctx = createExecutionContext()
    // large enough to go through the probe on a prefix
    for (const size of [threshold / 2, threshold * 10]) {
      const blob = genRandomBlob(size)
      const name = nameOf((await upload(ctx, { c: blob })).url)
      const meta = await kvMetadata(name)
      expect(meta.compressedBy).toBeUndefined()
      expect(meta.storedBytes).toBeUndefined()

      const resp = await workerFetch(ctx, get(`${BASE_URL}/${name}`, "gzip"))
      expect(resp.headers.get("Content-Encoding")).toBeNull()
      expect(new Uint8Array(await resp.arrayBuffer())).toStrictEqual(new Uint8Array(await blob.arrayBuffer()))
    }
  })

  it("stores small and encrypted pastes as is", async () => {
    const ctx = createExecutionContext()
    const small = nameOf((await upload(ctx, { c: new Blob(["hello"]) })).url)
    expect((await kvMetadata(small)).compressedBy).toBeUndefined()

    const encrypted = nameOf((await upload(ctx, { c: new Blob([genCsv(4096)]), "encryption-scheme": "AES-GCM" })).url)
    expect((await kvMetadata(encrypted)).compressedBy).toBeUndefined()
  })

  it("updates the compression of a paste on PUT", async () => {
    const ctx = createExecutionContext()
    const content = genCsv(4096)
    const created = await upload(ctx, { c: new Blob([content]) })
    const name = nameOf(created.url)
    expect((await kvMetadata(name)).compressedBy).toStrictEqual("gzip")

    const blob = genRandomBlob(4096)
    await upload(ctx, { c: blob }, { method: "PUT", url: created.manageUrl })
    const meta = await kvMetadata(name)
    expect(meta.compressedBy).toBeUndefined()
    expect(meta.storedBytes).toBeUndefined()
    const resp = await workerFetch(ctx, get(created.url, "gzip"))
    expect(resp.headers.get("Content-Encoding")).toBeNull()
    expect(new Uint8Array(await resp.arrayBuffer())).toStrictEqual(new Uint8Array(await blob.arrayBuffer()))

    // and back
    await upload(ctx, { c: new Blob([content]) }, { method: "PUT", url: created.manageUrl })
    expect((await kvMetadata(name)).compressedBy).toStrictEqual("gzip")
    expect(await (await workerFetch(ctx, get(created.url))).text()).toStrictEqual(content)
  })

  it("serves pastes stored before compression was turned on", async () => {
    const ctx = createExecutionContext()
    mutableEnv.COMPRESS_PASTE = false
    const content = genCsv(4096)
    const url = (await upload(ctx, { c: new Blob([content]) })).url
    mutableEnv.COMPRESS_PASTE = true

    const resp = await workerFetch(ctx, get(url, "gzip"))
    expect(resp.headers.get("Content-Encoding")).toBeNull()
    expect(await resp.text()).toStrictEqual(content)
  })
})

describe("acceptsGzip", () => {
  const cases: [string | null, boolean][] = [
    [null, false],
    ["", false],
    ["identity", false],
    ["gzip", true],
    ["gzip, deflate, br, zstd", true],
    ["br;q=1.0, GZIP;q=0.5", true],
    ["gzip;q=0", false],
    ["*", true],
    ["*;q=0", false],
    ["*, gzip;q=0", false],
    ["br, *;q=0.1", true],
  ]
  for (const [header, expected] of cases) {
    it(`${JSON.stringify(header)} -> ${expected}`, () => {
      const req = new Request(BASE_URL, { headers: header === null ? {} : { "Accept-Encoding": header } })
      expect(acceptsGzip(req)).toStrictEqual(expected)
    })
  }

  it("prefers the header of the client over the one rewritten by Cloudflare", () => {
    const rewritten = { "Accept-Encoding": "br, gzip" }
    expect(acceptsGzip(new Request(BASE_URL, { headers: rewritten, cf: { clientAcceptEncoding: "" } }))).toBe(false)
    expect(acceptsGzip(new Request(BASE_URL, { headers: rewritten, cf: { clientAcceptEncoding: "br" } }))).toBe(false)
    expect(acceptsGzip(new Request(BASE_URL, { headers: rewritten, cf: { clientAcceptEncoding: "gzip" } }))).toBe(true)
    expect(acceptsGzip(new Request(BASE_URL, { headers: rewritten }))).toBe(true)
  })
})
