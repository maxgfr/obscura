import { trustedScriptUrl } from "../security";
import { mediaKey } from "./media-crypto";

export function supportsMediaCrypto(): boolean {
  return (
    typeof RTCRtpScriptTransform !== "undefined" &&
    typeof RTCRtpSender !== "undefined" &&
    typeof RTCRtpReceiver !== "undefined" &&
    "transform" in RTCRtpSender.prototype &&
    "transform" in RTCRtpReceiver.prototype &&
    typeof Worker !== "undefined"
  );
}

/** Installs transforms before either peer can negotiate media. No plaintext fallback. */
export function protectMedia(
  pc: RTCPeerConnection,
  root: Uint8Array,
  peer: string,
  session: string,
  host: boolean,
  onError: () => void,
): Worker {
  if (!supportsMediaCrypto()) throw new Error("This browser cannot protect live media. Update it.");
  const worker = new Worker(trustedScriptUrl(__MEDIA_CRYPTO_WORKER_URL__) as string, {
    type: "module",
  });
  worker.onerror = onError;
  worker.onmessage = (e) => {
    if (e.data?.kind === "media-crypto-failed") onError();
  };
  try {
    const transceivers = pc.getTransceivers();
    const kinds = new Set(transceivers.map((t) => t.receiver.track.kind));
    if (transceivers.length !== 2 || !kinds.has("audio") || !kinds.has("video"))
      throw new Error("Unexpected media tracks");
    for (const t of transceivers) {
      const kind = t.receiver.track.kind;
      if (kind !== "audio" && kind !== "video") throw new Error("Unsupported media kind");
      for (const send of [true, false]) {
        const direction = send === host ? "host" : "guest";
        const key = mediaKey(root, peer, session, direction, kind);
        try {
          const transform = new RTCRtpScriptTransform(worker, { key, send });
          if (send) t.sender.transform = transform;
          else t.receiver.transform = transform;
        } finally {
          key.fill(0);
        }
      }
    }
    return worker;
  } catch (error) {
    worker.terminate();
    throw error;
  }
}
