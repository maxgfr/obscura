/** PQBox protection for encoded media frames, independent of DTLS-SRTP.
 * One direction and media kind per key, bound to the fresh authenticated
 * answer nonce. The counter is authenticated and supports bounded reordering.
 */
import { createFrameOpener, createFrameSealer, hkdfSha256 } from "pqbox";

const enc = new TextEncoder();
const LABEL = enc.encode("obscura/v4/media-frame");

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
    salt: enc.encode("obscura/v4/media-key"),
    info: enc.encode(`${peer}/${session}/${direction}/${kind}`),
    length: 32,
  }) as Uint8Array<ArrayBuffer>;
}

export function mediaCipher(key: Uint8Array) {
  const seal = createFrameSealer(key, { context: LABEL });
  const open = createFrameOpener(key, { context: LABEL, reception: "window128" });
  return {
    seal(data: ArrayBuffer): ArrayBuffer {
      return new Uint8Array(seal.seal(new Uint8Array(data))).buffer;
    },
    open(data: ArrayBuffer): ArrayBuffer {
      const plain = open.open(new Uint8Array(data));
      try {
        return new Uint8Array(plain).buffer;
      } finally {
        plain.fill(0);
      }
    },
  };
}
