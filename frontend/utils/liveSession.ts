import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js"

import { LIVE_MAX_PEERS } from "../../shared/live.js"
import { base64VariantDecode, base64VariantEncode } from "./encryption.js"
import type { LiveKeys, LiveMessage } from "./live.js"
import { decodePost, encodePost, toHex } from "./live.js"

// Forward secret encryption for one connection to a live channel, see doc/live-crypto.md.
//
// Every connection makes an ephemeral X-Wing key pair (ML-KEM-768 + X25519)
// that only lives in memory. A peer that learns the public key of another
// encapsulates a shared secret to it and sends the ciphertext with its proof;
// both derive the pairwise keys from that secret and the pre-shared key. A
// post body is encrypted once under a fresh content key, which is wrapped for
// each confirmed peer under the pairwise key. Once both pages drop their key
// pairs, a recorded post cannot be decrypted again, even by someone who learns
// the channel link and has a quantum computer.
//
// Frame layout: 4-byte big-endian outer length, outer, body. The outer part is
// a JSON control message sealed under the channel key; the body, only present in
// posts, is sealed under the content key. Sealed data is a 12-byte IV followed
// by AES-GCM ciphertext.

const FRAME_VERSION = 3
const IV_BYTES = 12
const NONCE_BYTES = 16
const SID_BYTES = 16

const PAIR_WRAP_INFO = "pb-live-pair-wrap-v3"
const PAIR_PROOF_INFO = "pb-live-pair-proof-v3"
const PROOF_LABEL = "pb-live-proof-v3"
const WRAP_AAD = "pb-live-wrap-v3"
const BODY_AAD = "pb-live-body-v3"

// Peers not heard from for this long are forgotten; they announce themselves
// more often than that with alive()
export const LIVE_PEER_TIMEOUT_MS = 75_000

const utf8 = new TextEncoder()

type Outer =
  | { v: 3; t: "hello"; pub: string; nonce: string }
  // ct: the KEM ciphertext to `to`, sent while the pairwise keys come from it
  | { v: 3; t: "proof"; pub: string; nonce: string; seq: number; to: string; tag: string; ct?: string }
  | { v: 3; t: "alive"; from: string; seq: number }
  | { v: 3; t: "bye"; from: string }
  | { v: 3; t: "post"; from: string; wraps: { to: string; key: string }[] }

interface PairKeys {
  wrapKey: CryptoKey
  proofKey: CryptoKey
  // the ciphertext the keys come from, if we made it, to send with our proofs
  ct?: Uint8Array
}

interface Peer extends PairKeys {
  nonce: Uint8Array
  // answered a proof over our nonce, so it holds its private key right now
  confirmed: boolean
  sentProof: boolean
  // highest sequence number seen, so replayed proofs and alives are ignored
  seq: number
  lastHeardAt: number
}

export interface LiveReceived {
  // frames to send back, in order
  replies: Uint8Array[]
  message?: LiveMessage
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return a.length - b.length
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return compareBytes(a, b) === 0
}

async function seal(key: CryptoKey, plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad as BufferSource },
    key,
    plaintext as BufferSource,
  )
  return concat(iv, new Uint8Array(ct))
}

async function unseal(key: CryptoKey, sealed: Uint8Array, aad: Uint8Array): Promise<Uint8Array | null> {
  if (sealed.length < IV_BYTES) return null
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: sealed.subarray(0, IV_BYTES) as BufferSource, additionalData: aad as BufferSource },
      key,
      sealed.subarray(IV_BYTES) as BufferSource,
    )
    return new Uint8Array(pt)
  } catch {
    return null
  }
}

async function sidOf(pub: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", pub as BufferSource))
  return toHex(digest.subarray(0, SID_BYTES))
}

function decodeBytes(v: unknown): Uint8Array | null {
  if (typeof v !== "string") return null
  try {
    return base64VariantDecode(v)
  } catch {
    return null
  }
}

function isSid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{32}$/.test(v)
}

function isSeq(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
}

// Checks the shape of a decrypted outer message; null for anything unexpected
function parseOuter(plaintext: Uint8Array): Outer | null {
  let v: unknown
  try {
    v = JSON.parse(new TextDecoder().decode(plaintext))
  } catch {
    return null
  }
  if (typeof v !== "object" || v === null) return null
  const o = v as Record<string, unknown>
  if (o.v !== FRAME_VERSION) return null
  switch (o.t) {
    case "hello":
      return typeof o.pub === "string" && typeof o.nonce === "string" ? (o as Outer) : null
    case "proof":
      return typeof o.pub === "string" &&
        typeof o.nonce === "string" &&
        isSeq(o.seq) &&
        isSid(o.to) &&
        typeof o.tag === "string" &&
        (o.ct === undefined || typeof o.ct === "string")
        ? (o as Outer)
        : null
    case "alive":
      return isSid(o.from) && isSeq(o.seq) ? (o as Outer) : null
    case "bye":
      return isSid(o.from) ? (o as Outer) : null
    case "post":
      return isSid(o.from) &&
        Array.isArray(o.wraps) &&
        o.wraps.length <= LIVE_MAX_PEERS &&
        o.wraps.every(
          (w: unknown) =>
            typeof w === "object" &&
            w !== null &&
            isSid((w as { to: unknown }).to) &&
            typeof (w as { key: unknown }).key === "string",
        )
        ? (o as Outer)
        : null
    default:
      return null
  }
}

export class LiveSession {
  private peers = new Map<string, Peer>()
  private seq = 0

  private constructor(
    private keys: LiveKeys,
    private secretKey: Uint8Array,
    private pub: Uint8Array,
    readonly sid: string,
    private nonce: Uint8Array,
  ) {}

  static async create(keys: LiveKeys): Promise<LiveSession> {
    // only referenced by this object, so it is gone once this object is
    const { publicKey, secretKey } = xwing.keygen()
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
    return new LiveSession(keys, secretKey, publicKey, await sidOf(publicKey), nonce)
  }

  // Peers that proved they are online, the recipients of the next post
  get confirmedCount(): number {
    let n = 0
    for (const peer of this.peers.values()) if (peer.confirmed) n += 1
    return n
  }

  async hello(): Promise<Uint8Array> {
    return await this.frame({
      v: 3,
      t: "hello",
      pub: base64VariantEncode(this.pub),
      nonce: base64VariantEncode(this.nonce),
    })
  }

  async alive(): Promise<Uint8Array> {
    return await this.frame({ v: 3, t: "alive", from: this.sid, seq: this.nextSeq() })
  }

  async bye(): Promise<Uint8Array> {
    return await this.frame({ v: 3, t: "bye", from: this.sid })
  }

  // Forget peers that have been silent for too long
  prune(now: number = Date.now()) {
    for (const [sid, peer] of this.peers) {
      if (now - peer.lastHeardAt > LIVE_PEER_TIMEOUT_MS) this.peers.delete(sid)
    }
  }

  // Encrypts a post for the confirmed peers; null when there are none
  async encryptPost(msg: LiveMessage): Promise<Uint8Array | null> {
    const recipients = [...this.peers].filter(([, peer]) => peer.confirmed)
    if (recipients.length === 0) return null
    const contentKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"])
    const body = await seal(contentKey, encodePost(msg), utf8.encode(BODY_AAD))
    const wraps = await Promise.all(
      recipients.map(async ([sid, peer]) => {
        const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
        const wrapped = await crypto.subtle.wrapKey("raw", contentKey, peer.wrapKey, {
          name: "AES-GCM",
          iv,
          additionalData: this.wrapAad(this.sid, sid) as BufferSource,
        })
        return { to: sid, key: base64VariantEncode(concat(iv, new Uint8Array(wrapped))) }
      }),
    )
    return await this.frame({ v: 3, t: "post", from: this.sid, wraps }, body)
  }

  // Handles one frame from the relay. Frames that fail to decrypt or verify
  // are ignored.
  async receive(data: Uint8Array, now: number = Date.now()): Promise<LiveReceived> {
    const none: LiveReceived = { replies: [] }
    if (data.length < 4) return none
    const outerLen = new DataView(data.buffer, data.byteOffset).getUint32(0)
    if (4 + outerLen > data.length) return none
    const outerPlain = await unseal(this.keys.channelKey, data.subarray(4, 4 + outerLen), new Uint8Array())
    const outer = outerPlain && parseOuter(outerPlain)
    if (!outer) return none
    const body = data.subarray(4 + outerLen)

    switch (outer.t) {
      case "hello": {
        const pub = decodeBytes(outer.pub)
        const nonce = decodeBytes(outer.nonce)
        if (!pub || nonce?.length !== NONCE_BYTES) return none
        const sid = await sidOf(pub)
        // a known sid is a replay or a duplicate
        if (sid === this.sid || this.peers.has(sid) || this.peers.size >= LIVE_MAX_PEERS) return none
        const pair = await this.encapsulateTo(pub)
        // re-check: another frame may have added the peer while deriving
        if (!pair || this.peers.has(sid)) return none
        const peer = this.addPeer(sid, pair, nonce, now)
        return { replies: [await this.proof(sid, peer)] }
      }
      case "proof": {
        if (outer.to !== this.sid) return none
        const pub = decodeBytes(outer.pub)
        const nonce = decodeBytes(outer.nonce)
        if (!pub || nonce?.length !== NONCE_BYTES) return none
        const sid = await sidOf(pub)
        if (sid === this.sid) return none
        const tag = decodeBytes(outer.tag)
        if (!tag) return none
        const known = this.peers.get(sid)
        if (known && (!bytesEqual(known.nonce, nonce) || outer.seq <= known.seq)) return none
        // Pairwise keys come from a ciphertext we made, or one the peer made.
        // When both encapsulated because they joined at the same time, the
        // ciphertext of the session with the smaller id wins on both sides.
        let pair: PairKeys | null | undefined = known
        if (outer.ct !== undefined && (!known || (known.ct !== undefined && sid < this.sid))) {
          const ct = decodeBytes(outer.ct)
          if (!known && this.peers.size >= LIVE_MAX_PEERS) return none
          pair = ct && (await this.decapsulateFrom(pub, ct))
        }
        if (!pair) return none
        const ok = await crypto.subtle.verify(
          "HMAC",
          pair.proofKey,
          tag as BufferSource,
          this.proofInput(sid, this.sid, this.nonce, nonce) as BufferSource,
        )
        if (!ok) return none
        let peer = this.peers.get(sid)
        if (pair !== peer) {
          // re-check: another frame may have changed the peer while deriving
          if (peer !== known) return none
          // keys from a new ciphertext: our earlier proof, if any, used other keys
          peer = this.addPeer(sid, pair, nonce, now)
        }
        peer.confirmed = true
        peer.seq = outer.seq
        peer.lastHeardAt = now
        return { replies: peer.sentProof ? [] : [await this.proof(sid, peer)] }
      }
      case "alive": {
        const peer = this.peers.get(outer.from)
        if (peer?.confirmed && outer.seq > peer.seq) {
          peer.seq = outer.seq
          peer.lastHeardAt = now
        }
        return none
      }
      case "bye": {
        this.peers.delete(outer.from)
        return none
      }
      case "post": {
        const peer = this.peers.get(outer.from)
        const wrap = outer.wraps.find((w) => w.to === this.sid)
        // a post sent before the sender knew us
        if (!peer || !wrap) return none
        const sealedKey = decodeBytes(wrap.key)
        if (!sealedKey || sealedKey.length < IV_BYTES) return none
        let contentKey: CryptoKey
        try {
          contentKey = await crypto.subtle.unwrapKey(
            "raw",
            sealedKey.subarray(IV_BYTES) as BufferSource,
            peer.wrapKey,
            {
              name: "AES-GCM",
              iv: sealedKey.subarray(0, IV_BYTES) as BufferSource,
              additionalData: this.wrapAad(outer.from, this.sid) as BufferSource,
            },
            { name: "AES-GCM" },
            false,
            ["decrypt"],
          )
        } catch {
          return none
        }
        const plaintext = await unseal(contentKey, body, utf8.encode(BODY_AAD))
        const message = plaintext && decodePost(plaintext)
        return message ? { replies: [], message } : none
      }
    }
  }

  private nextSeq(): number {
    this.seq += 1
    return this.seq
  }

  private async frame(outer: Outer, body: Uint8Array = new Uint8Array()): Promise<Uint8Array> {
    const sealed = await seal(this.keys.channelKey, utf8.encode(JSON.stringify(outer)), new Uint8Array())
    const out = new Uint8Array(4 + sealed.length + body.length)
    new DataView(out.buffer).setUint32(0, sealed.length)
    out.set(sealed, 4)
    out.set(body, 4 + sealed.length)
    return out
  }

  private async proof(to: string, peer: Peer): Promise<Uint8Array> {
    peer.sentProof = true
    const tag = await crypto.subtle.sign(
      "HMAC",
      peer.proofKey,
      this.proofInput(this.sid, to, peer.nonce, this.nonce) as BufferSource,
    )
    return await this.frame({
      v: 3,
      t: "proof",
      pub: base64VariantEncode(this.pub),
      nonce: base64VariantEncode(this.nonce),
      seq: this.nextSeq(),
      to,
      tag: base64VariantEncode(new Uint8Array(tag)),
      ...(peer.ct ? { ct: base64VariantEncode(peer.ct) } : {}),
    })
  }

  // A proof from `from` to `to` covers the nonce of `to`, so it cannot be
  // answered without the private key of `from` at the time
  private proofInput(from: string, to: string, toNonce: Uint8Array, fromNonce: Uint8Array): Uint8Array {
    return concat(utf8.encode(`${PROOF_LABEL}|${from}|${to}|`), toNonce, fromNonce)
  }

  private wrapAad(from: string, to: string): Uint8Array {
    return utf8.encode(`${WRAP_AAD}|${from}|${to}`)
  }

  // Encapsulates a fresh secret to the public key of a peer; null for a
  // malformed key
  private async encapsulateTo(pub: Uint8Array): Promise<PairKeys | null> {
    let enc: { cipherText: Uint8Array; sharedSecret: Uint8Array }
    try {
      // checks the length and the ML-KEM modulus, and rejects X25519 points
      // that give an all-zero secret
      enc = xwing.encapsulate(pub)
    } catch {
      return null
    }
    const ct = enc.cipherText
    return { ...(await this.derivePair(enc.sharedSecret, pub, this.pub, ct)), ct }
  }

  // Decapsulates a ciphertext a peer made for us; null for a malformed one
  private async decapsulateFrom(pub: Uint8Array, ct: Uint8Array): Promise<PairKeys | null> {
    if (pub.length !== xwing.lengths.publicKey) return null
    let secret: Uint8Array
    try {
      // a ciphertext that was not made for our key gives an unrelated secret,
      // so the proof that comes with it fails
      secret = xwing.decapsulate(ct, this.secretKey)
    } catch {
      return null
    }
    return await this.derivePair(secret, this.pub, pub, ct)
  }

  // The keys are bound to a hash of both public keys and the ciphertext, in
  // roles rather than in byte order, so they belong to this exchange only. A
  // hash because WebCrypto limits the HKDF info to 1024 bytes.
  private async derivePair(
    secret: Uint8Array,
    decapsulatorPub: Uint8Array,
    encapsulatorPub: Uint8Array,
    ct: Uint8Array,
  ): Promise<PairKeys> {
    const ikm = await crypto.subtle.importKey("raw", secret as BufferSource, "HKDF", false, ["deriveKey"])
    const transcript = new Uint8Array(
      await crypto.subtle.digest("SHA-256", concat(decapsulatorPub, encapsulatorPub, ct) as BufferSource),
    )
    const hkdf = (label: string) => ({
      name: "HKDF",
      hash: "SHA-256",
      salt: this.keys.psk as BufferSource,
      info: concat(utf8.encode(label), transcript) as BufferSource,
    })
    const wrapKey = await crypto.subtle.deriveKey(hkdf(PAIR_WRAP_INFO), ikm, { name: "AES-GCM", length: 256 }, false, [
      "wrapKey",
      "unwrapKey",
    ])
    const proofKey = await crypto.subtle.deriveKey(
      hkdf(PAIR_PROOF_INFO),
      ikm,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    )
    return { wrapKey, proofKey }
  }

  private addPeer(sid: string, pair: PairKeys, nonce: Uint8Array, now: number): Peer {
    const peer: Peer = { ...pair, nonce, confirmed: false, sentProof: false, seq: 0, lastHeardAt: now }
    this.peers.set(sid, peer)
    return peer
  }
}
