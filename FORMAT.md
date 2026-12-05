# Sealed recording format

Encrypted recordings (`*.mp4.obscura`, `*.webm.obscura`) use one format, written by
the web app (`src/crypto/format.ts`, `src/crypto/stream.ts`) and read by the CLI
(`cli/src/seal.rs`). Both are tested against the same vectors (`cli/tests/vectors.json`).
Every primitive comes from [pqbox](https://github.com/maxgfr/pqbox): npm `pqbox` in the
web app, the `pqbox` crate in the CLI.

## Header

All integers are big-endian.

| Offset | Size     | Field                                                                             |
| ------ | -------- | --------------------------------------------------------------------------------- |
| 0      | 8        | magic `OBSCURA2`: `OBSCURA` then the format version as an ASCII digit             |
| 8      | 16       | Argon2id salt (random, per studio session)                                        |
| 24     | 16       | file id (random, per file)                                                        |
| 40     | 1        | `chunk_log2`: plaintext chunk size is 2^chunk_log2 bytes (10 … 24; 16 by default) |
| 41     | 2        | `mime_len` (≤ 255)                                                                |
| 43     | mime_len | MIME type of the plaintext, UTF-8 (`video/mp4`, `video/webm`)                     |

Readers refuse any other format version before deriving anything, including `OBSCURA1`
(AES-256-GCM, from development builds that had no users), and reject values outside these
bounds, so a forged header cannot make them allocate gigabytes.

## Key

`key = Argon2id v1.3(password = passphrase as UTF-8 bytes, salt, m = 65 536 KiB, t = 3, p = 1, length = 32)`

computed with pqbox's `derive_key` (`passwordDeriveKey` in JavaScript). The costs are a
constant of format 2, not stored in the file: a forged header cannot raise or lower them,
and changing them means a new format version. The passphrase is used exactly as typed,
with no Unicode normalization. One studio session derives one key and salt. Each recording
of the session gets a fresh random file id.

## Chunks

The plaintext is cut into chunks of exactly `2^chunk_log2` bytes, except the last,
which holds 0 to 2^chunk_log2 bytes and is empty only when the whole plaintext is.
Chunk `i` is stored as a pqbox AEAD ciphertext:

```
pqbox encrypt (XChaCha20-Poly1305, key, aad = SHA-256(header) ‖ i as u32 BE(4) ‖ last(1), chunk)
  = "PQB" ‖ 0x02 ‖ 0x31 ‖ 0x01 ‖ nonce(24, random) ‖ ciphertext ‖ tag(16)
```

Each sealed chunk is 46 bytes longer than its plaintext. `last` is `1` for the final
chunk and `0` otherwise. The nonces are random and 192 bits long, so they need no
counter and cannot collide in practice, even across every recording of a session. A
reader therefore detects:

- **a wrong key**: the first chunk fails to authenticate;
- **tampering, reordering, dropping or splicing**: each chunk is bound to the header
  (which holds the file id), to its index and to its position (last or not), so a chunk
  cannot move within a recording or from one recording to another;
- **truncation**: a stream that ends on a chunk sealed with `last = 0` is incomplete.

A crash during recording leaves a stream with no final chunk. `obscura decrypt
--partial` then writes every chunk that authenticates and reports the stream as cut.
The plaintext inside is fragmented MP4 or append-only WebM, so it plays up to its last
whole fragment, and `obscura repair` trims what follows.
