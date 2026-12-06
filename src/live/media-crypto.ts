/** PQBox protection for encoded media frames, independent of DTLS-SRTP.
 * One direction and media kind per key, bound to the fresh authenticated
 * answer nonce. The counter is authenticated and supports bounded reordering.
 */
import { decrypt, encrypt, hkdfSha256 } from "pqbox";

const enc = new TextEncoder();
const LABEL = enc.encode("obscura/v3/media-frame");
const MAX_FRAME = 16 * 1024 * 1024;
const WINDOW = 128n;
const MASK = (1n << WINDOW) - 1n;

export function mediaKey(
  root: Uint8Array,
  peer: string,
  session: string,
  direction: "host" | "guest",
  kind: "audio" | "video",
): Uint8Array<ArrayBuffer> {
  if (root.length !== 32 || !/^[a-z0-9]{8,32}$/.test(peer) || !/^[0-9a-f]{32}$/.test(session))
    throw new Error("Invalid media context");
  return hkdfSha256(root, {
    salt: enc.encode("obscura/v3/media-key"),
    info: enc.encode(`${peer}/${session}/${direction}/${kind}`),
    length: 32,
  }) as Uint8Array<ArrayBuffer>;
}

function join(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(a.length + b.length);
  result.set(a);
  result.set(b, a.length);
  return result;
}

function counter(n: bigint): Uint8Array<ArrayBuffer> {
  if (n < 0n || n > 0xffffffffffffffffn) throw new Error("Media counter exhausted");
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n);
  return out;
}

export function mediaCipher(key: Uint8Array) {
  if (key.length !== 32) throw new Error("Invalid media key");
  let next = 0n;
  let highest = -1n;
  let seen = 0n;
  return {
    seal(data: ArrayBuffer): ArrayBuffer {
      if (data.byteLength > MAX_FRAME) throw new Error("Media frame too large");
      const prefix = counter(next);
      const ct = encrypt(key, new Uint8Array(data), { aad: join(LABEL, prefix) });
      next++;
      return join(prefix, ct).buffer;
    },
    open(data: ArrayBuffer): ArrayBuffer {
      if (data.byteLength < 54 || data.byteLength > MAX_FRAME + 54)
        throw new Error("Invalid media frame");
      const bytes = new Uint8Array(data);
      const n = new DataView(data).getBigUint64(0);
      const delta = highest - n;
      // Reject replays, but never advance the window on unauthenticated data.
      if (delta >= WINDOW || (delta >= 0n && (seen & (1n << delta)) !== 0n))
        throw new Error("Replayed media frame");
      const plain = decrypt(key, bytes.subarray(8), { aad: join(LABEL, bytes.subarray(0, 8)) });
      if (n > highest) {
        const shift = n - highest;
        seen = (shift >= WINDOW ? 0n : (seen << shift) & MASK) | 1n;
        highest = n;
      } else seen |= 1n << delta;
      try {
        return new Uint8Array(plain).buffer;
      } finally {
        plain.fill(0);
      }
    },
  };
}
