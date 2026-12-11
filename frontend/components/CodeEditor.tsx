import React, { useEffect, useMemo, useRef, useState } from "react"
import type { AutocompleteHandle } from "./ui/index.js"
import { Autocomplete, AutocompleteItem, Input, Select, SelectItem } from "./ui/index.js"

import { autoCompleteOverrides, inputOverrides, selectOverrides, tst } from "../utils/overrides.js"
import { canHighlight, highlightHTML, useAvailableLanguages, useHljsForLang } from "../utils/highlight.js"
import { XIcon } from "./icons.js"

import "../styles/highlight-theme-light.css"
import "../styles/highlight-theme-dark.css"

interface CodeInputProps extends React.HTMLProps<HTMLDivElement> {
  content: string
  setContent: (code: string) => void
  lang?: string
  setLang: (lang?: string) => void
  filename?: string
  setFilename: (filename?: string) => void
  placeholder?: string
  disabled?: boolean
  // Ctrl+Enter (Cmd+Enter on macOS) in the editor, e.g. to upload
  onCtrlEnter?: () => void
  // The containing card covers the viewport (see useFullscreen): the editor
  // fills the height it is given, Escape no longer blurs, Ctrl+Enter leaves
  isFullscreen?: boolean
  onLeaveFullscreen?: () => void
}

interface TabSetting {
  char: "tab" | "space"
  width: 2 | 4 | 8
}

function formatTabSetting(s: TabSetting, forHuman: boolean) {
  if (forHuman) {
    if (s.char === "tab") {
      return `Tab: ${s.width}`
    } else {
      return `Spaces: ${s.width}`
    }
  } else {
    return `${s.char} ${s.width}`
  }
}

function parseTabSetting(s: string): TabSetting | undefined {
  const match = /^(tab|space) ([248])$/.exec(s)
  if (match) {
    return { char: match[1] as TabSetting["char"], width: parseInt(match[2]) as TabSetting["width"] }
  } else {
    return undefined
  }
}

const tabSettings: TabSetting[] = [
  { char: "tab", width: 2 },
  { char: "tab", width: 4 },
  { char: "tab", width: 8 },
  { char: "space", width: 2 },
  { char: "space", width: 4 },
  { char: "space", width: 8 },
]

// The editor highlights the whole content again on each keystroke: past this
// many characters, that takes long enough to make typing lag, so the editor
// shows the text plain. The display page still highlights it.
const MAX_HIGHLIGHT_CHARS = 32 * 1024

function handleNewLines(str: string): string {
  if (str.endsWith("\n")) {
    str += " "
  }
  return str
}

export function CodeEditor({
  content,
  setContent,
  lang,
  setLang,
  filename,
  setFilename,
  placeholder,
  disabled,
  onCtrlEnter,
  isFullscreen = false,
  onLeaveFullscreen,
  className,
  ...rest
}: CodeInputProps) {
  const refHighlighting = useRef<HTMLPreElement | null>(null)
  const refTextarea = useRef<HTMLTextAreaElement | null>(null)
  const refLineNumbers = useRef<HTMLSpanElement | null>(null)
  const refLanguage = useRef<AutocompleteHandle | null>(null)

  const lineCount = (content?.match(/\n/g)?.length || 0) + 1
  // one text node: an element per line is slow to lay out for long content
  const lineNumbers = useMemo(() => Array.from({ length: lineCount }, (_, idx) => idx + 1).join("\n"), [lineCount])
  const [heightPx, setHeightPx] = useState<number>(Math.max(lineCount * 24, 100)) // Estimate initial height for SSR
  const hljs = useHljsForLang(lang)
  // Highlighted, the text shows through a layer behind the transparent text
  // of the textarea. Plain, the textarea shows it itself: rebuilding the
  // layer on each keystroke is slow for long content.
  const tooLongToHighlight = canHighlight(hljs, lang) && content.length > MAX_HIGHLIGHT_CHARS
  const highlighting = canHighlight(hljs, lang) && !tooLongToHighlight
  const availableLanguages = useAvailableLanguages()
  const [tabSetting, setTabSettings] = useState<TabSetting>({ char: "space", width: 2 })
  // the editor is what the user expanded; keep the hands on the keyboard
  useEffect(() => {
    if (isFullscreen) refTextarea.current?.focus()
  }, [isFullscreen])

  function syncScroll() {
    if (refHighlighting.current) {
      refHighlighting.current.scrollLeft = refTextarea.current!.scrollLeft
      refHighlighting.current.scrollTop = refTextarea.current!.scrollTop
    }
    if (refLineNumbers.current) {
      refLineNumbers.current.scrollTop = refTextarea.current!.scrollTop
    }
  }

  function handleInput(_: React.FormEvent<HTMLTextAreaElement>) {
    const editing = refTextarea.current!
    setContent(editing.value)
    syncScroll()
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    const element = refTextarea.current!
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      // the upload result shows on the page behind the editor
      onLeaveFullscreen?.()
      onCtrlEnter?.()
    } else if (event.key === "Tab" && event.shiftKey) {
      event.preventDefault()
      refLanguage.current?.focus()
    } else if (event.key === "Tab") {
      event.preventDefault() // stop normal
      const beforeTab = content.slice(0, element.selectionStart)
      const afterTab = content.slice(element.selectionEnd, element.value.length)
      const insertedString = tabSetting.char === "tab" ? "\t" : " ".repeat(tabSetting.width)
      const curPos = element.selectionStart + insertedString.length
      setContent(beforeTab + insertedString + afterTab)
      // move cursor
      element.selectionStart = curPos
      element.selectionEnd = curPos
    } else if (event.key === "Escape") {
      // in fullscreen, Escape leaves fullscreen instead (see useFullscreen)
      if (!isFullscreen) element.blur()
    }
  }

  useEffect(() => {
    setHeightPx(refTextarea.current!.clientHeight)
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect) {
          setHeightPx(entry.contentRect.height)
        }
      }
    })

    observer.observe(refTextarea.current!)

    return () => {
      observer.disconnect()
    }
  }, [])

  const lineNumOffset = `${Math.floor(Math.log10(lineCount)) + 3}ch`

  // in fullscreen the toolbar stays on top and the text box takes the remaining height
  const fill = isFullscreen ? "flex-1 min-h-0 flex flex-col" : ""

  return (
    <div className={`${className || ""} ${fill}`} {...rest}>
      <div className="mb-2 gap-2 flex flex-row">
        <Input
          className="flex-1"
          classNames={inputOverrides}
          type={"text"}
          label={"File name"}
          placeholder={"No filename"}
          size={"sm"}
          value={filename || ""}
          onValueChange={setFilename}
          isClearable
        />
        <Select
          size={"sm"}
          label={"Indent With"}
          className={"w-[6em] text-foreground"}
          classNames={selectOverrides}
          onEnter={() => refLanguage.current?.focus()}
          selectedKeys={[formatTabSetting(tabSetting, false)]}
          onSelectionChange={(s) => {
            const key = Array.from(s)[0]
            const parsed = parseTabSetting(key)
            if (parsed) setTabSettings(parsed)
          }}
        >
          {tabSettings.map((s) => (
            <SelectItem key={formatTabSetting(s, false)}>{formatTabSetting(s, true)}</SelectItem>
          ))}
        </Select>
        <Autocomplete
          ref={refLanguage}
          className={"max-w-[8em]"}
          classNames={autoCompleteOverrides}
          label={"Language"}
          size={"sm"}
          isClearable
          defaultItems={availableLanguages.map((lang) => ({ key: lang }))}
          // we must not use undefined here to avoid conversion from uncontrolled component to controlled component
          selectedKey={lang && availableLanguages.includes(lang) ? lang : ""}
          onSelectionChange={(key) => {
            setLang(key || undefined) // when key is empty string, convert back to undefined
          }}
          onEnter={() => refTextarea.current?.focus()}
        >
          {(language: { key: string }) => (
            <AutocompleteItem key={language.key} value={language.key}>
              {language.key}
            </AutocompleteItem>
          )}
        </Autocomplete>
      </div>
      {/* 16px on small screens: iOS Safari zooms into inputs with smaller text */}
      <div
        className={`text-base sm:text-sm w-full bg-default-100 ${tst} rounded-xl p-2 relative border border-default-200 hover:border-default-400 focus-within:border-default-400 ${fill}`}
      >
        <div
          className={`relative w-full ${fill}`}
          style={{ tabSize: tabSetting.char === "tab" ? tabSetting.width : undefined }}
        >
          <div className={"w-full font-mono top-0 left-0 absolute"}>
            {highlighting && (
              <pre
                ref={refHighlighting}
                className={`text-foreground ${tst} w-full overflow-x-hidden`}
                style={{ marginLeft: lineNumOffset, width: `calc(100% - ${lineNumOffset})`, height: `${heightPx}px` }}
                dangerouslySetInnerHTML={{ __html: highlightHTML(hljs, lang, handleNewLines(content)) }}
              ></pre>
            )}
            <span
              ref={refLineNumbers}
              className={
                "font-mono absolute pointer-events-none text-default-500 top-0 left-1 overflow-hidden " +
                `whitespace-pre text-right pr-[0.5em] border-solid border-default-300 border-r-1 ${tst}`
              }
              style={{ height: `${heightPx}px` }}
            >
              {lineNumbers}
            </span>
          </div>
          <textarea
            className={
              `w-full font-mono ${highlighting ? "text-transparent" : `text-foreground ${tst}`} placeholder-default-400 ` +
              `caret-foreground bg-transparent outline-none relative overflow-x-auto ` +
              (isFullscreen ? "flex-1 min-h-0 resize-none" : "min-h-[20em]")
            }
            style={{ marginLeft: lineNumOffset, width: `calc(100% - ${lineNumOffset})` }}
            wrap={"off"}
            ref={refTextarea}
            readOnly={disabled}
            placeholder={placeholder}
            onScroll={syncScroll}
            onInput={handleInput}
            onKeyDown={handleKeyDown}
            value={content}
            spellCheck={false}
            aria-label={"Paste editor"}
          ></textarea>
        </div>
        {content && !disabled && (
          <button
            type="button"
            onClick={() => {
              setContent("")
              refTextarea.current?.focus()
            }}
            tabIndex={-1}
            className="absolute top-3 right-3 text-default-400 hover:text-default-700 transition-colors"
            aria-label="Clear editor"
          >
            <XIcon className="w-4 h-4" />
          </button>
        )}
      </div>
      {tooLongToHighlight && (
        <p className="mt-1 px-1 text-xs text-default-500" role="status">
          {`Syntax highlighting is off in the editor for text over ${MAX_HIGHLIGHT_CHARS / 1024}K characters. ` +
            "The uploaded paste is still highlighted."}
        </p>
      )}
    </div>
  )
}
