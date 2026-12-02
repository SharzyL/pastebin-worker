# Pastebin Worker

A pastebin running on Cloudflare Workers. Visit {{BASE_URL}} in a browser for the full UI, or use
`curl` from the terminal.

## Quick start

```shell
$ curl -Fc='hello, world' {{BASE_URL}}        # upload text
$ curl -Fc=@file.txt      {{BASE_URL}}        # upload a file
$ echo 'hello' | curl -Fc=@- {{BASE_URL}}     # upload from stdin
```

The response includes a `url` to share and a `manageUrl` for updates and
deletion.

## Command-line client

`pb` encrypts pastes on the client by default, remembers the password and key
of each upload, and splits large files. It needs `python3` (>= 3.9) with
`requests`, and `cryptography` for encryption.

```shell
$ curl --create-dirs -o ~/.local/bin/pb {{BASE_URL}}/cli/pb && chmod +x ~/.local/bin/pb
$ pb -h
```

Upload with `pb p` (short for `pb post`) and fetch with `pb g` (`pb get`):

```shell
$ pb p -c 'hello, world'          # upload text, encrypted
$ pb p panty.jpg                  # upload a file, stored with its filename
$ echo 'hello' | pb p -e 2h       # upload from stdin, expiring in 2 hours
$ pb p -u -c 'kawaii'             # upload without encryption, readable with plain curl
$ pb g sCMi                       # print a paste, decrypted with the key from history
$ pb g {{BASE_URL}}/d/sCMi#<key>  # any paste URL works; the endpoint and key come from it
$ pb g sCMi --save                # save it under the server-provided filename
```

An encrypted upload prints a `decryptionUrl` next to `url`: share that one,
since the key after `#` never reaches the server and `url` alone returns only
ciphertext. `pb -h` lists `update`, `delete`, `list` and the other options.

## More Docs

Usage

```shell
$ curl {{BASE_URL}}/doc/curl.md           # comprehensive curl usage
$ curl {{BASE_URL}}/doc/api.md            # HTTP API reference
$ curl {{BASE_URL}}/doc/skill.md          # AI agent skill (concise, ready to feed into a coding agent)
```

Details

```shell
$ curl {{BASE_URL}}/doc/paste-crypto.md   # cryptography of encrypted pastes
$ curl {{BASE_URL}}/doc/live-crypto.md    # cryptography of the live pastebin
$ curl {{BASE_URL}}/doc/tos.md            # terms of service
```

Source: {{REPO}}
