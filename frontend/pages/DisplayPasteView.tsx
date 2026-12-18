import { useEffect, useState } from "react"
import { Button, buttonClassName, CircularProgress, Link, Tooltip } from "../components/ui/index.js"
import { DarkModeToggle, useDarkModeSelection } from "../components/DarkModeToggle.js"
import { DownloadIcon, HomeIcon } from "../components/icons.js"
import { CopyWidget } from "../components/CopyWidget.js"
import { tst } from "../utils/overrides.js"
import { CodeView } from "../components/CodeView.js"
import { MediaElement, mediaKindOf, mediaKindOfType } from "../components/MediaElement.js"
import { FullscreenToggle } from "../components/FullscreenToggle.js"
import { LineWrapToggle, useLineWrap } from "../components/LineWrapToggle.js"
import { formatSize } from "../utils/utils.js"
import { useFullscreen } from "../utils/useFullscreen.js"

interface PendingInfo {
  sizeBytes: number
  rawUrl: string
  contentType: string | null
}

interface MediaInfo {
  sizeBytes: number
  rawUrl: string
  contentType: string
}

export interface TransferProgress {
  phase: "downloading" | "decrypting"
  loaded: number
  // unknown when the page did not learn the size of the paste
  total?: number
}

function progressLabel({ phase, loaded, total }: TransferProgress): string {
  if (phase === "decrypting") return "Decrypting…"
  return total === undefined
    ? `Downloading… ${formatSize(loaded)}`
    : `Downloading… ${formatSize(Math.min(loaded, total))} / ${formatSize(total)}`
}

// A bar that fills as the paste arrives, and slides while its size is
// unknown or it is being decrypted
function ProgressDisplay({ progress, onCancel }: { progress: TransferProgress; onCancel?: () => void }) {
  const known = progress.phase === "downloading" && progress.total !== undefined && progress.total > 0
  const percent = known ? Math.min(100, Math.floor((progress.loaded / progress.total!) * 100)) : undefined
  const label = progressLabel(progress)
  return (
    <div className="flex flex-col items-center gap-2 w-full max-w-96">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="relative w-full h-1.5 rounded-full bg-default-300 overflow-hidden"
      >
        {percent === undefined ? (
          <div className="absolute inset-y-0 w-1/3 rounded-full bg-primary animate-progress-slide motion-reduce:animate-none" />
        ) : (
          <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
        )}
      </div>
      <div className="text-sm text-center tabular-nums">
        {label}
        {percent !== undefined && ` (${percent}%)`}
        {onCancel && (
          <>
            {" "}
            <button className="text-primary cursor-pointer" onClick={() => onCancel()}>
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  )
}

interface DisplayPasteViewProps {
  pasteFile?: File
  pasteContentBuffer?: Uint8Array
  pasteLang?: string
  isFileBinary: boolean
  guessedEncoding: string | null
  isDecrypted: "not encrypted" | "encrypted" | "decrypted"
  forceShowBinary: boolean
  setForceShowBinary: (v: boolean) => void
  isLoading: boolean
  name: string
  ext?: string
  filename?: string
  config: Env
  pendingInfo?: PendingInfo | null
  mediaInfo?: MediaInfo | null
  metaFilename?: string
  onLoadAnyway?: () => void
  // while loading the paste to show it
  loadProgress?: TransferProgress | null
  onCancelLoad?: () => void
  // Given for an encrypted paste not loaded yet, to download it decrypted
  onDownload?: () => void
  downloadProgress?: TransferProgress | null
  onCancelDownload?: () => void
}

export function DisplayPasteView(props: DisplayPasteViewProps) {
  const {
    pasteFile,
    pasteContentBuffer,
    pasteLang,
    isFileBinary,
    guessedEncoding,
    isDecrypted,
    forceShowBinary,
    setForceShowBinary,
    isLoading,
    name,
    ext,
    filename,
    config,
    pendingInfo,
    mediaInfo,
    metaFilename,
    onLoadAnyway,
    loadProgress,
    onCancelLoad,
    onDownload,
    downloadProgress,
    onCancelDownload,
  } = props
  const isDownloading = !!downloadProgress

  const indexPageTitle = config.INDEX_PAGE_TITLE || "Pastebin"

  const [, modeSelection, setModeSelection] = useDarkModeSelection()
  // null until the effect below runs, which the server-rendered page never
  // does: a "#" link there would download the page itself
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null)

  // Create and cleanup blob URL
  useEffect(() => {
    if (pasteFile && typeof window !== "undefined" && URL.createObjectURL) {
      const url = URL.createObjectURL(pasteFile)
      setDownloadUrl(url)
      return () => {
        if (URL.revokeObjectURL) URL.revokeObjectURL(url)
      }
    }
  }, [pasteFile])

  const pasteMediaKind = pasteFile ? mediaKindOf(pasteFile) : null
  const mediaInfoKind = mediaInfo ? mediaKindOfType(mediaInfo.contentType) : null
  const showFileContent = pasteFile !== undefined && pasteMediaKind === null && (!isFileBinary || forceShowBinary)
  const showRawMedia = mediaInfo !== null && mediaInfo !== undefined && !pasteFile && mediaInfoKind !== null
  const showPasteMedia = pasteFile !== undefined && pasteMediaKind !== null
  const pasteStringContent = pasteContentBuffer && new TextDecoder().decode(pasteContentBuffer)

  // The content box can expand over the viewport; the toggles sit in its top
  // right corner either way. In fullscreen the caption row stays put as a
  // bar and the content below it scrolls.
  const [isFullscreen, setFullscreen] = useFullscreen()
  const [wrapLines, setWrapLines] = useLineWrap()
  const hasContent = !isLoading && (showFileContent || showRawMedia || showPasteMedia)
  const showWrapToggle = !isLoading && showFileContent
  const fill = isFullscreen ? "flex-1 min-h-0 flex flex-col" : ""
  // right padding keeps the caption clear of the toggles
  const captionClasses = `text-gray-500 mb-2 ${showWrapToggle ? "pr-16" : "pr-8"} text-sm flex flex-row gap-2 items-center`
  const contentToggles = hasContent && (
    <div className="absolute top-1.5 right-1.5 z-10 flex flex-row">
      {showWrapToggle && <LineWrapToggle wrap={wrapLines} onToggle={() => setWrapLines(!wrapLines)} />}
      <FullscreenToggle isFullscreen={isFullscreen} onToggle={() => setFullscreen(!isFullscreen)} />
    </div>
  )
  const mediaClasses = isFullscreen ? "max-h-full" : ""
  const mediaWrapperClasses = isFullscreen ? "flex-1 min-h-0 flex items-center justify-center overflow-auto" : ""

  const binaryFileIndicator = pasteFile && (
    <div className="absolute top-[50%] left-[50%] translate-[-50%] flex flex-col items-center w-full">
      <div className="text-foreground-600 mb-2">{`${pasteFile?.name} (${formatSize(pasteFile.size)})`}</div>
      <div className="w-fit text-center">
        This file seems to be binary or not in UTF-8{guessedEncoding ? ` (${guessedEncoding} guessed). ` : ". "}
        <button className="text-primary-500 inline" onClick={() => setForceShowBinary(true)}>
          (Click to show)
        </button>
      </div>
    </div>
  )

  const displayFilename = filename || metaFilename
  const placeholderName = displayFilename || (ext ? name + ext : name)
  const placeholderReason = (() => {
    if (!pendingInfo) return ""
    const ct = pendingInfo.contentType
    if (
      !ct?.startsWith("text/") &&
      !ct?.startsWith("image/") &&
      !ct?.startsWith("audio/") &&
      !ct?.startsWith("video/")
    ) {
      return `Not a renderable file${ct ? ` (${ct})` : ""}.`
    }
    return "Paste is too large to load automatically."
  })()
  const pendingFileIndicator = pendingInfo && !pasteFile && (
    <div className="absolute top-[50%] left-[50%] translate-[-50%] flex flex-col items-center w-full px-4">
      <div className="text-foreground-600 mb-2">{`${placeholderName} (${formatSize(pendingInfo.sizeBytes)})`}</div>
      {downloadProgress ? (
        <ProgressDisplay progress={downloadProgress} onCancel={onCancelDownload} />
      ) : (
        <div className="w-fit text-center">
          {placeholderReason}{" "}
          {onDownload ? (
            <button className="text-primary inline cursor-pointer" onClick={() => onDownload()}>
              Download decrypted
            </button>
          ) : (
            <Link href={`${pendingInfo.rawUrl}?a`} className="text-primary-500 inline">
              Download raw
            </Link>
          )}
          {onLoadAnyway && (
            <>
              {" or "}
              <button className="text-primary inline cursor-pointer" onClick={() => onLoadAnyway()}>
                load anyway
              </button>
              .
            </>
          )}
        </div>
      )}
    </div>
  )

  const buttonClasses = `${tst}`

  // Until decrypted, the bytes are ciphertext: keep the suffix the worker adds
  // for them, so the download does not pass as the plaintext file
  const downloadName = (n: string) => (isDecrypted === "encrypted" ? `${n}.encrypted` : n)
  const download = pasteFile
    ? { href: downloadUrl, name: pasteFile.name }
    : pendingInfo || mediaInfo
      ? { href: (pendingInfo ?? mediaInfo)!.rawUrl, name: placeholderName }
      : null

  return (
    <main
      className={`flex flex-col items-center min-h-screen transition-transform-background bg-background ${tst} text-foreground w-full p-2`}
    >
      <div className="w-full max-w-[64rem]">
        <div className="flex flex-row my-4 items-center justify-between">
          <h1 className="text-xl md:text-2xl grow inline-flex items-baseline min-w-0">
            <Link href="/" className="text-foreground-500 text-[length:inherited] shrink-0">
              <Button isIconOnly variant="light" aria-label={indexPageTitle} className={buttonClasses + " md:hidden"}>
                <HomeIcon className="size-6" />
              </Button>
              <span className="hidden md:inline">{indexPageTitle}</span>
            </Link>
            <span className="mx-2 shrink-0">{" / "}</span>
            <span className="shrink-0">{displayFilename ? name : name + (ext ?? "")}</span>
            {displayFilename && (
              <>
                <span className="mx-2 shrink-0">{" / "}</span>
                <span className="truncate min-w-0" title={displayFilename}>
                  {displayFilename}
                </span>
              </>
            )}
            <span className="ml-1 shrink-0">
              {isDecrypted === "decrypted" ? " (Decrypted)" : isDecrypted === "encrypted" ? " (Encrypted)" : ""}
            </span>
          </h1>
          <div className="flex flex-row gap-2 items-center">
            <DarkModeToggle modeSelection={modeSelection} setModeSelection={setModeSelection} />
            {showFileContent && (
              <Tooltip content={`Copy to clipboard`}>
                <CopyWidget variant="light" className={buttonClasses} getCopyContent={() => pasteStringContent!} />
              </Tooltip>
            )}
            {download && (
              <Tooltip content={isDownloading ? "Downloading…" : "Download as file"}>
                {onDownload || download.href === null ? (
                  <Button
                    aria-label="Download"
                    isIconOnly
                    variant="light"
                    isDisabled={!onDownload || isDownloading}
                    aria-busy={isDownloading}
                    onPress={onDownload}
                    className={buttonClasses}
                  >
                    <DownloadIcon className={`size-6 ${isDownloading ? "animate-pulse" : ""}`} />
                  </Button>
                ) : (
                  <a
                    href={download.href}
                    download={downloadName(download.name)}
                    aria-label="Download"
                    className={`${buttonClassName({ isIconOnly: true, variant: "light" })} ${buttonClasses}`}
                  >
                    <DownloadIcon className="size-6" />
                  </a>
                )}
              </Tooltip>
            )}
          </div>
        </div>
        <div className={isFullscreen ? `fixed inset-0 z-50 flex flex-col bg-background p-3 ${tst}` : "my-4"}>
          <div className={`w-full bg-default-100 rounded-lg p-3 relative ${tst} ${fill}`}>
            {contentToggles}
            {isLoading ? (
              <div className="h-[10em] flex items-center justify-center px-4">
                {loadProgress ? (
                  <ProgressDisplay progress={loadProgress} onCancel={onCancelLoad} />
                ) : (
                  <CircularProgress label={"Loading..."} />
                )}
              </div>
            ) : showRawMedia ? (
              <div className={fill}>
                <div className={captionClasses}>
                  <span>{placeholderName}</span>
                  <span>{`(${formatSize(mediaInfo.sizeBytes)})`}</span>
                </div>
                <div className={mediaWrapperClasses}>
                  <MediaElement
                    kind={mediaInfoKind}
                    src={mediaInfo.rawUrl}
                    name={placeholderName}
                    className={mediaClasses}
                  />
                </div>
              </div>
            ) : showPasteMedia ? (
              <div className={fill}>
                <div className={captionClasses}>
                  <span>{pasteFile.name}</span>
                  <span>{`(${formatSize(pasteFile.size)})`}</span>
                </div>
                <div className={mediaWrapperClasses}>
                  <MediaElement
                    kind={pasteMediaKind}
                    src={downloadUrl ?? undefined}
                    name={pasteFile.name}
                    className={mediaClasses}
                  />
                </div>
              </div>
            ) : pendingInfo && !pasteFile ? (
              <div className={"h-[10em]"}>{pendingFileIndicator}</div>
            ) : (
              pasteFile && (
                <div className={showFileContent ? fill : "h-[10em]"}>
                  {showFileContent ? (
                    <>
                      <div className={captionClasses}>
                        <span>{pasteFile?.name}</span>
                        <span>{`(${formatSize(pasteFile.size)})`}</span>
                        {forceShowBinary && (
                          <button className="ml-2 text-primary-500" onClick={() => setForceShowBinary(false)}>
                            (Click to hide)
                          </button>
                        )}
                        {pasteLang && <span className={"grow text-right"}>{pasteLang}</span>}
                      </div>
                      <div className={isFullscreen ? "flex-1 min-h-0 overflow-auto" : ""}>
                        <CodeView content={pasteStringContent ?? ""} lang={pasteLang} wrap={wrapLines} />
                      </div>
                    </>
                  ) : (
                    binaryFileIndicator
                  )}
                </div>
              )
            )}
          </div>
        </div>
      </div>
    </main>
  )
}
