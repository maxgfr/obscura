/**
 * Streaming AEAD (FORMAT.md): the recording is cut into fixed-size plaintext
 * chunks, each sealed with pqbox's XChaCha20-Poly1305 under a fresh random
 * nonce, with the header's hash, the chunk counter and a "last chunk" flag as
 * associated data. Reordering, dropping or truncating chunks, or moving them
 * between recordings, makes opening fail.
 *
 * pqbox embeds its WebAssembly, so this module is only loaded with the
 * recorder (and in tests and scripts).
 */
import { decrypt, encrypt, generateKey, PqboxError, passwordGenerateSalt, sha256 } from "pqbox";
import {
  CHUNK_OVERHEAD,
  chunkAad,
  DEFAULT_CHUNK_LOG2,
  decodeHeader,
  encodeHeader,
  FILE_ID_LEN,
  FormatError,
  type Header,
} from "./format";

export function headerHash(header: Uint8Array): Uint8Array {
  return sha256(header);
}

/** `n` random bytes from pqbox's generator (the platform CSPRNG). */
function random(n: number): Uint8Array {
  return generateKey().slice(0, n);
}

export function newHeader(mime: string, chunkLog2 = DEFAULT_CHUNK_LOG2): Header {
  return { salt: passwordGenerateSalt(), fileId: random(FILE_ID_LEN), chunkLog2, mime };
}

function seal(key: Uint8Array, hash: Uint8Array, counter: number, last: boolean, data: Uint8Array) {
  return encrypt(key, data, { aad: chunkAad(hash, counter, last) });
}

/**
 * Turns a plaintext byte stream into a sealed one. `push` buffers, and emits
 * a chunk only once more than a chunk's worth is buffered, so the final chunk
 * (flagged last) is never empty unless the whole stream is.
 */
export class Sealer {
  private buf: Uint8Array;
  private fill = 0;
  private counter = 0;
  private headerOut: Uint8Array | null;
  private readonly size: number;
  private finished = false;

  private constructor(
    private readonly key: Uint8Array,
    header: Header,
    headerBytes: Uint8Array,
    private readonly hash: Uint8Array,
    private readonly emit: (bytes: Uint8Array) => Promise<void>,
  ) {
    this.size = 1 << header.chunkLog2;
    this.buf = new Uint8Array(this.size * 2);
    this.headerOut = headerBytes;
  }

  static async create(
    key: Uint8Array,
    header: Header,
    emit: (bytes: Uint8Array) => Promise<void>,
  ): Promise<Sealer> {
    const bytes = encodeHeader(header);
    return new Sealer(key, header, bytes, headerHash(bytes), emit);
  }

  private async flushHeader(): Promise<void> {
    if (!this.headerOut) return;
    const h = this.headerOut;
    this.headerOut = null;
    await this.emit(h);
  }

  async push(data: Uint8Array): Promise<void> {
    if (this.finished) throw new Error("sealer finished");
    await this.flushHeader();
    let off = 0;
    while (off < data.length) {
      const n = Math.min(this.buf.length - this.fill, data.length - off);
      this.buf.set(data.subarray(off, off + n), this.fill);
      this.fill += n;
      off += n;
      // Strictly more than a chunk buffered: the first chunk is not the last.
      while (this.fill > this.size) {
        const sealed = seal(
          this.key,
          this.hash,
          this.counter++,
          false,
          this.buf.subarray(0, this.size),
        );
        await this.emit(sealed);
        this.buf.copyWithin(0, this.size, this.fill);
        this.fill -= this.size;
      }
    }
  }

  async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    await this.flushHeader();
    const sealed = seal(this.key, this.hash, this.counter++, true, this.buf.subarray(0, this.fill));
    this.buf.fill(0);
    await this.emit(sealed);
  }
}

export interface OpenResult {
  header: Header;
  plaintext: Uint8Array;
  /** False when the stream ended before its last chunk (only with `partial`). */
  complete: boolean;
}

/**
 * Opens a whole sealed file in memory (tests, and small files in the app).
 * With `partial`, a stream cut at a chunk boundary (a crash) yields what was
 * authenticated so far instead of failing.
 */
export async function openSealed(
  bytes: Uint8Array,
  keyFor: (header: Header) => Promise<Uint8Array>,
  opts: { partial?: boolean } = {},
): Promise<OpenResult> {
  const { header, length } = decodeHeader(bytes);
  const hash = headerHash(bytes.subarray(0, length));
  const key = await keyFor(header);
  const size = 1 << header.chunkLog2;
  const sealed = size + CHUNK_OVERHEAD;
  const parts: Uint8Array[] = [];
  let off = length;
  let counter = 0;
  for (;;) {
    const rest = bytes.length - off;
    if (rest === 0) {
      if (opts.partial) return { header, plaintext: concat(parts), complete: false };
      throw new FormatError("truncated: the last chunk is missing");
    }
    if (rest < CHUNK_OVERHEAD) {
      if (opts.partial) return { header, plaintext: concat(parts), complete: false };
      throw new FormatError("truncated chunk");
    }
    const last = rest <= sealed;
    const chunk = bytes.subarray(off, off + Math.min(rest, sealed));
    const open = (flag: boolean) => openChunk(key, hash, counter, flag, chunk);
    const pt = open(last);
    if (!pt && last && chunk.length === sealed) {
      // A full chunk at the very end that only opens as "not last": the stream was cut there.
      const cut = open(false);
      if (cut) {
        if (opts.partial) return { header, plaintext: concat([...parts, cut]), complete: false };
        throw new FormatError("truncated: the last chunk is missing");
      }
    }
    if (!pt) {
      if (opts.partial && counter > 0) return { header, plaintext: concat(parts), complete: false };
      if (counter === 0) throw new FormatError("wrong passphrase, or not an intact recording");
      throw new FormatError(`chunk ${counter} failed to authenticate (truncated or tampered)`);
    }
    parts.push(pt);
    off += chunk.length;
    counter++;
    if (last) return { header, plaintext: concat(parts), complete: true };
  }
}

function openChunk(
  key: Uint8Array,
  hash: Uint8Array,
  counter: number,
  last: boolean,
  chunk: Uint8Array,
): Uint8Array | null {
  try {
    return decrypt(key, chunk, { aad: chunkAad(hash, counter, last) });
  } catch (err) {
    if (err instanceof PqboxError) return null;
    throw err;
  }
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** A key derived from the session passphrase, with the salt that recreates it. */
export interface SealKey {
  /** 32 raw bytes, kept for the session (pqbox takes keys as bytes). */
  key: Uint8Array;
  salt: Uint8Array;
}

/** A header for one recording: the session's salt, a fresh file id. */
export function headerFor(k: SealKey, mime: string, chunkLog2 = DEFAULT_CHUNK_LOG2): Header {
  return { salt: k.salt, fileId: random(FILE_ID_LEN), chunkLog2, mime };
}
