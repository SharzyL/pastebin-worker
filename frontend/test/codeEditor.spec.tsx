import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen } from "@testing-library/react"
import "@testing-library/jest-dom/vitest"
import hljs from "highlight.js/lib/core"
import xml from "highlight.js/lib/languages/xml"

import { CodeEditor } from "../components/CodeEditor.js"
import { canHighlight, HljsHookProvider } from "../utils/highlight.js"
import { stubBrowerFunctions, unStubBrowerFunctions } from "./testUtils.js"

hljs.registerLanguage("xml", xml)

// the editor gets highlight.js synchronously, as if it were loaded already
const useLoadedHljs = () => hljs

function renderEditor(content: string, lang?: string) {
  const { container } = render(
    <HljsHookProvider value={useLoadedHljs}>
      <CodeEditor content={content} setContent={vi.fn()} lang={lang} setLang={vi.fn()} setFilename={vi.fn()} />
    </HljsHookProvider>,
  )
  return { container, textarea: screen.getByRole("textbox", { name: "Paste editor" }) }
}

beforeAll(stubBrowerFunctions)
afterAll(unStubBrowerFunctions)
afterEach(cleanup)

describe("canHighlight", () => {
  it("tells whether highlightHTML would highlight", () => {
    expect(canHighlight(hljs, "xml")).toBe(true)
    expect(canHighlight(hljs, "html")).toBe(true)
    expect(canHighlight(hljs, "plaintext")).toBe(false)
    expect(canHighlight(hljs, "nope")).toBe(false)
    expect(canHighlight(hljs, undefined)).toBe(false)
    expect(canHighlight(undefined, "xml")).toBe(false)
  })
})

describe("CodeEditor", () => {
  it("lets the textarea show plain text itself", () => {
    for (const lang of [undefined, "plaintext", "nope"]) {
      const { container, textarea } = renderEditor("<b>a</b>\n".repeat(5000), lang)
      expect(container.querySelector("pre"), String(lang)).toBeNull()
      expect(textarea.className).not.toContain("text-transparent")
      expect(textarea.className).toContain("text-foreground")
      // nothing is turned off: no hint, even for long text
      expect(screen.queryByRole("status")).toBeNull()
      cleanup()
    }
  })

  it("shows highlighted text through a layer behind the textarea", () => {
    const { container, textarea } = renderEditor("<b>a</b>\nb", "html")
    expect(screen.queryByRole("status")).toBeNull()
    const pre = container.querySelector("pre")
    expect(pre).not.toBeNull()
    expect(pre!.innerHTML).toContain("hljs-tag")
    expect(textarea.className).toContain("text-transparent")
  })

  it("shows long text plain even with a language", () => {
    const { container, textarea } = renderEditor("<b>a</b>\n".repeat(5000), "html")
    expect(container.querySelector("pre")).toBeNull()
    expect(textarea.className).not.toContain("text-transparent")
    expect(screen.getByRole("status")).toHaveTextContent(/Syntax highlighting is off in the editor/)
  })

  it("numbers the lines", () => {
    const { container } = renderEditor("a\nb\nc\n")
    const numbers = container.querySelector(".line-numbers")
    expect(numbers?.getAttribute("data-lines")).toStrictEqual("1\n2\n3\n4")
    // drawn by CSS: no text to be found in the page
    expect(numbers?.textContent).toStrictEqual("")
  })
})
