/**
 * The sealed recording header (FORMAT.md). Everything a reader needs to
 * derive the key and open the chunks, and nothing else: no device, no time,
 * no name. The CLI parses the same bytes (cli/src/seal.rs). No cryptography
 * here: this module stays in the first screen's bundle, pqbox does not.
 */

/** `OBSCURA` then the format version, as an ASCII digit. */
export const MAGIC_PREFIX = "OBSCURA";
export const FORMAT_VERSION = 2;
export const MAGIC = `${MAGIC_PREFIX}${FORMAT_VERSION}`;
export const SALT_LEN = 16;
export const FILE_ID_LEN = 16;
/** pqbox AEAD overhead per chunk: 6-byte header, 24-byte XChaCha20 nonce, 16-byte tag. */
export const CHUNK_OVERHEAD = 46;
export const DEFAULT_CHUNK_LOG2 = 16;
/** Fixed part of the header, before the MIME type. */
export const HEADER_FIXED_LEN = 43;

/**
 * Argon2id costs of format 2: 64 MiB, 3 passes, 1 lane (pqbox's defaults, written out so
 * a change of defaults in pqbox cannot change the format). They are a constant of the
 * format version, never read from a file, so a forged header cannot change them.
 */
export const KDF_COSTS = { mCost: 64 * 1024, tCost: 3, pCost: 1 } as const;

const CHUNK_LOG2_MIN = 10;
const CHUNK_LOG2_MAX = 24;
const MIME_MAX = 255;

export interface Header {
  salt: Uint8Array;
  /** Random per file: binds every chunk to its own recording. */
  fileId: Uint8Array;
  chunkLog2: number;
  mime: string;
}

export class FormatError extends Error {
  override name = "FormatError";
}

const enc = new TextEncoder();

export function encodeHeader(h: Header): Uint8Array {
  const mime = enc.encode(h.mime);
  if (mime.length > MIME_MAX) throw new FormatError("mime too long");
  if (h.salt.length !== SALT_LEN) throw new FormatError("bad salt length");
  if (h.fileId.length !== FILE_ID_LEN) throw new FormatError("bad file id length");
  checkChunkLog2(h.chunkLog2);
  const out = new Uint8Array(HEADER_FIXED_LEN + mime.length);
  out.set(enc.encode(MAGIC), 0);
  out.set(h.salt, 8);
  out.set(h.fileId, 24);
  out[40] = h.chunkLog2;
  new DataView(out.buffer).setUint16(41, mime.length);
  out.set(mime, HEADER_FIXED_LEN);
  return out;
}

/** Parses a header from the start of `bytes`; returns it with its encoded length. */
export function decodeHeader(bytes: Uint8Array): { header: Header; length: number } {
  if (bytes.length < 8) throw new FormatError("not a sealed recording (too short)");
  const magic = new TextDecoder().decode(bytes.subarray(0, 8));
  if (!magic.startsWith(MAGIC_PREFIX)) throw new FormatError("not a sealed recording (bad magic)");
  if (magic !== MAGIC)
    throw new FormatError(
      `unsupported sealed format ${JSON.stringify(magic.slice(MAGIC_PREFIX.length))}: this version of obscura reads format ${FORMAT_VERSION} only`,
    );
  if (bytes.length < HEADER_FIXED_LEN) throw new FormatError("truncated header");
  const chunkLog2 = bytes[40] as number;
  checkChunkLog2(chunkLog2);
  const mimeLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(41);
  if (mimeLen > MIME_MAX) throw new FormatError("mime too long");
  const end = HEADER_FIXED_LEN + mimeLen;
  if (bytes.length < end) throw new FormatError("truncated header");
  const mime = new TextDecoder("utf-8", { fatal: true }).decode(
    bytes.subarray(HEADER_FIXED_LEN, end),
  );
  return {
    header: { salt: bytes.slice(8, 24), fileId: bytes.slice(24, 40), chunkLog2, mime },
    length: end,
  };
}

function checkChunkLog2(chunkLog2: number): void {
  if (!Number.isInteger(chunkLog2) || chunkLog2 < CHUNK_LOG2_MIN || chunkLog2 > CHUNK_LOG2_MAX)
    throw new FormatError("bad chunk size");
}

/**
 * Associated data of chunk `counter`: SHA-256(header) ‖ counter u32 BE ‖ last(1). Binds each
 * chunk to its file, its position and whether it ends the stream.
 */
export function chunkAad(headerHash: Uint8Array, counter: number, last: boolean): Uint8Array {
  if (counter > 0xffffffff) throw new FormatError("too many chunks");
  const a = new Uint8Array(headerHash.length + 5);
  a.set(headerHash, 0);
  new DataView(a.buffer).setUint32(headerHash.length, counter);
  a[headerHash.length + 4] = last ? 1 : 0;
  return a;
}
