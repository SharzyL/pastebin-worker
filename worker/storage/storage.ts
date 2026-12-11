import { gunzipSync, gzipSync } from "node:zlib"
import { dateToUnix, workerAssert, WorkerError } from "../common.js"
import { parseSize } from "../../shared/parsers.js"
import type { MetaResponse, PasteLocation } from "../../shared/interfaces.js"

// since CF does not allow expiration shorter than 60s, extend the expiration to 70s
const PASTE_EXPIRE_SPECIFIED_MIN = 70

export type CompressionAlgorithm = "gzip"

// gzip level 1: on text pastes it keeps most of the saving of the default
// level 6 for about a seventh of the CPU time, which Workers also bill for
const GZIP_LEVEL = 1
// below this, the gzip header and trailer eat most of the saving
const COMPRESS_MIN_BYTES = 256
// above this, one request would spend too much CPU time and memory on it
const COMPRESS_MAX_BYTES = 32 * 1024 * 1024
// content is kept compressed only when it shrinks to at most this fraction
const COMPRESS_MAX_RATIO = 0.9
// a large paste is first tried on a prefix of this size, so that
// incompressible content such as media or archives costs little CPU time
const COMPRESS_PROBE_BYTES = 64 * 1024

// TODO: allow admin to upload permanent paste
// TODO: add filename length check
export interface PasteMetadata {
  schemaVersion: 1
  location: PasteLocation // new field on V1
  passwd: string

  lastModifiedAtUnix: number
  createdAtUnix: number
  willExpireAtUnix: number

  accessCounter: number // a counter representing how frequent it is accessed, to administration usage
  sizeBytes: number
  filename?: string
  highlightLanguage?: string
  encryptionScheme?: string
  compressedBy?: CompressionAlgorithm // absent if stored as is
  storedBytes?: number // size of the stored content, set only if compressed
}

interface PasteMetadataInStorage {
  schemaVersion: number
  location?: PasteLocation
  passwd: string

  lastModifiedAtUnix: number
  createdAtUnix: number
  willExpireAtUnix: number

  accessCounter?: number
  sizeBytes?: number
  filename?: string
  highlightLanguage?: string
  encryptionScheme?: string
  compressedBy?: CompressionAlgorithm
  storedBytes?: number
}

export function metaResponseFromMetadata(metadata: PasteMetadata): MetaResponse {
  return {
    lastModifiedAt: new Date(metadata.lastModifiedAtUnix * 1000).toISOString(),
    createdAt: new Date(metadata.createdAtUnix * 1000).toISOString(),
    expireAt: new Date(metadata.willExpireAtUnix * 1000).toISOString(),
    sizeBytes: metadata.sizeBytes,
    location: metadata.location,
    filename: metadata.filename,
    highlightLanguage: metadata.highlightLanguage,
    encryptionScheme: metadata.encryptionScheme,
    compressedBy: metadata.compressedBy,
    storedBytes: metadata.storedBytes,
  }
}

function migratePasteMetadata(original: PasteMetadataInStorage): PasteMetadata {
  return {
    schemaVersion: 1,
    location: original.location || "KV",
    passwd: original.passwd,

    lastModifiedAtUnix: original.lastModifiedAtUnix,
    createdAtUnix: original.createdAtUnix,
    willExpireAtUnix: original.willExpireAtUnix,

    accessCounter: original.accessCounter || 0,
    sizeBytes: original.sizeBytes || 0,
    filename: original.filename,
    highlightLanguage: original.highlightLanguage,
    encryptionScheme: original.encryptionScheme,
    compressedBy: original.compressedBy,
    storedBytes: original.storedBytes,
  }
}

export interface PasteWithMetadata {
  paste: ArrayBuffer | ReadableStream
  metadata: PasteMetadata
  httpEtag?: string
  // set if `paste` is still compressed, which happens only if the caller accepts it
  contentEncoding?: CompressionAlgorithm
}

export interface GetPasteOptions {
  // the caller can send gzip-compressed content as is, with `Content-Encoding: gzip`
  acceptGzip?: boolean
}

// Decompress the stored content unless the caller takes it compressed.
function decodeStored(
  stored: ArrayBuffer | ReadableStream,
  metadata: PasteMetadata,
  httpEtag: string | undefined,
  options: GetPasteOptions,
): PasteWithMetadata {
  if (metadata.compressedBy === undefined) {
    return { paste: stored, metadata, httpEtag }
  }
  if (options.acceptGzip) {
    return { paste: stored, metadata, httpEtag, contentEncoding: metadata.compressedBy }
  }
  const paste =
    stored instanceof ArrayBuffer
      ? new Uint8Array(gunzipSync(new Uint8Array(stored))).buffer
      : stored.pipeThrough(new DecompressionStream("gzip"))
  // the ETag of R2 is that of the compressed bytes: the decompressed
  // representation needs a different one
  return { paste, metadata, httpEtag: httpEtag?.replace(/"$/, '-identity"') }
}

interface StoredContent {
  content: ArrayBuffer | ArrayBufferView | ReadableStream
  storedBytes: number
  compressedBy?: CompressionAlgorithm
}

// Compress the content when the deployment enables it and it pays off.
function compressForStorage(env: Env, content: ArrayBuffer | ReadableStream, options: WriteOptions): StoredContent {
  const asIs: StoredContent = { content, storedBytes: options.contentLength }
  if (
    !env.COMPRESS_PASTE ||
    options.isMPUComplete || // the content is already in R2
    options.encryptionScheme !== undefined || // ciphertext does not compress
    !(content instanceof ArrayBuffer) ||
    content.byteLength < COMPRESS_MIN_BYTES ||
    content.byteLength > COMPRESS_MAX_BYTES
  ) {
    return asIs
  }
  const bytes = new Uint8Array(content)
  if (bytes.byteLength > 2 * COMPRESS_PROBE_BYTES) {
    const probe = gzipSync(bytes.subarray(0, COMPRESS_PROBE_BYTES), { level: GZIP_LEVEL })
    if (probe.byteLength > COMPRESS_PROBE_BYTES * COMPRESS_MAX_RATIO) {
      return asIs
    }
  }
  const compressed = gzipSync(bytes, { level: GZIP_LEVEL })
  if (compressed.byteLength > bytes.byteLength * COMPRESS_MAX_RATIO) {
    return asIs
  }
  return { content: compressed, storedBytes: compressed.byteLength, compressedBy: "gzip" }
}

async function updateAccessCounter(env: Env, short: string, value: ArrayBuffer, metadata: PasteMetadata) {
  // update counter with probability 1%
  if (Math.random() < 0.01) {
    metadata.accessCounter += 1
    try {
      await env.PB.put(short, value, {
        metadata: metadata,
        expiration: metadata.willExpireAtUnix,
      })
    } catch (e) {
      // ignore rate limit message
      if (!(e as Error).message.includes("KV PUT failed: 429 Too Many Requests")) {
        throw e
      }
    }
  }
}

export async function getPaste(
  env: Env,
  short: string,
  ctx: ExecutionContext,
  options: GetPasteOptions = {},
): Promise<PasteWithMetadata | null> {
  const item = await env.PB.getWithMetadata<PasteMetadataInStorage>(short, {
    type: "arrayBuffer",
  })

  if (item.value === null) {
    return null
  } else {
    workerAssert(item.metadata != null, `paste of name '${short}' has no metadata`)
    const metadata = migratePasteMetadata(item.metadata)
    const expired = metadata.willExpireAtUnix < new Date().getTime() / 1000

    ctx.waitUntil(
      (async () => {
        if (expired) {
          await deletePaste(env, short, metadata)
          return null
        }
        await updateAccessCounter(env, short, item.value!, metadata)
      })(),
    )

    if (expired) {
      return null
    }

    if (metadata.location === "R2") {
      const object = await env.R2.get(short)
      if (object === null) {
        return null
      }
      return decodeStored(object.body, metadata, object.httpEtag, options)
    } else {
      return decodeStored(item.value, metadata, undefined, options)
    }
  }
}

// we separate usage of getPasteMetadata and getPaste to make access metric more reliable
export async function getPasteMetadata(env: Env, short: string): Promise<PasteMetadata | null> {
  const item = await env.PB.getWithMetadata<PasteMetadataInStorage>(short, {
    type: "stream",
  })

  if (item.value === null) {
    return null
  } else if (item.metadata === null) {
    throw new WorkerError(500, `paste of name '${short}' has no metadata`)
  } else {
    if (item.metadata.willExpireAtUnix < new Date().getTime() / 1000) {
      return null
    }
    return migratePasteMetadata(item.metadata)
  }
}

interface WriteOptions {
  now: Date
  contentLength: number
  expirationSeconds: number
  passwd: string
  filename?: string
  highlightLanguage?: string
  encryptionScheme?: string
  isMPUComplete: boolean
}

export async function updatePaste(
  env: Env,
  pasteName: string,
  content: ArrayBuffer | ReadableStream,
  originalMetadata: PasteMetadata,
  options: WriteOptions,
): Promise<PasteMetadata> {
  const expirationUnix = dateToUnix(options.now) + options.expirationSeconds
  const expirationUnixSpecified =
    dateToUnix(options.now) + Math.max(options.expirationSeconds, PASTE_EXPIRE_SPECIFIED_MIN)

  const stored = compressForStorage(env, content, options)

  // if the paste is previous on R2, we keep it on R2 to avoid losing reference to it
  const newLocation =
    originalMetadata.location === "R2" || options.isMPUComplete || stored.storedBytes > parseSize(env.R2_THRESHOLD)!
      ? "R2"
      : "KV"

  if (newLocation === "R2" && !options.isMPUComplete) {
    await env.R2.put(pasteName, stored.content, {
      customMetadata: { willExpireAtUnix: String(expirationUnix) },
    })
  }

  const metadata: PasteMetadata = {
    schemaVersion: 1,
    location: newLocation,
    filename: options.filename,
    highlightLanguage: options.highlightLanguage,
    passwd: options.passwd,

    lastModifiedAtUnix: dateToUnix(options.now),
    createdAtUnix: originalMetadata.createdAtUnix,
    willExpireAtUnix: expirationUnix,
    accessCounter: originalMetadata.accessCounter,
    sizeBytes: options.contentLength,
    encryptionScheme: options.encryptionScheme,
    compressedBy: stored.compressedBy,
    storedBytes: stored.compressedBy ? stored.storedBytes : undefined,
  }

  await env.PB.put(pasteName, newLocation === "R2" ? "" : stored.content, {
    metadata: metadata,
    expiration: expirationUnixSpecified,
  })

  return metadata
}

export async function createPaste(
  env: Env,
  pasteName: string,
  content: ArrayBuffer | ReadableStream,
  options: WriteOptions,
): Promise<PasteMetadata> {
  const expirationUnix = dateToUnix(options.now) + options.expirationSeconds

  const expirationUnixSpecified =
    dateToUnix(options.now) + Math.max(options.expirationSeconds, PASTE_EXPIRE_SPECIFIED_MIN)

  const stored = compressForStorage(env, content, options)

  const location = options.isMPUComplete || stored.storedBytes > parseSize(env.R2_THRESHOLD)! ? "R2" : "KV"
  if (location === "R2" && !options.isMPUComplete) {
    await env.R2.put(pasteName, stored.content, {
      customMetadata: { willExpireAtUnix: String(expirationUnix) },
    })
  }

  const metadata: PasteMetadata = {
    schemaVersion: 1,
    location: location,
    filename: options.filename,
    highlightLanguage: options.highlightLanguage,
    passwd: options.passwd,

    lastModifiedAtUnix: dateToUnix(options.now),
    createdAtUnix: dateToUnix(options.now),
    willExpireAtUnix: expirationUnix,
    accessCounter: 0,
    sizeBytes: options.contentLength,
    encryptionScheme: options.encryptionScheme,
    compressedBy: stored.compressedBy,
    storedBytes: stored.compressedBy ? stored.storedBytes : undefined,
  }

  await env.PB.put(pasteName, location === "R2" ? "" : stored.content, {
    metadata: metadata,
    expiration: expirationUnixSpecified,
  })

  return metadata
}

export async function pasteNameAvailable(env: Env, pasteName: string): Promise<boolean> {
  const item = await env.PB.getWithMetadata<PasteMetadata>(pasteName)
  if (item.value == null) {
    return true
  } else if (item.metadata === null) {
    throw new WorkerError(500, `paste of name '${pasteName}' has no metadata`)
  } else {
    return item.metadata.willExpireAtUnix < new Date().getTime() / 1000
  }
}

export async function deletePaste(env: Env, pasteName: string, originalMetadata: PasteMetadata): Promise<void> {
  if (originalMetadata.location === "R2") {
    await env.R2.delete(pasteName)
  }
  await env.PB.delete(pasteName)
}

export async function cleanExpiredInR2(env: Env, controller: ScheduledController) {
  const nowUnix = controller.scheduledTime / 1000

  // phase 1: collect all expired keys
  const toDelete: string[] = []

  let cursor: string | undefined
  while (true) {
    const listed = await env.R2.list({ cursor, limit: 1000, include: ["customMetadata"] })

    // separate objects with and without custom metadata
    const needKvLookup: R2Object[] = []
    for (const obj of listed.objects) {
      const expStr = obj.customMetadata?.willExpireAtUnix
      if (expStr) {
        if (Number(expStr) < nowUnix) {
          toDelete.push(obj.key)
        }
      } else {
        needKvLookup.push(obj)
      }
    }

    // batch KV lookups for legacy/MPU objects without custom metadata
    const kvResults = await Promise.all(needKvLookup.map((obj) => getPasteMetadata(env, obj.key)))
    for (let i = 0; i < needKvLookup.length; i++) {
      const kvMeta = kvResults[i]
      if (kvMeta === null || kvMeta.willExpireAtUnix < nowUnix) {
        toDelete.push(needKvLookup[i].key)
      }
    }

    if (listed.truncated) {
      cursor = listed.cursor
    } else {
      break
    }
  }

  // phase 2: batch delete in chunks of 1000
  let numCleaned = 0
  for (let i = 0; i < toDelete.length; i += 1000) {
    const batch = toDelete.slice(i, i + 1000)
    await env.R2.delete(batch)
    numCleaned += batch.length
  }

  console.log(`${numCleaned} R2 objects cleaned`)
}
