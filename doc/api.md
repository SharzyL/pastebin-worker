# HTTP API Reference

## GET `/`

Return the index page.

## **GET** `/<name>[.<ext>]` or `/<name>/<filename>`

Fetch the paste with name `<name>`. By default, it will return the raw content of the paste.

The `Content-Type` header is set to the mime type inferred from the filename of the paste, or `text/plain;charset=UTF-8` if no filename is present. If `<ext>` is given, the worker will infer mime-type from `<ext>` and change `Content-Type`. If the paste is uploaded with a filename, the worker will infer mime-type from the filename. This method accepts the following query string parameters:

The `Content-Disposition` header is set to `inline` by default. But can be overriden by `?a` query string. If the paste is uploaded with filename, or `<filename>` is set in given request URL, `Content-Disposition` is appended with `filename*` indicating the filename. If the paste is encrypted, the filename is appended with `.encrypted` suffix.

If the paste is encrypted, an `X-PB-Encryption-Scheme` header will be set to the encryption scheme. An `X-PB-Decrypted-Content-Type` header is also set to the mime type that the decrypted content would have (inferred from the same sources as `Content-Type` but ignoring the encryption-induced `application/octet-stream` fallback), so clients can decide how to render the plaintext without an extra round trip.

If the paste is uploaded with a `lang` parameter, an `X-PB-Highlight-Language` header will be set to the highlight language.

If the deployment stores the paste compressed and the request has `Accept-Encoding: gzip`, the stored content is returned with `Content-Encoding: gzip`, and `Vary: Accept-Encoding` is set. `Content-Length` of a `HEAD` request is always the size of the paste itself.

- `?a=`: optional. Set `Content-Disposition` to `attachment` if present.

- `?mime=<mime>`: optional. Specify the mime-type, suppressing the effect of `<ext>`. No effect if `lang` is specified (in which case the mime-type is always `text/html`). A value that is not a well-formed `type/subtype`, or that is a document type (see below), is replaced by `text/plain;charset=UTF-8`.

Examples: `GET /abcd?lang=js`, `GET /abcd?mime=application/json`.

A raw paste may carry markup and scripts whatever its type, so the response always has `X-Content-Type-Options: nosniff`, and unless the type is plain media (`image/*`, `audio/*`, `video/*`, `font/*` except the `+xml` ones such as SVG, and `application/pdf`) it has `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals`: rendered as a document, the paste runs in an opaque origin with no access to this site's cookies, storage or credentials. Note that `nosniff` makes browsers refuse a `text/plain` paste as a script or stylesheet; use `/<name>.js`, `/<name>.css` or `?mime=` for those.

Document types (`text/html`, `text/xml`, `application/xml`, `text/xsl` and every `*/*+xml` type such as `application/xhtml+xml` or `application/rss+xml`) and the types in `DISALLOWED_MIME_FOR_PASTE` of `wrangler.toml` (by default the `m3u` playlist types) are served as `text/plain;charset=UTF-8` instead, so a raw URL never shows up as a web page. SVG stays `image/svg+xml`, so that `<img>` keeps working; opened directly, it runs in the sandbox like everything else. To render an HTML paste in a browser, use `/h/<name>`.

If error occurs, the worker returns status code different from `200`:

- `404`: the paste of given name is not found.
- `500`: unexpected exception. You may report this to the author to give it a fix.

## GET `/<name>:<passwd>`

Return the web page to edit the paste of name `<name>` and password `<passwd>`.

If error occurs, the worker returns status code different from `200`:

- `404`: the paste of given name is not found.
- `500`: unexpected exception. You may report this to the author to give it a fix.

## GET `/u/<name>`

Redirect to the URL recorded in the paste of name `<name>`.

If error occurs, the worker returns status code different from `302`:

- `404`: the paste of given name is not found.
- `500`: unexpected exception. You may report this to the author to give it a fix.

## **GET** `/d/<name>[.<ext>]` or `/d/<name>/<filename>`

Return the web page that will display the content of the paste of name `<name>`. If the paste is encrypted, a key can be appended to the URL to decrypt the paste of name `<name>` in browser.

The page names its own address in a `<link rel="canonical">` and an `og:url` meta tag: `{{BASE_URL}}/d/<name>[.<ext>]`, keeping the extension (it picks the highlight language) but not the filename form or the query.

If error occurs, the worker returns status code different from `200`:

- `404`: the paste of given name is not found.
- `500`: unexpected exception. You may report this to the author to give it a fix.

## **GET** `/h/<name>[.<ext>]` or `/h/<name>/<filename>`

Return the preview page of the paste of name `<name>`: a header naming the site, a warning listing what the paste can and cannot do, and, once the viewer agrees, the paste rendered below the header in a sandboxed iframe. Nothing of the paste is loaded before that. The browser fetches `/<name>[.<ext>]` with the same query string, decrypts it if the paste is encrypted (with a key appended to the URL like for `/d/<name>`), takes the page title from an HTML paste for the browser tab, and puts the content in the frame: HTML as `srcdoc` (with `about:srcdoc` as its base URL, so links to its own sections such as `#intro` work, while relative URLs to this site do not: link to other pastes by their full URL), other document types from the raw URL itself, or, when encrypted, from a `data:` URL of the rendered type. The paste runs in an opaque origin and cannot reach the header, this site's data, or navigate the page away.

The preview always renders a document. A `?mime=`, `<ext>` or `<filename>` in the URL is taken as is. Without one, the uploaded filename decides if it names a document type (HTML, SVG, XML and the like); otherwise the paste is rendered as `text/html`, so `/h/<name>` of a paste uploaded without a filename shows it as HTML.

If error occurs, the worker returns status code different from `200`:

- `404`: the paste of given name is not found.
- `500`: unexpected exception. You may report this to the author to give it a fix.

## GET `/m/<name>`

Get the metadata of the paste of name `<name>`.

If error occurs, the worker returns status code different from `200`:

- `404`: the paste of given name is not found.
- `500`: unexpected exception. You may report this to the author to give it a fix.

The response body is a JSON object, for example:

```json
{
  "lastModifiedAt": "2025-05-05T10:33:06.114Z",
  "createdAt": "2025-05-01T10:33:06.114Z",
  "expireAt": "2025-05-08T10:33:06.114Z",
  "sizeBytes": 4096,
  "location": "KV",
  "filename": "a.jpg",
  "highlightLanguage": "rust",
  "encryptionScheme": "AES-GCM"
}
```

Explanation of the fields:

- `lastModifiedAt`: String. An ISO String representing the last modification time of the paste.
- `expireAt`: String. An ISO String representing when the paste will expire.
- `createdAt`: String. An ISO String representing when the paste was created.
- `sizeBytes`: Integer. The size of the content of the paste in bytes.
- `filename`: Optional string. The file name of the paste.
- `location`: String, either "KV" or "R2". Representing whether the paste content is stored in Cloudflare KV storage or R2 object storage.
- `highlightLanguage`: Optional string. The syntax highlighting language uploaded with the `lang` form field.
- `encryptionScheme`: Optional string. Currently only "AES-GCM" is possible. The encryption scheme used to encrypt the paste.
- `compressedBy`: Optional string. Currently only "gzip" is possible. Present if the deployment stores the paste compressed (see `COMPRESS_PASTE`).
- `storedBytes`: Optional integer. The size of the stored, compressed content in bytes, present along with `compressedBy`. `sizeBytes` is always the size of the paste itself.

## GET `/a/<name>`

Return the HTML converted from the markdown file stored in the paste of name `<name>`. The markdown conversion follows GitHub Flavored Markdown (GFM) Spec, supported by [remark-gfm](https://github.com/remarkjs/remark-gfm).

Syntax highlighting is supported by [prism.js](https://prismjs.com/). LaTeX mathematics is supported by [MathJax](https://www.mathjax.org).

The page names its own address, `{{BASE_URL}}/a/<name>`, in a `<link rel="canonical">` and an `og:url` meta tag, so that crawlers and link previews refer to it rather than to the raw paste.

If the paste is encrypted, the server cannot read it, so it returns a page without content, and the browser fetches the paste, decrypts it with the key in the URL fragment, and renders it. Open it as `/a/<name>#<key>`, or as `/a/<name>#<key>:<section>` to jump to the heading with id `<section>` (percent-encoded). Links inside the rendered page keep the key in the same way. See [{{BASE_URL}}/doc/paste-crypto]({{BASE_URL}}/doc/paste-crypto).

If error occurs, the worker returns status code different from `200`:

- `404`: the paste of given name is not found.
- `500`: unexpected exception. You may report this to the author to give it a fix.

Usage example:

```md
# Header 1

This is the content of `test.md`

<script>
alert("Script should be removed")
</script>

## Header 2

| abc | defghi |
| :-: | -----: |
| bar |    baz |

**Bold**, `Monospace`, _Italics_, ~~Strikethrough~~, [URL](https://github.com)

- A
- A1
- A2
- B

![Panty](https://shz.al/~panty.jpg)

1. first
2. second

> Quotation

$$
\int_{-\infty}^{\infty} e^{-x^2} = \sqrt{\pi}
$$
```

## **HEAD** `/*`

Request a paste without returning the body. It accepts same parameters as all `GET` requests, and returns the same `Content-Type`, `Content-Disposition`, `Content-Length` and cache control headers with the corresponding `GET` request. Note that the `Content-Length` with `/a/<name>`, `?lang=<lang>` is the length of the paste instead of the length of the actual HTML page.

## **POST** `/`

Upload your paste. It accept parameters in form-data:

- `c`: mandatory. The **content** of your paste, text or binary. The maximum allowed size is set by the deployment (`R2_MAX_ALLOWED`). The `filename` in its `Content-Disposition` will be present when fetching the paste. Note that a single Cloudflare Workers request body is capped at 100 MB — request bodies larger than that are rejected by the platform with HTTP `413 Payload Too Large` before the worker is invoked. For larger files, use the official web UI at `/` or the [`pb`]({{BASE_URL}}/index.md) CLI, which transparently chunk the content via the multipart-upload endpoints.

- `e`: optional. The **expiration** time of the paste. After this period of time, the paste is permanently deleted. It should be an integer or a float point number suffixed with an optional unit (seconds by default). Supported units: `s` (seconds), `m` (minutes), `h` (hours), `d` (days). For example, `360.25` means 360.25 seconds, and `25d` means 25 days. The actual expiration might be shorter than specified expiration due to limitations imposed by the administrator. If unspecified, a default expiration time setting is used.

- `s`: optional. The **password** which allows you to modify and delete the paste. If not specified, the worker will generate a random string as password.

- `n`: optional. The customized **name** of your paste. If not specified, the worker will generate a random string (4 characters by default) as the name. You need to prefix the name with `~` when fetching the paste of customized name. The name is at least 3 characters long, consisting of alphabet, digits and characters in `+_-[]*$@,;`.

- `p`: optional. The flag of **private mode**. If specified to any value, the name of the paste is as long as 24 characters. No effect if `n` is used.

- `encryption-scheme`: optional. The encryption scheme used in the uploaded paste. It will be returned as `X-PB-Encryption-Scheme` header on fetching paste. Note that this is not the encryption scheme that the backend will perform. See [{{BASE_URL}}/doc/paste-crypto]({{BASE_URL}}/doc/paste-crypto) for how clients encrypt pastes.

- `lang`: optional. The language of the uploaded paste for syntax highlighting. Should be a lower-case name of language listed in [highlight.js documentation](https://github.com/highlightjs/highlight.js/blob/main/SUPPORTED_LANGUAGES.md). This will be returned as `X-PB-Highlight-Language` header on fetching paste.

`POST` method returns a JSON string by default, if no error occurs, for example:

```json
{
  "lastModifiedAt": "2026-11-10T03:08:13.000Z",
  "createdAt": "2026-11-10T03:08:13.000Z",
  "expireAt": "2026-11-17T03:08:13.000Z",
  "sizeBytes": 4096,
  "location": "KV",
  "filename": "a.jpg",
  "highlightLanguage": "rust",
  "encryptionScheme": "AES-GCM",
  "url": "{{BASE_URL}}/abcd",
  "manageUrl": "{{BASE_URL}}/abcd:x7wkFAHpyspi2PcxRaN7Shrh",
  "expirationSeconds": 604800
}
```

Explanation of the fields:

- `url`: String. The URL to fetch the paste. When using a customized name, it looks like `https://shz.al/~myname`.
- `manageUrl`: String. The URL to update and delete the paste, which is `url` suffixed by `:` and the password.
- `expirationSeconds`: Number. The expiration seconds.

The remaining fields mirror the [`GET /m/<name>`](#get-mname) metadata response: `lastModifiedAt`, `createdAt`, `expireAt`, `sizeBytes`, `location`, and the optional `filename`, `highlightLanguage`, `encryptionScheme`.

If error occurs, the worker returns status code different from `200`:

- `400`: your request is in bad format.
- `401`: the deployment requires HTTP basic auth and the request has none, or a wrong one.
- `403`: the deployment requires HTTP basic auth and the request is marked cross-site by the browser (`Sec-Fetch-Site: cross-site`), see the README.
- `409`: the name is already used.
- `413`: the request body exceeds Cloudflare's 100 MB per-request cap (returned by the platform before the worker runs), or the content exceeds the deployment's `R2_MAX_ALLOWED`.
- `500`: unexpected exception. You may report this to the author to give it a fix.

## **PUT** `/<name>:<passwd>`

Update your paste of the name `<name>` and password `<passwd>`. It accepts all the same form-data fields as `POST` (`c`, `e`, `s`, `lang`, `encryption-scheme`) **except** `n` (the name cannot be changed; supplying it returns `400`) and `p` (silently ignored). When `e` is supplied, the expiration is recalculated from the update time.

The returning of `PUT` method is the same as `POST` method.

If error occurs, the worker returns status code different from `200`:

- `400`: your request is in bad format.
- `403`: your password is not correct.
- `404`: the paste of given name is not found.
- `413`: the request body exceeds Cloudflare's 100 MB per-request cap (returned by the platform before the worker runs), or the content exceeds the deployment's `R2_MAX_ALLOWED`.
- `500`: unexpected exception. You may report this to the author to give it a fix.

## DELETE `/<name>:<passwd>`

Delete the paste of name `<name>` and password `<passwd>`. It may take seconds to synchronize the deletion globally.

If error occurs, the worker returns status code different from `200`:

- `403`: your password is not correct.
- `404`: the paste of given name is not found.
- `500`: unexpected exception. You may report this to the author to give it a fix.

## GET `/live`

Return the live pastebin page. Everyone who opens the same `/live#<key>` URL joins one channel, where posts (text with an optional filename and highlight language, or files up to 10 MiB) show up on every open page immediately. `<key>` is 32 random bytes in base64 (with `/` replaced by `_` and padding removed); a fresh one is generated if the fragment is empty.

The key never reaches the server. Each open page makes an ephemeral key pair, exchanges public keys with the other pages in the channel, and encrypts every post separately for the pages that are open at the time, so a recorded post cannot be decrypted later even with the link. Nothing is stored anywhere: a page only shows posts made while it is open. See [{{BASE_URL}}/doc/live-crypto]({{BASE_URL}}/doc/live-crypto) for the cryptographic design and its analysis.

Nicknames are not authenticated: anyone with the link can post under any nickname and timestamp. Since posts come from other people, the page treats them as untrusted: markdown is sanitized more strictly than on `/a/<name>` (no custom classes, ids, form controls or remote images), text over 512 KiB and images other than PNG, JPEG, GIF, WebP, AVIF and BMP (including SVG) are only offered for download.

`/live` takes precedence over a paste named `live`, which can still be read through `/d/live` or `/m/live`. Random paste names never collide with it. If `BASIC_AUTH` is configured, both `/live` and `/live/ws/<channel-id>` require it.

## GET `/live/ws/<channel-id>`

WebSocket endpoint that relays posts between peers in the channel `<channel-id>`, which must be 32 lowercase hex characters.

- Binary frames carry key exchange messages and posts. A frame sent by a client is forwarded as is to all other peers in the channel. The server cannot read it; the format is described in [{{BASE_URL}}/doc/live-crypto]({{BASE_URL}}/doc/live-crypto).
- Text frames sent by the server are control messages: `{"t":"peers","n":<count>}` whenever someone joins or leaves, and `{"t":"error","msg":...}` when a frame is dropped. A text frame `ping` sent by a client is answered with `pong`; other text frames from clients are dropped.

A post body is at most 10 MiB, and frames larger than that plus 64 KiB close the connection with code `1009`. Frames are rate limited by size, both per connection (24 MiB burst, then 1 MiB/s) and per channel (48 MiB burst, then 4 MiB/s); frames over the limit are dropped with an error message.

If error occurs, the worker returns status code different from `101`:

- `400`: the channel id is illegal.
- `426`: the request is not a WebSocket upgrade.
- `503`: the channel already has 64 peers.
