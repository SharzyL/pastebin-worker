# Live Pastebin Cryptography

This document describes how the live pastebin at [{{BASE_URL}}/live]({{BASE_URL}}/live) encrypts posts, and what that does and does not protect against. The implementation is in `frontend/utils/live.ts` and `frontend/utils/liveSession.ts`; the server side (`worker/live.ts`) is a relay that never sees a key. The encryption of ordinary pastes is described in [{{BASE_URL}}/doc/paste-crypto]({{BASE_URL}}/doc/paste-crypto).

## Goals

- **Confidentiality against the server.** The relay, and anyone who can read its traffic or logs, learns nothing about the content of posts.
- **Forward secrecy.** A post recorded while it was relayed cannot be decrypted later, even by someone who then learns the channel link, once the pages that sent and received it are closed or have reconnected.
- **Post-quantum security.** The above holds even if that someone also has a large quantum computer.
- **Posts reach the pages that are online.** A post is readable only by the pages that completed the key exchange before it was sent. Nothing is stored.

Nicknames are deliberately **not** authenticated: anyone in the channel can post under any name, so no part of the design tries to bind a post to a person.

## Limitations

- **The page is served by the same server.** An operator who wants to read posts can serve a page that sends the channel link and the plaintext elsewhere. End-to-end encryption delivered by a website protects against a server that is honest when the page is loaded, and against later leaks of its logs and recordings; it cannot protect against a server that is malicious at that time.
- **Device compromise** while the page is open exposes everything shown on it.
- Participants can copy, save or screenshot posts.
- **The key exchange is not in WebCrypto.** Browsers offer no post-quantum key exchange yet, so it runs in JavaScript ([`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum)). That library has not been independently audited and does not promise constant-time execution, and its private keys are ordinary bytes that any script on the page can read, unlike non-extractable WebCrypto keys. See [primitives](#primitives).

## Notation

- $a \Vert b$ is concatenation, $a[i..j)$ is a byte range, $\varepsilon$ is the empty string, and $v \leftarrow_R V$ picks $v$ uniformly at random from $V$.
- $\mathsf{H}$ is SHA-256, $\mathsf{HMAC}_K$ is HMAC-SHA256, and $\mathsf{HKDF}(k, s, i)$ is HKDF-SHA256 with input key $k$, salt $s$ and info $i$, producing 32 bytes.
- $\mathsf{KEM}$ is X-Wing, a hybrid of ML-KEM-768 and X25519: $(\mathit{ek}, \mathit{dk}) \leftarrow \mathsf{KeyGen}()$ makes a key pair, $(c, k) \leftarrow \mathsf{Encaps}(\mathit{ek})$ makes a ciphertext $c$ that carries a fresh 32-byte secret $k$ to the holder of $\mathit{dk}$, and $k = \mathsf{Decaps}(\mathit{dk}, c)$ recovers it. A ciphertext made for another key decapsulates to an unrelated secret rather than an error.
- $\mathsf{Seal}_K(m; a) = \mathsf{iv} \Vert \mathsf{AES\text{-}GCM}_K(\mathsf{iv}, m, a)$ with a fresh $\mathsf{iv} \leftarrow_R \{0,1\}^{96}$ and additional data $a$. $\mathsf{Open}_K$ reverses it and fails if the tag does not match.
- Fixed strings are written as $\textsf{“pb-live-…”}$; when identifiers follow a fixed string in the encoding, they are separated by `|`.

## Opening a channel

### The channel link

When someone opens `/live` with an empty fragment, the page picks a channel secret $S \leftarrow_R \{0,1\}^{256}$ and rewrites the URL to `/live#<S>`, with $S$ in base64 (`/` replaced by `_`, no padding). Sharing that URL is how people are invited. The fragment is never sent to the server.

Every page with the link derives three values from $S$:

$$
\begin{aligned}
\mathsf{channelId} &= \mathsf{HKDF}(S, \varepsilon, \textsf{“pb-live-room-v1”})[0..16) \\
K_\text{channel} &= \mathsf{HKDF}(S, \varepsilon, \textsf{“pb-live-key-v1”}) \\
\mathsf{psk} &= \mathsf{HKDF}(S, \varepsilon, \textsf{“pb-live-psk-v2”})
\end{aligned}
$$

- $\mathsf{channelId}$, hex encoded, is the only one that leaves the browser: the page connects to `/live/ws/<channelId>`, and the server puts all connections with the same id in one channel.
- $K_\text{channel}$ is an AES-256-GCM key that encrypts the outer layer of every frame, so the server cannot see who talks to whom.
- $\mathsf{psk}$ is mixed into every pairwise key below, so that knowing the public keys of a pair is not enough to compute its keys.

The three outputs are independent, so the server learns nothing about $K_\text{channel}$ or $\mathsf{psk}$ from $\mathsf{channelId}$.

The label $\textsf{“pb-live-room-v1”}$ comes from when channels were called rooms. Changing it would change every derived value, so it is kept for links shared before the rename.

### Connecting

Every WebSocket connection, including every reconnect, begins a new session. For a page A:

$$
(\mathit{ek}_A, \mathit{dk}_A) \leftarrow \mathsf{KeyGen}(), \quad \mathsf{sid}_A = \mathsf{H}(\mathit{ek}_A)[0..16), \quad n_A \leftarrow_R \{0,1\}^{128}, \quad \mathsf{seq}_A = 0
$$

- $\mathit{dk}_A$ is a 32-byte seed held only by the session object, so it is gone once the session is dropped.
- $\mathit{ek}_A$ is 1216 bytes, and $\mathsf{sid}_A$, the session id, is hex encoded.
- $n_A$ is a challenge that other peers must answer to prove they are online.
- $\mathsf{seq}_A$ increases with every proof and alive frame A sends, so receivers can tell old frames from new ones.

### Frames

From now on, everything passes through the relay as binary frames of the same shape:

$$
\mathsf{frame} = \mathsf{len}(o) \Vert o \Vert b, \qquad o = \mathsf{Seal}_{K_\text{channel}}(\mathsf{msg}; \varepsilon)
$$

where $\mathsf{len}$ is a 4-byte big-endian length, $\mathsf{msg}$ is a JSON control message (listed in the [message reference](#message-reference)), and the body $b$ is only present in posts. The server forwards each frame to every other connection in the channel and sees nothing but its size.

## Joining

Suppose B and C are in the channel and A connects.

1. A sends $\mathsf{hello}(\mathit{ek}_A, n_A)$.
2. B receives it. If $\mathsf{sid}_A$ is new, B encapsulates a secret to A, $(c_{BA}, k) \leftarrow \mathsf{Encaps}(\mathit{ek}_A)$ (this fails, and B ignores the hello, if $\mathit{ek}_A$ is malformed), and derives two pairwise keys:

   $$
   \begin{aligned}
   T_{AB} &= \mathsf{H}(\mathit{ek}_A \Vert \mathit{ek}_B \Vert c_{BA}) \\
   K^\text{wrap}_{AB} &= \mathsf{HKDF}(k, \mathsf{psk}, \textsf{“pb-live-pair-wrap-v3”} \Vert T_{AB}) \\
   K^\text{proof}_{AB} &= \mathsf{HKDF}(k, \mathsf{psk}, \textsf{“pb-live-pair-proof-v3”} \Vert T_{AB})
   \end{aligned}
   $$

   $K^\text{wrap}_{AB}$ is an AES-256-GCM key for wrapping content keys, and $K^\text{proof}_{AB}$ an HMAC key for proofs. $T_{AB}$ lists the public key of the decapsulating side first, then that of the encapsulating side, then the ciphertext, so the keys belong to this exchange only. It is a hash because WebCrypto limits the HKDF info to 1024 bytes.

   B records A as **pending** and answers with $\mathsf{proof}(\mathit{ek}_B, n_B, \mathsf{seq}_B, \mathsf{sid}*A, \pi*{B \to A}, c_{BA})$, where a proof from P to Q is

   $$
   \pi_{P \to Q} = \mathsf{HMAC}_{K^\text{proof}_{PQ}}(\textsf{“pb-live-proof-v3”} \Vert \mathsf{sid}_P \Vert \mathsf{sid}_Q \Vert n_Q \Vert n_P)
   $$

   C does the same.

3. A receives B's proof. It computes $k = \mathsf{Decaps}(\mathit{dk}_A, c_{BA})$, derives the same pairwise keys, and checks $\pi_{B \to A}$. The proof covers $n_A$, which A has just picked, so it was made just now by someone who knows $k$ and $\mathsf{psk}$. A marks B as **confirmed**, and since it has not sent B a proof yet, it answers with $\mathsf{proof}(\mathit{ek}_A, n_A, \mathsf{seq}_A, \mathsf{sid}_B, \pi_{A \to B})$, without a ciphertext.
4. B checks $\pi_{A \to B}$, which covers $n_B$. Only the holder of $\mathit{dk}_A$ could recover $k$, so A holds its private key right now. B marks A as confirmed.

A and C go through the same steps. The rule on both sides is the same: **a peer is confirmed when it sends a valid proof over my challenge.** Each side sends one proof to each peer, or two when pages join at the same time (below). Proofs addressed to another session, and proofs whose sequence number is not above the last one seen from that peer, are ignored.

### Joining at the same time

A KEM works in one direction, so the two sides must agree on one ciphertext. Normally only the side that receives a hello encapsulates. When A and B connect at the same time, each may receive the hello of the other before any proof, and both encapsulate: A sends $c_{AB}$ and B sends $c_{BA}$, each with a proof under its own keys. The proofs cross on the wire. The rule is that **the ciphertext of the session with the smaller id wins**. Say $\mathsf{sid}_A < \mathsf{sid}_B$:

- A keeps the keys from $c_{AB}$, so B's proof, made under the keys from $c_{BA}$, fails to verify and is ignored.
- B sees a ciphertext from a session with a smaller id while its own keys come from its own ciphertext. It decapsulates $c_{AB}$, checks A's proof under the resulting keys, and only if that succeeds replaces its keys, confirms A, and sends a new proof without a ciphertext.
- A checks that proof under the keys from $c_{AB}$ and confirms B.

A peer is only confirmed with keys that both sides use, so posts never go out under keys the other side discards.

The page shows "N online", where N is 1 plus the number of confirmed peers, rather than the connection count reported by the server.

## Posting

Now A posts. With $p$ the post plaintext and $\mathcal{P}$ the peers A has confirmed at that moment:

$$
\begin{aligned}
\mathsf{CK} &\leftarrow_R \{0,1\}^{256} \\
b &= \mathsf{Seal}_{\mathsf{CK}}(p;\ \textsf{“pb-live-body-v3”}) \\
w_P &= \mathsf{Seal}_{K^\text{wrap}_{AP}}(\mathsf{CK};\ \textsf{“pb-live-wrap-v3”} \Vert \mathsf{sid}_A \Vert \mathsf{sid}_P) \quad \text{for each } P \in \mathcal{P}
\end{aligned}
$$

A sends $\mathsf{post}(\mathsf{sid}_A, \{(\mathsf{sid}_P, w_P)\}_{P \in \mathcal{P}})$ with body $b$. The body is encrypted once, whatever the number of recipients, and $\mathsf{CK}$ is used for this post only. The wrapping is done with WebCrypto `wrapKey`, so $\mathsf{CK}$ never needs to be read by scripts. If $\mathcal{P}$ is empty, nobody could read the post, so it is only shown locally and nothing is sent.

B opens the outer layer, finds $w_B$, computes $\mathsf{CK} = \mathsf{Open}_{K^\text{wrap}_{AB}}(w_B)$ as a non-extractable key, and then $p = \mathsf{Open}_{\mathsf{CK}}(b)$. A post with no wrap for B, because it was sent before A confirmed B, is dropped silently. Receiving needs only the pairwise key, which B has had since it handled A's hello or proof. The relay keeps the order of frames from one connection, so a peer's proof always arrives before its posts.

Each wrap adds about 130 bytes to the outer layer, so a post to 63 peers stays well inside the 64 KiB allowance that frames have on top of the 10 MiB body limit.

## Staying and leaving

- Every 30 seconds each page sends $\mathsf{alive}(\mathsf{sid}, \mathsf{seq})$. An alive refreshes a confirmed peer only if its sequence number is above every one seen from that peer, so a replayed alive cannot keep a departed peer listed.
- Peers not refreshed for 75 seconds, confirmed or not, are forgotten.
- On `pagehide` and when leaving the channel, the page sends $\mathsf{bye}(\mathsf{sid})$ and closes the connection, which drops the session and its keys. A page restored from the back/forward cache reconnects with a new session.

## Message reference

Every control message is a JSON object with `v: 3` and a type `t`. Binary fields are encoded in the base64 variant above.

| `t`     | Fields                                                                       | Purpose                                    |
| ------- | ---------------------------------------------------------------------------- | ------------------------------------------ |
| `hello` | `pub` ($\mathit{ek}$), `nonce` ($n$)                                         | announce a new session                     |
| `proof` | `pub`, `nonce`, `seq`, `to` (session id), `tag` ($\pi$), optional `ct` ($c$) | prove knowledge of the pairwise keys       |
| `alive` | `from` (session id), `seq`                                                   | stay in the other peers' lists             |
| `bye`   | `from`                                                                       | leave the channel                          |
| `post`  | `from`, `wraps`: a list of `{to, key}` ($w_P$)                               | the content key wrapped for each recipient |

The post plaintext $p$ is a 4-byte big-endian header length, a JSON header (`id`, `ts`, `author`, `kind`, and optional `filename`, `lang`, `mime`), then the body (UTF-8 text or raw file content).

## Analysis

### Adversaries

| Adversary         | Capabilities                                                                         |
| ----------------- | ------------------------------------------------------------------------------------ |
| Passive server    | Records every frame and connection metadata (IP addresses, timing, sizes)            |
| Active server     | Also drops, delays, replays, injects frames, separates peers, lies about peer counts |
| Late link holder  | Learns $S$ after the fact (chat history, browser history, screenshots)               |
| Channel member    | Legitimately holds $S$ and takes part in the channel                                 |
| Device compromise | Reads the memory or page of a participant                                            |

### Confidentiality against the server

Without $S$, the server cannot open the outer layer under $K_\text{channel}$, and it cannot compute pairwise keys because they depend on $\mathsf{psk}$. An injected hello or proof fails to decrypt. Even if it could insert its own public key or ciphertext, the derived keys $\mathsf{HKDF}(k, \mathsf{psk}, \dots)$ would still be unknown to it. Content is protected under the security of AES-GCM and HKDF.

### Forward secrecy

Consider an adversary who recorded every frame and later learns $S$. It can open every outer layer, and so learns every public key, every ciphertext, every session id, and every list of wrap recipients. To read a post between A and B, it needs $\mathsf{CK}$, so $K^\text{wrap}_{AB}$, so the secret $k$ given only the public keys and the ciphertext. $\mathit{dk}$ and the encapsulation randomness are gone once the pages closed or reconnected. X-Wing is IND-CCA secure as long as either ML-KEM-768 or X25519 is, so with HKDF modelled as a random oracle the post stays confidential even against an adversary with a quantum computer, who breaks X25519 but not ML-KEM.

The forward secrecy window is one connection: while a page is open and connected, its private key and pairwise keys are in memory, and a compromise at that point exposes the posts of that connection. Those posts are on that page anyway. Reconnecting starts a new window.

"Gone" means the browser no longer references the keys. The pairwise keys and content keys are non-extractable WebCrypto keys that scripts cannot read; $\mathit{dk}$ is an ordinary byte array, readable by any script on the page while the session lasts and left for the garbage collector afterwards. Copies of either may survive in process memory until it is reused, in swap, in hibernation images or in crash dumps. This is the same limit that every browser based messenger has.

### A link that leaks during a session

- **Passive eavesdropper with $S$**, such as someone who intercepts the link and records network traffic but never sends or changes anything: it cannot read any post, whether sent before or after it got the link. On the network it sees TLS only. Even given the raw frames the server relays, $S$ only opens their outer layer, which shows public keys, session ids, recipient lists, sizes and times; every pairwise key also needs the secret inside a ciphertext, which takes a private key that never leaves its page. To read posts it must join the channel with the link, and then it appears in everyone's online count.
- **Active server with $S$**: it can replace public keys in hellos and proofs with its own and relay between both sides, a man-in-the-middle that the pages cannot detect without comparing key fingerprints out of band. We do not offer fingerprint comparison, because an operator willing to do this can more easily serve a modified page (see [limitations](#limitations)).

### Channel members

A member can read every post sent while it is confirmed; that is the point of the channel. Compared with a single shared key, it can no longer read posts sent while it was away, even with frames recorded by the server, because those posts have no wrap for it. As decided above, a member can post under any nickname, including the nickname of someone else.

Pairwise keys are symmetric, so B can create a wrap that seems to come from A. Posts are therefore deniable: no recipient can prove to a third party who sent a post.

A proof from the encapsulating side shows that it knows $k$, not that it holds the private key of the public key it sent, since a KEM does not authenticate the sender. A member could therefore answer a hello with the public key, and so the session id, of a session that has left. It would only be confirmed as itself under another id: it holds the link and could have joined anyway, and session ids are not shown to users.

### Replay, injection, and availability

- A **replayed hello** of a departed peer is answered with a ciphertext to its old public key, but nobody can decapsulate it to produce a proof over the fresh challenge, so it stays pending, is never sent posts, and expires after 75 seconds.
- **Replayed proofs and alives** carry old sequence numbers and are ignored.
- A **replayed post** within the same connection is dropped by its message id. After a reconnect, its wraps are for an old session id and cannot be opened.
- A **replayed bye** can only remove a peer that has already left.
- The server can always drop frames, separate peers, or close connections. These attacks only affect availability. The count of confirmed peers cannot be inflated by the server, since confirmation requires the pairwise key.
- Frames that fail to decrypt are cheap to reject (one AES-GCM operation). A channel member could flood hellos to make others encapsulate, which costs a few milliseconds each in JavaScript (about 2 ms on a desktop, more on a phone); the server rate limits frames by size, and a page keeps at most 64 peers.

### Metadata

The server sees who connects, when, how often, and the size of every frame. A hello is about 1.7 KB and a proof up to about 3.3 KB, so joins stand out from other frames. The number of recipients of a post can be estimated from its size. Someone who learns $S$ later can also see the session ids, the recipient lists, and the times of every recorded frame, but not the content, nicknames, filenames or languages, which are in the post plaintext.

### Summary

| Scenario                                          | Single channel key (v1) | Per-connection keys (v3)       |
| ------------------------------------------------- | ----------------------- | ------------------------------ |
| Link leaks later, frames were recorded            | all posts readable      | content safe, metadata visible |
| Same, and the adversary has a quantum computer    | all posts readable      | content safe, metadata visible |
| Link leaks during a session, passive eavesdropper | all posts readable      | content safe                   |
| Link leaks during a session, active server        | all posts readable      | man-in-the-middle possible     |
| Member reads posts sent while away                | yes, with recordings    | no                             |
| Replayed post to a new page                       | readable                | cannot be opened               |
| Peer count                                        | reported by server      | confirmed with keys            |
| Malicious page served by the operator             | not protected           | not protected                  |

## Primitives

The key exchange is X-Wing (`ml_kem768_x25519` from `@noble/post-quantum`, following `draft-connolly-cfrg-xwing-kem`), in pure JavaScript. X-Wing is the simplest of the standard hybrid KEMs and has a security proof for its combiner. A hybrid keeps the session as safe as X25519 alone if ML-KEM or its implementation turns out to be flawed. Encapsulation checks the length and the ML-KEM modulus of the public key and rejects X25519 points that give an all-zero secret. The library is not independently audited and is not constant-time; the keys are used for one exchange per peer and dropped with the connection, which leaves little for a timing attack to measure.

Everything else uses WebCrypto: HKDF-SHA256, HMAC-SHA256, AES-256-GCM with random 96-bit IVs, and `wrapKey`/`unwrapKey` for content keys. Every key is used with one algorithm and for one purpose. No key is used anywhere near the AES-GCM limit of $2^{32}$ random IVs.

Version 2 of the protocol used P-256 ECDH in WebCrypto, with non-extractable private keys, but lost forward secrecy against an adversary who records frames, learns the link, and later has a quantum computer. Version 3 pages ignore frames from version 2 pages, so both must reload to see each other.
