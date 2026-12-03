//! Sealed recordings (FORMAT.md), byte-compatible with the web app's
//! `src/crypto/format.ts` and `src/crypto/stream.ts`: a header with the
//! format version, the Argon2id salt and a random file id, then chunks sealed
//! with pqbox's XChaCha20-Poly1305 (random nonce each), whose associated data
//! is `SHA-256(header) ‖ counter u32 BE ‖ last(1)`. The Argon2id costs are a
//! constant of the format version ([`KDF_COSTS`]), never read from a file.

use anyhow::{bail, Context, Result};
use pqbox::aead::{self, Algorithm};
use pqbox::hash::sha256;
use pqbox::password::{self, Params};
use std::io::{BufRead, Read, Write};
use zeroize::Zeroizing;

use crate::kdf;

/// `OBSCURA` then the format version, as an ASCII digit.
pub const MAGIC_PREFIX: &[u8; 7] = b"OBSCURA";
pub const FORMAT_VERSION: u8 = 2;
pub const MAGIC: &[u8; 8] = b"OBSCURA2";
pub const SALT_LEN: usize = password::SALT_LEN;
pub const FILE_ID_LEN: usize = 16;
/// pqbox AEAD overhead per chunk: 6-byte header, 24-byte nonce, 16-byte tag.
pub const CHUNK_OVERHEAD: usize = 46;
pub const DEFAULT_CHUNK_LOG2: u8 = 16;
/// Fixed part of the header, before the MIME type.
pub const HEADER_FIXED_LEN: usize = 43;

/// Argon2id costs of format 2: 64 MiB, 3 passes, 1 lane (pqbox's defaults, written out so a
/// change of defaults in pqbox cannot change the format).
pub const KDF_COSTS: Params = Params { m_cost: 64 * 1024, t_cost: 3, p_cost: 1 };

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Header {
    pub salt: [u8; SALT_LEN],
    /// Random per file: binds every chunk to its own recording.
    pub file_id: [u8; FILE_ID_LEN],
    pub chunk_log2: u8,
    pub mime: String,
}

impl Header {
    pub fn chunk_size(&self) -> usize {
        1usize << self.chunk_log2
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        check_chunk_log2(self.chunk_log2)?;
        let mime = self.mime.as_bytes();
        if mime.len() > 255 {
            bail!("mime too long");
        }
        let mut out = Vec::with_capacity(HEADER_FIXED_LEN + mime.len());
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&self.salt);
        out.extend_from_slice(&self.file_id);
        out.push(self.chunk_log2);
        out.extend_from_slice(&(mime.len() as u16).to_be_bytes());
        out.extend_from_slice(mime);
        Ok(out)
    }

    /// Reads a header; returns it with its raw bytes (the AAD is their hash).
    pub fn read(r: &mut impl Read) -> Result<(Header, Vec<u8>)> {
        let mut magic = [0u8; 8];
        r.read_exact(&mut magic).context("not a sealed recording (too short)")?;
        if &magic[..7] != MAGIC_PREFIX {
            bail!("not a sealed recording (bad magic)");
        }
        if &magic != MAGIC {
            bail!(
                "unsupported sealed format {:?}: this version of obscura reads format {FORMAT_VERSION} only",
                String::from_utf8_lossy(&magic[7..])
            );
        }
        let mut fixed = [0u8; HEADER_FIXED_LEN];
        fixed[..8].copy_from_slice(&magic);
        r.read_exact(&mut fixed[8..]).context("truncated header")?;
        let chunk_log2 = fixed[40];
        check_chunk_log2(chunk_log2)?;
        let mime_len = u16::from_be_bytes(fixed[41..43].try_into()?) as usize;
        if mime_len > 255 {
            bail!("mime too long");
        }
        let mut mime = vec![0u8; mime_len];
        r.read_exact(&mut mime).context("truncated header")?;
        let mut raw = fixed.to_vec();
        raw.extend_from_slice(&mime);
        let header = Header {
            salt: fixed[8..24].try_into()?,
            file_id: fixed[24..40].try_into()?,
            chunk_log2,
            mime: String::from_utf8(mime).context("mime is not UTF-8")?,
        };
        Ok((header, raw))
    }

    pub fn fresh(mime: &str) -> Result<Header> {
        let mut rng = rng();
        let salt = password::generate_salt(&mut rng);
        let file_id = aead::generate_key(&mut rng)[..FILE_ID_LEN].try_into()?;
        Ok(Header { salt, file_id, chunk_log2: DEFAULT_CHUNK_LOG2, mime: mime.to_string() })
    }
}

/// The operating system's CSPRNG, which pqbox draws keys, salts and nonces from.
pub fn rng() -> rand_core::UnwrapErr<getrandom::SysRng> {
    rand_core::UnwrapErr(getrandom::SysRng)
}

/// The chunk sizes a reader accepts, so a forged header cannot make it allocate gigabytes.
fn check_chunk_log2(chunk_log2: u8) -> Result<()> {
    if !(10..=24).contains(&chunk_log2) {
        bail!("bad chunk size");
    }
    Ok(())
}

/// Associated data of chunk `counter`: SHA-256(header) ‖ counter u32 BE ‖ last(1).
pub fn chunk_aad(header_hash: &[u8; 32], counter: u32, last: bool) -> [u8; 37] {
    let mut a = [0u8; 37];
    a[..32].copy_from_slice(header_hash);
    a[32..36].copy_from_slice(&counter.to_be_bytes());
    a[36] = last as u8;
    a
}

pub fn derive(passphrase: &str, h: &Header) -> Result<Zeroizing<[u8; 32]>> {
    kdf::derive(passphrase.as_bytes(), &h.salt)
}

/// Seals `input` to `out`. Chunks are emitted only when more than a chunk is
/// buffered, so the last chunk is never empty unless the input is.
pub fn seal(input: &mut impl Read, out: &mut impl Write, key: &[u8; 32], header: &Header) -> Result<u64> {
    let raw = header.encode()?;
    let hash = sha256(&raw);
    let mut rng = rng();
    out.write_all(&raw)?;
    let size = header.chunk_size();
    let mut cur = read_full(input, size)?;
    let mut counter: u32 = 0;
    let mut written = raw.len() as u64;
    loop {
        let next = if cur.len() == size { read_full(input, size)? } else { Vec::new() };
        let last = next.is_empty();
        let aad = chunk_aad(&hash, counter, last);
        let ct = aead::encrypt(Algorithm::XChaCha20Poly1305, key, &cur, &aad, &mut rng)
            .map_err(|e| anyhow::anyhow!("encryption failed: {e}"))?;
        out.write_all(&ct)?;
        written += ct.len() as u64;
        if last {
            return Ok(written);
        }
        counter = counter.checked_add(1).context("too many chunks")?;
        cur = next;
    }
}

fn read_full(r: &mut impl Read, size: usize) -> Result<Vec<u8>> {
    let mut buf = vec![0u8; size];
    let mut n = 0;
    while n < size {
        let k = r.read(&mut buf[n..])?;
        if k == 0 {
            break;
        }
        n += k;
    }
    buf.truncate(n);
    Ok(buf)
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Complete,
    /// The stream ended before its last chunk (a crash); everything authenticated was written.
    Truncated,
}

pub struct OpenReport {
    pub outcome: Outcome,
    pub chunks: u32,
    pub plaintext: u64,
}

/// Opens a sealed stream chunk by chunk. With `partial`, a stream cut short
/// yields what was authenticated so far instead of an error. `out` may be a
/// sink (verification without writing).
pub fn open(
    input: &mut impl BufRead,
    out: &mut impl Write,
    header: &Header,
    raw_header: &[u8],
    key: &[u8; 32],
    partial: bool,
) -> Result<OpenReport> {
    let hash = sha256(raw_header);
    let sealed = header.chunk_size() + CHUNK_OVERHEAD;
    let mut counter: u32 = 0;
    let mut plaintext = 0u64;
    let truncated = |counter, plaintext| Ok(OpenReport { outcome: Outcome::Truncated, chunks: counter, plaintext });
    loop {
        let chunk = read_full(input, sealed)?;
        if chunk.len() < CHUNK_OVERHEAD {
            if partial && counter > 0 {
                return truncated(counter, plaintext);
            }
            bail!("truncated: the last chunk is missing");
        }
        // Last when nothing follows a full chunk, or when the chunk is short.
        let last = chunk.len() < sealed || input.fill_buf()?.is_empty();
        let try_open = |flag: bool| aead::decrypt(key, &chunk, &chunk_aad(&hash, counter, flag));
        match try_open(last) {
            Ok(pt) => {
                out.write_all(&pt)?;
                plaintext += pt.len() as u64;
            }
            Err(_) => {
                if last && chunk.len() == sealed {
                    // A full chunk at the very end that only opens as "not last": the stream was cut here.
                    if let Ok(pt) = try_open(false) {
                        if partial {
                            out.write_all(&pt)?;
                            return truncated(counter + 1, plaintext + pt.len() as u64);
                        }
                        bail!("truncated: the last chunk is missing (use --partial to recover what is there)");
                    }
                }
                if counter == 0 {
                    bail!("wrong passphrase, or not an intact recording");
                }
                if partial {
                    return truncated(counter, plaintext);
                }
                bail!("chunk {counter} failed to authenticate (truncated or tampered; --partial recovers what is before it)");
            }
        }
        counter = counter.checked_add(1).context("too many chunks")?;
        if last {
            return Ok(OpenReport { outcome: Outcome::Complete, chunks: counter, plaintext });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn header() -> Header {
        Header { chunk_log2: 10, ..Header::fresh("video/mp4").unwrap() }
    }

    fn roundtrip(len: usize) {
        let h = header();
        let key = [7u8; 32];
        let data: Vec<u8> = (0..len).map(|i| (i * 31 % 251) as u8).collect();
        let mut sealed = Vec::new();
        seal(&mut Cursor::new(&data), &mut sealed, &key, &h).unwrap();
        let mut r = Cursor::new(&sealed);
        let (h2, raw) = Header::read(&mut r).unwrap();
        assert_eq!(h2, h);
        let mut out = Vec::new();
        let rep = open(&mut r, &mut out, &h2, &raw, &key, false).unwrap();
        assert_eq!(rep.outcome, Outcome::Complete);
        assert_eq!(out, data);
    }

    #[test]
    fn roundtrips_across_chunk_boundaries() {
        for len in [0, 1, 1023, 1024, 1025, 2048, 5000] {
            roundtrip(len);
        }
    }

    #[test]
    fn detects_truncation_and_recovers_with_partial() {
        let h = header();
        let key = [9u8; 32];
        let data = vec![42u8; 5000];
        let mut sealed = Vec::new();
        seal(&mut Cursor::new(&data), &mut sealed, &key, &h).unwrap();
        let raw = h.encode().unwrap();
        let cut = &sealed[..raw.len() + 2 * (1024 + CHUNK_OVERHEAD)];
        let mut r = Cursor::new(cut);
        let (h2, raw2) = Header::read(&mut r).unwrap();
        assert!(open(&mut r, &mut Vec::new(), &h2, &raw2, &key, false).is_err());
        let mut r = Cursor::new(cut);
        Header::read(&mut r).unwrap();
        let mut out = Vec::new();
        let rep = open(&mut r, &mut out, &h2, &raw2, &key, true).unwrap();
        assert_eq!(rep.outcome, Outcome::Truncated);
        assert_eq!(out, &data[..2048]);
    }

    #[test]
    fn rejects_wrong_key_and_tampering() {
        let h = header();
        let mut sealed = Vec::new();
        seal(&mut Cursor::new(vec![1u8; 3000]), &mut sealed, &[1u8; 32], &h).unwrap();
        let mut r = Cursor::new(&sealed);
        let (h2, raw) = Header::read(&mut r).unwrap();
        assert!(open(&mut r, &mut Vec::new(), &h2, &raw, &[2u8; 32], false).is_err());
        let mut bad = sealed.clone();
        let at = bad.len() - 5;
        bad[at] ^= 1;
        let mut r = Cursor::new(&bad);
        Header::read(&mut r).unwrap();
        assert!(open(&mut r, &mut Vec::new(), &h2, &raw, &[1u8; 32], false).is_err());
    }

    #[test]
    fn chunks_are_xchacha20poly1305_and_bound_to_their_file() {
        let key = [3u8; 32];
        let a = header();
        let b = Header { file_id: header().file_id, ..a.clone() };
        let (mut one, mut two) = (Vec::new(), Vec::new());
        seal(&mut Cursor::new(vec![5u8; 3000]), &mut one, &key, &a).unwrap();
        seal(&mut Cursor::new(vec![5u8; 3000]), &mut two, &key, &b).unwrap();
        let head = a.encode().unwrap().len();
        // pqbox AEAD object: "PQB", version, type 0x31, cipher 0x01 (XChaCha20-Poly1305).
        assert_eq!(&one[head..head + 3], b"PQB");
        assert_eq!(one[head + 4..head + 6], [0x31, 0x01]);
        // Same key, salt and plaintext: chunk 0 of the other file does not open in this one.
        let size = 1024 + CHUNK_OVERHEAD;
        let mut spliced = one.clone();
        spliced[head..head + size].copy_from_slice(&two[head..head + size]);
        let mut r = Cursor::new(&spliced);
        let (h, raw) = Header::read(&mut r).unwrap();
        assert!(open(&mut r, &mut Vec::new(), &h, &raw, &key, true).is_err());
    }

    #[test]
    fn rejects_hostile_headers() {
        let mut raw = header().encode().unwrap();
        raw[40] = 40;
        assert!(Header::read(&mut Cursor::new(&raw)).is_err());
        let mut raw = header().encode().unwrap();
        raw[0] = b'X';
        let err = Header::read(&mut Cursor::new(&raw)).unwrap_err().to_string();
        assert!(err.contains("bad magic"), "{err}");
        let mut raw = header().encode().unwrap();
        raw[7] = b'3';
        let err = Header::read(&mut Cursor::new(&raw)).unwrap_err().to_string();
        assert!(err.contains("unsupported sealed format \"3\""), "{err}");
    }

    #[test]
    fn refuses_obscura1_files_before_deriving_anything() {
        // OBSCURA1: magic, kdf id, m, t, p, salt, nonce prefix, chunk_log2, mime_len, mime.
        let mut v1 = b"OBSCURA1".to_vec();
        v1.push(1);
        v1.extend_from_slice(&u32::MAX.to_be_bytes());
        v1.extend_from_slice(&[0u8; 60]);
        let err = Header::read(&mut Cursor::new(&v1)).unwrap_err().to_string();
        assert!(err.contains("unsupported sealed format \"1\""), "{err}");
    }

    #[test]
    fn the_key_uses_the_format_costs() {
        let h = header();
        let key = derive("pass", &h).unwrap();
        let direct =
            password::derive_key(b"pass", &h.salt, Params { m_cost: 65536, t_cost: 3, p_cost: 1 }, 32).unwrap();
        assert_eq!(key.as_slice(), direct.as_bytes());
    }
}
