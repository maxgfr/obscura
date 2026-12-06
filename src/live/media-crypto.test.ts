import { describe, expect, test } from "bun:test";
import { mediaCipher, mediaKey } from "./media-crypto";
import { channel, newSecret } from "./signal";

const peer = "abcdefgh1234";
const session = "12".repeat(16);

describe("PQBox protected media", () => {
  test("each direction, kind and negotiated session has a different key", async () => {
    const ch = await channel(newSecret());
    const key = mediaKey(ch.mediaKey, peer, session, "host", "video");
    expect(key).not.toEqual(ch.key);
    expect(key).toEqual(mediaKey(ch.mediaKey, peer, session, "host", "video"));
    expect(key).not.toEqual(mediaKey(ch.mediaKey, peer, session, "guest", "video"));
    expect(key).not.toEqual(mediaKey(ch.mediaKey, peer, session, "host", "audio"));
    expect(key).not.toEqual(mediaKey(ch.mediaKey, peer, "34".repeat(16), "host", "video"));
    expect(() => mediaKey(ch.mediaKey, peer, "", "host", "video")).toThrow();
  });

  test("authenticates frames, permits bounded reordering and rejects replay", () => {
    const key = newSecret();
    const send = mediaCipher(key);
    const receive = mediaCipher(key);
    const data = new TextEncoder().encode("private encoded media");
    const frames = [send.seal(data.buffer), send.seal(data.buffer), send.seal(data.buffer)];
    expect(new TextDecoder().decode(new Uint8Array(frames[0] as ArrayBuffer))).not.toContain(
      "private encoded media",
    );
    const tampered = new Uint8Array((frames[2] as ArrayBuffer).slice(0));
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => receive.open(tampered.buffer)).toThrow();
    expect(new Uint8Array(receive.open(frames[2] as ArrayBuffer))).toEqual(data);
    expect(new Uint8Array(receive.open(frames[0] as ArrayBuffer))).toEqual(data);
    expect(new Uint8Array(receive.open(frames[1] as ArrayBuffer))).toEqual(data);
    expect(() => receive.open(frames[2] as ArrayBuffer)).toThrow();
    expect(() => mediaCipher(newSecret()).open(frames[0] as ArrayBuffer)).toThrow();
    expect(() => receive.open(data.buffer)).toThrow();
  });
});
