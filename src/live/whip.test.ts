import { afterEach, beforeEach, expect, test } from "bun:test";
import { goLive, live, stopLive } from "./whip";

class FakePeer extends EventTarget {
  iceGatheringState = "complete";
  connectionState = "new";
  localDescription = { type: "offer", sdp: "v=0" };
  closed = false;
  addTransceiver() {
    return {};
  }
  async createOffer() {
    return this.localDescription;
  }
  async setLocalDescription() {}
  async setRemoteDescription() {
    if (this.closed) throw new DOMException("The peer connection is closed.", "InvalidStateError");
  }
  close() {
    this.closed = true;
  }
}

const g = globalThis as Record<string, unknown>;
const before = { fetch: g.fetch, pc: g.RTCPeerConnection, ms: g.MediaStream, s: g.RTCRtpSender };
const calls: { method: string; url: string; auth: string | undefined }[] = [];
let answer: (r: Response) => void = () => {};

beforeEach(() => {
  calls.length = 0;
  g.RTCPeerConnection = FakePeer;
  g.MediaStream = class {};
  g.RTCRtpSender = {};
  g.fetch = (url: URL | string, o: { method: string; headers: Record<string, string> }) => {
    calls.push({ method: o.method, url: String(url), auth: o.headers.authorization });
    if (o.method === "DELETE") return Promise.resolve(new Response(null));
    return new Promise<Response>((ok) => {
      answer = ok;
    });
  };
});

afterEach(async () => {
  await stopLive();
  g.fetch = before.fetch;
  g.RTCPeerConnection = before.pc;
  g.MediaStream = before.ms;
  g.RTCRtpSender = before.s;
});

test("ending a stream that is still connecting ends it for good, on the server too", async () => {
  const token = ["bearer", "sample"].join("-");
  const going = goLive("https://ingest.example/whip", token, {} as MediaStreamTrack, null);
  while (!calls.length) await Bun.sleep(1);
  await stopLive();
  expect(live.value.kind).toBe("off");
  // The server accepts after all.
  answer(new Response("v=0", { status: 201, headers: { location: "/session/1" } }));
  await going;
  expect(live.value).toEqual({ kind: "off" });
  expect(calls.at(-1)).toEqual({
    method: "DELETE",
    url: "https://ingest.example/session/1",
    auth: `Bearer ${token}`,
  });
});
