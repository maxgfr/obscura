/** Authenticated pairwise media-key establishment for private rooms.
 * The invitation authorizes access to signaling and pins the host signing key.
 * Each joiner supplies a fresh pqbox-max KEM public key; only that joiner can
 * open the host's media root. The host signs the complete answer transcript.
 */
import { generateKey, kemKeygen, open, seal, sha256, sign, signKeygen, verify } from "pqbox";
import { b64url, type Message, unb64url } from "./signal";

const enc = new TextEncoder();
const SUITE = "pqbox-max";

export const KEM_PUBLIC_TEXT = 2228;
export const HOST_PUBLIC_TEXT = 3594;
export const MEDIA_BOX_TEXT = 2324;
export const SIGNATURE_TEXT = 6306;

export interface HostIdentity {
  key: Uint8Array;
  secret: Uint8Array;
  fingerprint: string;
}

export function createHostIdentity(): HostIdentity {
  const pair = signKeygen(SUITE);
  return {
    key: pair.publicKey,
    secret: pair.secretKey,
    fingerprint: b64url(sha256(pair.publicKey)),
  };
}

export function createJoinKey() {
  const pair = kemKeygen(SUITE);
  return { publicText: b64url(pair.publicKey), secret: pair.secretKey };
}

function canonical(text: string, length: number): Uint8Array {
  if (text.length !== length) throw new Error("Invalid pairing encoding");
  const bytes = unb64url(text);
  if (b64url(bytes) !== text) throw new Error("Non-canonical pairing encoding");
  return bytes;
}

export function offerDigest(topic: string, offer: Message): string {
  if (offer.t !== "offer" || !offer.kemPublic) throw new Error("Invalid protected offer");
  return b64url(
    sha256(
      enc.encode(
        JSON.stringify([
          "obscura/v4/media-offer",
          topic,
          offer.from,
          offer.sdp,
          offer.kemPublic,
          offer.name ?? "",
        ]),
      ),
    ),
  );
}

function transcript(topic: string, offer: Message, answer: Message): Uint8Array {
  return enc.encode(
    JSON.stringify([
      "obscura/v4/media-answer",
      topic,
      offerDigest(topic, offer),
      answer.from,
      answer.to,
      answer.sdp,
      answer.mediaSession,
      answer.mediaBox,
      answer.hostPublic,
      answer.ts,
    ]),
  );
}

export function createMediaBox(publicText: string): { key: Uint8Array; box: string } {
  const pub = canonical(publicText, KEM_PUBLIC_TEXT);
  const key = generateKey();
  try {
    return { key, box: b64url(seal(pub, key)) };
  } catch (err) {
    key.fill(0);
    throw err;
  }
}

export function signAnswer(
  identity: HostIdentity,
  topic: string,
  offer: Message,
  answer: Message,
): Message {
  if (answer.t !== "answer" || answer.to !== offer.from || !answer.mediaBox || !answer.mediaSession)
    throw new Error("Invalid protected answer");
  const message = { ...answer, hostPublic: b64url(identity.key) };
  return {
    ...message,
    hostSignature: b64url(sign(identity.secret, transcript(topic, offer, message))),
  };
}

export function openAnswer(
  secret: Uint8Array,
  fingerprint: string,
  topic: string,
  offer: Message,
  answer: Message,
): Uint8Array {
  if (
    answer.t !== "answer" ||
    answer.to !== offer.from ||
    !answer.hostPublic ||
    !answer.hostSignature ||
    !answer.mediaBox ||
    !answer.mediaSession
  )
    throw new Error("Invalid protected answer");
  const pub = canonical(answer.hostPublic, HOST_PUBLIC_TEXT);
  const sig = canonical(answer.hostSignature, SIGNATURE_TEXT);
  if (b64url(sha256(pub)) !== fingerprint || !verify(pub, transcript(topic, offer, answer), sig))
    throw new Error("Untrusted room host");
  const root = open(secret, canonical(answer.mediaBox, MEDIA_BOX_TEXT));
  if (root.length !== 32) {
    root.fill(0);
    throw new Error("Invalid media root");
  }
  return root;
}
