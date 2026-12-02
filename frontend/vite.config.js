import { defineConfig } from "vite"
import { resolve } from "path"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import * as toml from "toml"

export default defineConfig(({ mode }) => {
  const wranglerConfigText = readFileSync("wrangler.toml", "utf8")
  const wranglerConfigParsed = toml.parse(wranglerConfigText)

  const vars =
    mode === "development"
      ? { ...wranglerConfigParsed.vars, DEPLOY_URL: "http://localhost:8787", INDEX_PAGE_TITLE: "Pastebin Worker (dev)" }
      : wranglerConfigParsed.vars

  const transformHtmlPlugin = () => ({
    name: "transform-html",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html.replace(/%INDEX_PAGE_TITLE%/g, vars.INDEX_PAGE_TITLE)
      },
    },
  })

  // The full Vite manifest lists every emitted chunk (~80KB once per-language
  // highlight.js splitting kicks in). The worker only needs each HTML/JS
  // entry's resolved jsFile + the set of CSS chunks reachable through its
  // import graph — emit a slim version next to the full manifest and have
  // the worker import that.
  const ssrManifestPlugin = () => ({
    name: "ssr-manifest",
    apply: "build",
    closeBundle() {
      const manifestPath = resolve(import.meta.dirname, "../dist/frontend/.vite/manifest.json")
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
      const resolveEntry = (entryKey) => {
        const entry = manifest[entryKey]
        const jsFile = entry?.file || `assets/${entryKey.replace(".html", ".js")}`
        // Walk the import graph to collect every CSS chunk reachable from
        // this entry. An entry may transitively reach several CSS chunks
        // (e.g. a Tailwind chunk + a highlight-theme chunk via different
        // imported components), and the page needs all of them.
        //
        // `visited` tracks manifest keys (strings), not entry objects: that
        // way the cycle guard doesn't rely on the JSON parse cache returning
        // the same object reference on repeated lookups.
        //
        // The same walk collects every JS chunk the entry imports statically,
        // however deep. The page lists them as modulepreload so the browser
        // asks for all of them at once: left to the module graph, each import
        // level costs a round trip before the next one is even known.
        const css = new Set()
        const preload = new Set()
        const visited = new Set()
        const walk = (key) => {
          if (!key || visited.has(key)) return
          visited.add(key)
          const e = manifest[key]
          if (!e) return
          for (const p of e.css || []) css.add(p)
          for (const k of e.imports || []) {
            if (manifest[k]?.file) preload.add(manifest[k].file)
            walk(k)
          }
        }
        walk(entryKey)
        const cssPaths = css.size > 0 ? [...css] : ["assets/style.css"]
        return { jsFile, cssPaths, preloadPaths: [...preload] }
      }
      const slim = {
        "index.html": resolveEntry("index.html"),
        "display.html": resolveEntry("display.html"),
        // Vanilla bootstrap for the /a/<paste> markdown render page.
        "pages/render/markdown.ts": resolveEntry("pages/render/markdown.ts"),
        // Vanilla bootstrap for the /h/<paste> preview page (encrypted pastes).
        "pages/render/htmlPreview.ts": resolveEntry("pages/render/htmlPreview.ts"),
      }
      writeFileSync(
        resolve(import.meta.dirname, "../dist/frontend/.vite/ssr-manifest.json"),
        JSON.stringify(slim, null, 2),
      )
    },
  })

  // Each highlight.js language module declares its own aliases (e.g. js → javascript,
  // py → python). Markdown fences and the editor's `lang` URL param can be any of
  // those aliases, but our per-language glob keys are only canonical filenames, so
  // we'd otherwise fail to load the right chunk. Scan the language sources once at
  // build start and expose alias → canonical as a virtual module.
  const hljsAliasesPlugin = () => {
    const VIRTUAL_ID = "virtual:hljs-aliases"
    const RESOLVED_ID = "\0" + VIRTUAL_ID
    return {
      name: "hljs-aliases",
      resolveId(id) {
        if (id === VIRTUAL_ID) return RESOLVED_ID
      },
      load(id) {
        if (id !== RESOLVED_ID) return
        const langDir = resolve(import.meta.dirname, "../node_modules/highlight.js/lib/languages")
        const aliases = {}
        for (const f of readdirSync(langDir).sort()) {
          if (!f.endsWith(".js") || f.endsWith(".js.js")) continue
          const canonical = f.slice(0, -3)
          const src = readFileSync(resolve(langDir, f), "utf8")
          // Take the LAST `aliases:` declaration in the file: some modules
          // (e.g. typescript.js) define a base language inline and then
          // overwrite `name` + `aliases` later (Object.assign(..., { name:
          // 'TypeScript', aliases: ['ts', ...] })). The runtime sees the
          // final mutation, so we must too — otherwise `js` ends up pointing
          // at typescript instead of javascript.
          //
          // Require the match to look like a real object property — preceded
          // by `,` or `{` — so a stray `aliases: [...]` inside a comment or
          // string literal in a future upstream version doesn't poison the
          // map.
          const matches = [...src.matchAll(/[,{]\s*aliases:\s*\[([^\]]+)\]/g)]
          if (!matches.length) continue
          for (const raw of matches[matches.length - 1][1].split(",")) {
            const a = raw.replace(/['"]/g, "").trim()
            if (a) aliases[a] = canonical
          }
        }
        return `export default ${JSON.stringify(aliases)}`
      },
    }
  }

  // The `pb` client and its shell completions, served at /cli/<file> for
  // installing with curl. The script's default endpoint becomes this
  // deployment, so a copy fetched from it works without PB_DOMAIN.
  const cliScriptsPlugin = () => ({
    name: "cli-scripts",
    apply: "build",
    generateBundle() {
      const scriptsDir = resolve(import.meta.dirname, "../scripts")
      const domainLine = /^DEFAULT_DOMAIN = ".*"$/m
      const pb = readFileSync(resolve(scriptsDir, "pb"), "utf8")
      if (!domainLine.test(pb)) throw new Error("scripts/pb: no DEFAULT_DOMAIN line to point at this deployment")
      this.emitFile({
        type: "asset",
        fileName: "cli/pb",
        source: pb.replace(domainLine, `DEFAULT_DOMAIN = ${JSON.stringify(vars.DEPLOY_URL)}`),
      })
      for (const f of ["_pb", "pb.fish"]) {
        this.emitFile({ type: "asset", fileName: `cli/${f}`, source: readFileSync(resolve(scriptsDir, f), "utf8") })
      }
    },
  })

  return {
    plugins: [
      react(),
      tailwindcss(),
      transformHtmlPlugin(),
      ssrManifestPlugin(),
      hljsAliasesPlugin(),
      cliScriptsPlugin(),
    ],
    define: {
      __WRANGLER_CONFIG__: JSON.stringify(vars),
    },
    server: {
      port: 5173,
    },
    build: {
      manifest: true,
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, "index.html"),
          display: resolve(import.meta.dirname, "display.html"),
          live: resolve(import.meta.dirname, "live.html"),
          markdown: resolve(import.meta.dirname, "pages/render/markdown.ts"),
          htmlPreview: resolve(import.meta.dirname, "pages/render/htmlPreview.ts"),
        },
      },
    },
  }
})
