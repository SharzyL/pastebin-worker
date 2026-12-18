import { useCallback, useEffect, useRef, useState } from "react"
import { useErrorModal } from "../components/ErrorModal.js"
import type { TransferProgress } from "./DisplayPasteView.js"
import { DisplayPasteView } from "./DisplayPasteView.js"
import { parseFilenameFromContentDisposition, parsePath } from "../../shared/parsers.js"
import { MAX_AUTO_FETCH_BYTES } from "../../shared/constants.js"
import { detectUtf8 } from "../../shared/encoding.js"
import type { EncryptionScheme } from "../utils/encryption.js"
import { decodeKey, decrypt } from "../utils/encryption.js"
import { fetchPaste, readBody, RELOAD_WITHOUT_CACHE } from "../utils/fetchPaste.js"
import { saveFile } from "../utils/saveFile.js"

import "../style.css"
import "../styles/highlight-theme-light.css"
import "../styles/highlight-theme-dark.css"

interface LoadedPaste {
  bytes: Uint8Array
  // plaintext unless "encrypted", when the URL has no key
  encryption: "not encrypted" | "encrypted" | "decrypted"
  filename: string
  // from Content-Disposition, without the suffix added to an encrypted one
  filenameFromDisp?: string
  lang?: string
  mime: string
}

export function DisplayPaste({ config }: { config: Env }) {
  const [pasteFile, setPasteFile] = useState<File | undefined>(undefined)
  const [pasteContentBuffer, setPasteContentBuffer] = useState<Uint8Array | undefined>(undefined)
  const [pasteLang, setPasteLang] = useState<string | undefined>(undefined)
  const [isFileBinary, setFileBinary] = useState(false)
  const [guessedEncoding, setGuessedEncoding] = useState<string | null>(null)
  const [isDecrypted, setDecrypted] = useState<"not encrypted" | "encrypted" | "decrypted">("not encrypted")
  const [forceShowBinary, setForceShowBinary] = useState(false)
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [pendingInfo, setPendingInfo] = useState<{
    sizeBytes: number
    rawUrl: string
    contentType: string | null
  } | null>(null)
  const [mediaInfo, setMediaInfo] = useState<{
    sizeBytes: number
    rawUrl: string
    contentType: string
  } | null>(null)
  const [metaFilename, setMetaFilename] = useState<string | undefined>(undefined)
  // of loading the paste to show it, and of downloading it decrypted
  const [loadProgress, setLoadProgress] = useState<TransferProgress | null>(null)
  const [downloadProgress, setDownloadProgress] = useState<TransferProgress | null>(null)
  const loadAbort = useRef<AbortController | null>(null)
  const downloadAbort = useRef<AbortController | null>(null)
  // The size of the paste from the HEAD request. The GET response cannot tell
  // it when it is gzip-encoded.
  const sizeBytes = useRef<number | undefined>(undefined)

  const { ErrorModal, showModal, handleFailedResp } = useErrorModal()
  const url = new URL(location.toString())
  const { name, ext, filename } = parsePath(url.pathname)
  const pasteUrl = `/${name}`

  const keyString = url.hash.slice(1)

  // Fetches the paste and decrypts it when the URL has the key, reporting
  // how far it is with `onProgress`. A failure is shown in the error modal,
  // which offers `retry` without the cache when the paste does not decrypt;
  // the result is then null. Throws once `signal` aborts.
  const loadPaste = useCallback(
    async (
      bypassCache: boolean,
      retry: () => void,
      signal: AbortSignal,
      onProgress: (progress: TransferProgress) => void,
    ): Promise<LoadedPaste | null> => {
      onProgress({ phase: "downloading", loaded: 0, total: sizeBytes.current })
      const resp = await fetchPaste(pasteUrl, bypassCache, signal)
      if (!resp.ok) {
        await handleFailedResp("Failed to Fetch Paste", resp)
        return null
      }
      const scheme: EncryptionScheme | null = resp.headers.get("X-PB-Encryption-Scheme") as EncryptionScheme | null
      let filenameFromDisp = resp.headers.has("Content-Disposition")
        ? parseFilenameFromContentDisposition(resp.headers.get("Content-Disposition")!) || undefined
        : undefined
      if (filenameFromDisp && scheme !== null) {
        filenameFromDisp = filenameFromDisp.replace(/\.encrypted$/, "")
      }
      const lang = url.searchParams.get("lang") || resp.headers.get("X-PB-Highlight-Language")
      const inferredFilename = filename || (ext && name + ext) || filenameFromDisp || name
      const decryptedContentType = resp.headers.get("X-PB-Decrypted-Content-Type")
      const mime = (scheme ? decryptedContentType : resp.headers.get("Content-Type"))?.split(";")[0]?.trim() || ""
      const respBytes = await readBody(
        resp,
        (loaded) => onProgress({ phase: "downloading", loaded, total: sizeBytes.current }),
        signal,
      )
      const loaded = { filename: inferredFilename, filenameFromDisp, lang: lang || undefined, mime }

      if (scheme === null || keyString.length === 0) {
        return { ...loaded, bytes: respBytes, encryption: scheme ? "encrypted" : "not encrypted" }
      }
      let key: CryptoKey
      try {
        key = await decodeKey(scheme, keyString)
      } catch (err) {
        showModal("Invalid decryption key", (err as Error).message)
        return null
      }
      onProgress({ phase: "decrypting", loaded: respBytes.byteLength, total: respBytes.byteLength })
      const decrypted = await decrypt(scheme, key, respBytes)
      // decryption itself cannot be stopped, but its result is dropped
      signal.throwIfAborted()
      if (!decrypted) {
        showModal(
          "Decryption failed",
          "Could not decrypt the paste with the provided key. The URL fragment may be wrong, " +
            "or the paste was updated and your browser still has the old version.",
          { label: RELOAD_WITHOUT_CACHE, onPress: retry },
        )
        return null
      }
      return { ...loaded, bytes: decrypted, encryption: "decrypted" }
    },
    [pasteUrl, name, ext, filename, keyString],
  )

  // Loads the paste to show it. Until it succeeds, the page keeps what it
  // shows instead, so that a failed or cancelled load can be tried again.
  const fetchPasteBody = useCallback(
    async (bypassCache = false) => {
      loadAbort.current?.abort()
      const abort = new AbortController()
      loadAbort.current = abort
      setIsLoading(true)
      try {
        const loaded = await loadPaste(bypassCache, () => void fetchPasteBody(true), abort.signal, setLoadProgress)
        if (!loaded) return
        setPendingInfo(null)
        setMediaInfo(null)
        setPasteLang(loaded.lang)
        if (loaded.filenameFromDisp) setMetaFilename(loaded.filenameFromDisp)
        setPasteFile(new File([loaded.bytes as BlobPart], loaded.filename, { type: loaded.mime }))
        setPasteContentBuffer(loaded.bytes)
        setDecrypted(loaded.encryption)
        if (loaded.encryption === "encrypted") {
          setFileBinary(true)
        } else {
          const encoding = detectUtf8(loaded.bytes)
          setFileBinary(encoding === null)
          setGuessedEncoding(encoding)
        }
      } catch (e) {
        if (abort.signal.aborted) return
        showModal(`Error on fetching ${pasteUrl}`, (e as Error).toString())
        console.error(e)
      } finally {
        // a newer load has taken over the state
        if (loadAbort.current === abort) {
          loadAbort.current = null
          setIsLoading(false)
          setLoadProgress(null)
        }
      }
    },
    [loadPaste],
  )

  // Saves an encrypted paste that is not loaded, decrypted, without showing it,
  // which could be slow for a large one
  const downloadPaste = useCallback(
    async (bypassCache = false) => {
      downloadAbort.current?.abort()
      const abort = new AbortController()
      downloadAbort.current = abort
      try {
        const loaded = await loadPaste(bypassCache, () => void downloadPaste(true), abort.signal, setDownloadProgress)
        if (loaded) saveFile(new Blob([loaded.bytes as BlobPart], { type: loaded.mime }), loaded.filename)
      } catch (e) {
        if (abort.signal.aborted) return
        showModal(`Error on fetching ${pasteUrl}`, (e as Error).toString())
        console.error(e)
      } finally {
        if (downloadAbort.current === abort) {
          downloadAbort.current = null
          setDownloadProgress(null)
        }
      }
    },
    [loadPaste],
  )

  useEffect(() => {
    const initialData = window.__PASTE_DATA__

    if (initialData) {
      const respBytes = Uint8Array.from(atob(initialData.content), (c) => c.charCodeAt(0))
      const scheme = initialData.metadata.encryptionScheme as EncryptionScheme | undefined
      const lang = url.searchParams.get("lang") || initialData.metadata.highlightLanguage
      const inferredFilename = filename || (ext && name + ext) || initialData.metadata.filename

      setPasteLang(lang || undefined)
      setPasteFile(new File([respBytes], inferredFilename || name))
      setPasteContentBuffer(respBytes)
      setFileBinary(initialData.isBinary)
      setGuessedEncoding(initialData.guessedEncoding)
      setDecrypted(scheme ? "encrypted" : "not encrypted")
      if (initialData.metadata.filename) setMetaFilename(initialData.metadata.filename)
      return
    }

    void (async () => {
      setIsLoading(true)
      try {
        const headResp = await fetch(pasteUrl, { method: "HEAD" })
        if (!headResp.ok) {
          await handleFailedResp(`Error on Fetching ${pasteUrl}`, headResp)
          return
        }
        const contentType = headResp.headers.get("Content-Type")
        const contentLengthRaw = headResp.headers.get("Content-Length")
        const contentLength = contentLengthRaw === null ? NaN : Number(contentLengthRaw)
        const contentLang = headResp.headers.get("X-PB-Highlight-Language")
        const scheme = headResp.headers.get("X-PB-Encryption-Scheme") as EncryptionScheme | null
        const decryptedContentType = headResp.headers.get("X-PB-Decrypted-Content-Type")
        const contentDisp = headResp.headers.get("Content-Disposition")
        const isEncrypted = scheme !== null
        const effectiveContentType = isEncrypted ? decryptedContentType : contentType

        let metaFilenameFromHead = contentDisp
          ? parseFilenameFromContentDisposition(contentDisp) || undefined
          : undefined
        if (metaFilenameFromHead && isEncrypted) {
          metaFilenameFromHead = metaFilenameFromHead.replace(/\.encrypted$/, "")
        }
        if (metaFilenameFromHead) setMetaFilename(metaFilenameFromHead)

        const isText = effectiveContentType?.startsWith("text/") || !!contentLang
        const isMedia =
          effectiveContentType?.startsWith("image/") ||
          effectiveContentType?.startsWith("audio/") ||
          effectiveContentType?.startsWith("video/") ||
          false
        const sizeOk = Number.isFinite(contentLength) && contentLength < MAX_AUTO_FETCH_BYTES
        if (Number.isFinite(contentLength)) sizeBytes.current = contentLength

        // text and encrypted media both need a GET + (maybe) decrypt before
        // rendering, so they share fetchPasteBody. Plain media can be rendered
        // directly via raw URL without downloading bytes through JS.
        if (isText && sizeOk) {
          await fetchPasteBody()
          return
        }
        if (isMedia && isEncrypted && sizeOk) {
          await fetchPasteBody()
          return
        }
        if (isMedia && !isEncrypted) {
          setMediaInfo({
            sizeBytes: Number.isFinite(contentLength) ? contentLength : 0,
            rawUrl: pasteUrl,
            contentType: effectiveContentType!,
          })
          return
        }
        if (isEncrypted) setDecrypted("encrypted")
        setPendingInfo({
          sizeBytes: Number.isFinite(contentLength) ? contentLength : 0,
          rawUrl: pasteUrl,
          contentType: effectiveContentType,
        })
      } catch (e) {
        showModal(`Error on Fetching ${pasteUrl}`, (e as Error).toString())
        console.error(e)
      } finally {
        setIsLoading(false)
      }
    })()
  }, [])

  return (
    <>
      <DisplayPasteView
        pasteFile={pasteFile}
        pasteContentBuffer={pasteContentBuffer}
        pasteLang={pasteLang}
        isFileBinary={isFileBinary}
        guessedEncoding={guessedEncoding}
        isDecrypted={isDecrypted}
        forceShowBinary={forceShowBinary}
        setForceShowBinary={setForceShowBinary}
        isLoading={isLoading}
        name={name}
        ext={ext}
        filename={filename}
        config={config}
        pendingInfo={pendingInfo}
        mediaInfo={mediaInfo}
        metaFilename={metaFilename}
        onLoadAnyway={() => void fetchPasteBody()}
        loadProgress={loadProgress}
        // only a load from the placeholder has something to go back to
        onCancelLoad={pendingInfo ? () => loadAbort.current?.abort() : undefined}
        onDownload={
          pendingInfo && isDecrypted === "encrypted" && keyString.length > 0 ? () => void downloadPaste() : undefined
        }
        downloadProgress={downloadProgress}
        onCancelDownload={() => downloadAbort.current?.abort()}
      />
      <ErrorModal />
    </>
  )
}
