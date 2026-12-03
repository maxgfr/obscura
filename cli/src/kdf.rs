//! Passphrase → key: pqbox's Argon2id (v1.3, 32 bytes) at the format's fixed costs.
//! The passphrase is hashed as typed (UTF-8, no normalization), like the web app.

use anyhow::{anyhow, Result};
use pqbox::password;
use zeroize::Zeroizing;

use crate::seal::KDF_COSTS;

pub fn derive(passphrase: &[u8], salt: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    let derived =
        password::derive_key(passphrase, salt, KDF_COSTS, 32).map_err(|e| anyhow!("key derivation failed: {e}"))?;
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(derived.as_bytes());
    Ok(key)
}
