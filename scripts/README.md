# Scripts of pastebin-worker

This directory contains a set of scripts that facilitate the usage and development of pastebin-worker.

## `pb`: paste things on command line

This is a wrapper script to make it easier to use our pastebin.

**Requirements**: `python3` (>=3.9) with the `requests` package available.

The `cryptography` package is required for client-side encryption, which `post` and `update` use by default, and for fetching an encrypted paste with `get`. Without it, upload with `-u/--unencrypted`.

**Installation**: download `pb` to your `PATH` and give it execution permission. For example:

```shell
$ wget https://github.com/SharzyL/pastebin-worker/raw/goshujin/scripts/pb
$ install -Dm755 pb ~/.local/bin
```

By default the script will use the instance on `https://shz.al`, you can either modify the script itself, or specify the `PB_DOMAIN` environment variable to use other instances.

Each deployment also serves the script and its completions at `/cli/pb`, `/cli/_pb` and `/cli/pb.fish`, with the script's default instance set to that deployment:

```shell
$ curl --create-dirs -o ~/.local/bin/pb https://shz.al/cli/pb && chmod +x ~/.local/bin/pb
```

**History**: every successful post, update and delete is recorded in `$XDG_STATE_HOME/pb/history.jsonl` (by default `~/.local/state/pb/history.jsonl`), one JSON object per line, together with the endpoint, so that `update`, `get` and `delete` can find a paste's password and key by its name. The file holds passwords and keys, so it is only readable by you. Older versions of `pb` kept a `~/.config/pb_hist` file instead; import it with `pb history migrate`.

**Zsh completion**: download `_pb` in a folder within your zsh `fpath`

**fish completion**: download `pb.fish` in a folder within your fish `fish_complete_path`

**Usage**:

```text
$ pb -h
Usage:
  pb [-h|--help]
    print this help message

  pb [p|post] [OPTIONS]
    upload your text to pastebin, if neither '-f FILE' nor '-c CONTENT' are
    given, read the paste from stdin.

  pb [u|update] [OPTIONS] NAME[:PASSWD]|URL
    Update your text to pastebin, if neither '-f FILE' nor '-c CONTENT' are
    given, read the paste from stdin. If 'PASSWD' is not given, try to read
    password from the history file.

  pb [g|get] [OPTIONS] NAME[.EXT]|URL
    fetch the paste with name 'NAME' and extension 'EXT'

    get, update and delete also accept a URL of the paste, such as its
    display URL https://shz.al/d/NAME#KEY or its manage URL: the endpoint,
    name, password and key are taken from it, and role prefixes such as /d/
    and /a/ are ignored

  pb [d|delete] [OPTIONS] NAME[:PASSWD]|URL
    delete the paste with name 'NAME'. If 'PASSWD' is not given, try to read
    password from the history file.

  pb [l|list] [OPTIONS]
    list the pastes in the history file that are on the current endpoint and
    neither deleted nor expired, most recently touched first

  pb history migrate [FILE]
    import the history file of older pb versions (default:
    ~/.config/pb_hist) into the current one, as pastes on the current endpoint

  pb history prune
    remove the records of deleted and expired pastes from the history file

Options:
  post options:
    -c, --content CONTENT   the content of the paste
    -e, --expire SECONDS    the expiration time of the paste (in seconds)
    -n, --name NAME         the name of the paste
    -s, --passwd PASSWD     the password
    -p, --private           make the generated paste name longer for better privacy
    -x, --clip              clip the url to the clipboard
    -u, --unencrypted       upload without client-side encryption. By default
                            the paste is encrypted with a fresh AES-GCM key,
                            the key is recorded in the history file, and the
                            decryption URL is printed as `decryptionUrl` in
                            the response (the server response itself never
                            contains the key)
    -E, --encrypt           client-side encrypt (the default, kept for
                            compatibility)
    -F, --filename NAME     override the filename stored with the paste
                            (defaults to the basename of the source file, if any)

  update options:
    -f, --file FILE         read the paste from file
    -c, --content CONTENT   the content of the paste
    -e, --expire SECONDS    the expiration time of the paste (in seconds)
    -s, --passwd PASSWD     the password
    -x, --clip              clip the url to the clipboard
    -u, --unencrypted       upload without client-side encryption; by default
                            the paste is re-encrypted with a fresh AES-GCM key
    -E, --encrypt           client-side encrypt (the default, kept for
                            compatibility)
    -F, --filename NAME     override the filename stored with the paste

  get options:
    -o, --output FILE       output the paste in file 'FILE'
    -u, --url               make a 302 URL redirection
    --meta                  fetch /m/<name> metadata as pretty JSON
    -K, --key KEY           decryption key (overrides history lookup).
                            Only used when the paste is encrypted
    --no-decrypt            do not decrypt encrypted pastes;
                            write raw ciphertext (iv || ct || tag) instead
    --save [DIR]            save the paste under DIR using the server-provided
                            filename. DIR defaults to the current directory and
                            is created if missing. Falls back to the paste name
                            when the server has no filename
    -f, --force             with --save, overwrite an existing file without
                            prompting (non-interactive callers must pass -f
                            to overwrite). Also bypasses the binary-output
                            guard: pb refuses to dump binary content to a
                            terminal (NUL byte detected) unless -f is given;
                            piping to another process or using -o/--save
                            always works

  delete options:
    none

  list options:
    -a, --all               include deleted and expired pastes
    --all-endpoints         include pastes on other endpoints
    --json                  print one JSON object per paste
    --names                 print paste names only (used by shell completions)

  general options:
    -v, --verbose           log the planned request (method, URL, fields)
    -d, --dry               do a dry run, sending no HTTP request at all
```
