import { describe, expect, test } from "bun:test";
import { generateKey } from "pqbox";
import {
  CHUNK_OVERHEAD,
  decodeHeader,
  encodeHeader,
  FormatError,
  type Header,
  KDF_COSTS,
} from "./format";
import { deriveKeyBytes } from "./kdf";
import { concat, newHeader, openSealed, Sealer } from "./stream";

/** A sealed 1 KiB chunk. */
const SEALED = 1024 + CHUNK_OVERHEAD;

async function key(): Promise<Uint8Array> {
  return generateKey();
}

async function sealAll(
  k: Uint8Array,
  header: Header,
  pieces: Uint8Array[],
): Promise<{ bytes: Uint8Array; writes: Uint8Array[] }> {
  const writes: Uint8Array[] = [];
  const s = await Sealer.create(k, header, async (b) => {
    writes.push(b);
  });
  for (const p of pieces) await s.push(p);
  await s.finish();
  return { bytes: concat(writes), writes };
}

const random = (n: number) => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, i + 65536));
  return out;
};

describe("header", () => {
  test("round-trips", () => {
    const h = newHeader("video/mp4", 10);
    const bytes = encodeHeader(h);
    const { header, length } = decodeHeader(bytes);
    expect(length).toBe(bytes.length);
    expect(header).toEqual(h);
  });

  test("rejects bad magic, other format versions and out-of-bounds parameters", () => {
    const bytes = encodeHeader(newHeader("video/webm", 10));
    expect(bytes.length).toBe(43 + "video/webm".length);
    const bad = (mutate: (b: Uint8Array) => void) => {
      const b = bytes.slice();
      mutate(b);
      return () => decodeHeader(b);
    };
    expect(bad((b) => (b[0] = 0x41))).toThrow(/magic/);
    expect(bad((b) => (b[7] = 0x33))).toThrow(/unsupported sealed format "3"/);
    expect(bad((b) => (b[40] = 40))).toThrow(/chunk size/);
    expect(bad((b) => (b[40] = 9))).toThrow(/chunk size/);
    expect(bad((b) => new DataView(b.buffer).setUint16(41, 300))).toThrow(/mime/);
    expect(() => decodeHeader(bytes.subarray(0, 20))).toThrow(FormatError);
  });

  test("refuses OBSCURA1 files (AES-GCM, costs in the header): no compatibility path", async () => {
    // The fixed part of an OBSCURA1 header: magic, kdf id, m, t, p, salt, nonce prefix, chunk_log2.
    const v1 = new Uint8Array(44 + 9);
    v1.set(new TextEncoder().encode("OBSCURA1"), 0);
    v1[8] = 1;
    new DataView(v1.buffer).setUint32(9, 0xffffffff);
    expect(() => decodeHeader(v1)).toThrow(/unsupported sealed format "1"/);
    let asked = false;
    await expect(
      openSealed(v1, async () => {
        asked = true;
        return generateKey();
      }),
    ).rejects.toThrow(/unsupported sealed format "1"/);
    // Refused before any key is derived: its costs are never read.
    expect(asked).toBe(false);
  });
});

describe("sealed stream", () => {
  for (const size of [0, 1, 1023, 1024, 1025, 4096, 10_000]) {
    test(`round-trips ${size} bytes in 1 KiB chunks`, async () => {
      const k = await key();
      const data = random(size);
      // Uneven pushes, to cross chunk boundaries at odd offsets.
      const pieces = [];
      for (let o = 0; o < size; o += 333) pieces.push(data.subarray(o, o + 333));
      const { bytes } = await sealAll(k, newHeader("video/mp4", 10), pieces);
      const res = await openSealed(bytes, async () => k);
      expect(res.complete).toBe(true);
      expect(res.plaintext).toEqual(data);
      expect(res.header.mime).toBe("video/mp4");
    });
  }

  test("the last chunk is never empty unless the stream is", async () => {
    const k = await key();
    const { writes } = await sealAll(k, newHeader("video/mp4", 10), [random(2048)]);
    // header, chunk 0 (full), chunk 1 (full, last).
    expect(writes.map((w) => w.length).slice(1)).toEqual([SEALED, SEALED]);
  });

  test("a wrong key fails on the first chunk", async () => {
    const { bytes } = await sealAll(await key(), newHeader("video/mp4", 10), [random(50)]);
    const other = await key();
    await expect(openSealed(bytes, async () => other)).rejects.toThrow(/wrong passphrase/);
  });

  test("tampering anywhere is detected", async () => {
    const k = await key();
    const h = newHeader("video/mp4", 10);
    const { bytes } = await sealAll(k, h, [random(3000)]);
    // Header (salt, file id, mime), a chunk's pqbox header, nonce and body, the last tag.
    for (const at of [20, 40, 60, 70, 90, 120 + SEALED, bytes.length - 1]) {
      const b = bytes.slice();
      b[at] = (b[at] as number) ^ 1;
      await expect(openSealed(b, async () => k)).rejects.toThrow();
    }
  });

  test("truncation at a chunk boundary is detected, and recoverable with partial", async () => {
    const k = await key();
    const h = newHeader("video/webm", 10);
    const data = random(5000);
    const { bytes, writes } = await sealAll(k, h, [data]);
    const headerLen = (writes[0] as Uint8Array).length;
    const cut = bytes.subarray(0, headerLen + 2 * SEALED);
    await expect(openSealed(cut, async () => k)).rejects.toThrow(/truncated/);
    const res = await openSealed(cut, async () => k, { partial: true });
    expect(res.complete).toBe(false);
    expect(res.plaintext).toEqual(data.subarray(0, 2048));
    // Cut mid-chunk: everything up to the last whole chunk.
    const mid = bytes.subarray(0, headerLen + 2 * SEALED + 100);
    const res2 = await openSealed(mid, async () => k, { partial: true });
    expect(res2.plaintext).toEqual(data.subarray(0, 2048));
  });

  test("dropping or swapping chunks fails", async () => {
    const k = await key();
    const h = newHeader("video/mp4", 10);
    const { writes } = await sealAll(k, h, [random(4000)]);
    const [head, c0, c1, ...rest] = writes as [Uint8Array, Uint8Array, Uint8Array];
    await expect(openSealed(concat([head, c1, c0, ...rest]), async () => k)).rejects.toThrow();
    await expect(openSealed(concat([head, c1, ...rest]), async () => k)).rejects.toThrow();
  });

  test("chunks cannot move between recordings sealed with the same key and salt", async () => {
    const k = await key();
    const a = newHeader("video/mp4", 10);
    const b = { ...a, fileId: newHeader("video/mp4", 10).fileId };
    const one = await sealAll(k, a, [random(3000)]);
    const two = await sealAll(k, b, [random(3000)]);
    const [headA, a0, ...restA] = one.writes as [Uint8Array, Uint8Array];
    const [, b0] = two.writes as [Uint8Array, Uint8Array];
    expect(await openSealed(concat([headA, a0, ...restA]), async () => k)).toBeTruthy();
    await expect(openSealed(concat([headA, b0, ...restA]), async () => k)).rejects.toThrow(
      /wrong passphrase/,
    );
  });

  test("seals with XChaCha20-Poly1305 through pqbox", async () => {
    const { writes } = await sealAll(await key(), newHeader("video/mp4", 10), [random(10)]);
    const chunk = writes[1] as Uint8Array;
    // pqbox AEAD object: "PQB", format version, type 0x31, cipher 0x01 (XChaCha20-Poly1305).
    expect(new TextDecoder().decode(chunk.subarray(0, 3))).toBe("PQB");
    expect([chunk[4], chunk[5]]).toEqual([0x31, 0x01]);
    expect(chunk.length).toBe(10 + CHUNK_OVERHEAD);
  });
});

describe("kdf", () => {
  test("argon2id at the format's fixed costs, deterministic for a passphrase and salt", () => {
    expect(KDF_COSTS).toEqual({ mCost: 65536, tCost: 3, pCost: 1 });
    const salt = new Uint8Array(16).fill(7);
    const a = deriveKeyBytes("correct horse", salt);
    expect(a).toEqual(deriveKeyBytes("correct horse", salt));
    expect(a).not.toEqual(deriveKeyBytes("correct horse!", salt));
    expect(a).not.toEqual(deriveKeyBytes("correct horse", new Uint8Array(16).fill(8)));
    expect(a.length).toBe(32);
    // Four derivations at 64 MiB and 3 passes: about a second each.
  }, 30_000);
});
