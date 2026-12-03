/**
 * Passphrase → 32-byte key: pqbox's Argon2id at the format's fixed costs. Runs in a
 * worker in the app (workers/kdf-worker.ts) so the studio keeps rendering.
 */
import { passwordDeriveKey } from "pqbox";
import { KDF_COSTS } from "./format";

export function deriveKeyBytes(passphrase: string, salt: Uint8Array): Uint8Array {
  // The passphrase is hashed as typed (UTF-8, no normalization), the same as the CLI.
  return passwordDeriveKey(passphrase, salt, { ...KDF_COSTS, length: 32 });
}
