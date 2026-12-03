/**
 * Argon2id off the main thread, so the studio keeps rendering while a
 * passphrase is stretched. Draws the session's salt too, so pqbox is only
 * loaded here, never in the studio's first screen.
 */
import { passwordGenerateSalt } from "pqbox";
import { deriveKeyBytes } from "../crypto/kdf";

interface Req {
  passphrase: string;
}

self.onmessage = (e: MessageEvent<Req>) => {
  const post = (m: unknown, t: Transferable[] = []) =>
    (self as unknown as Worker).postMessage(m, t);
  try {
    const salt = passwordGenerateSalt();
    const key = deriveKeyBytes(e.data.passphrase, salt);
    post({ key, salt }, [key.buffer, salt.buffer]);
  } catch (err) {
    post({ error: err instanceof Error ? err.message : String(err) });
  }
};
