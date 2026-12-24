import { afterEach, expect, setSystemTime, test } from "bun:test";
import { type RecordOptions, startRecording } from "./recorder";
import { deleteRecording, listRecordings, readRecording } from "./storage";

/** A browser without WebCodecs nor private storage: each recording holds the word it was given. */
let word = "";
class FakeRecorder extends EventTarget {
  static isTypeSupported = () => true;
  state = "inactive";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  start(): void {
    this.state = "recording";
  }
  stop(): void {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([word]) });
    this.dispatchEvent(new Event("stop"));
  }
}
Object.assign(globalThis, { MediaRecorder: FakeRecorder, MediaStream: class {} });
afterEach(() => {
  setSystemTime();
});

const options = {
  container: "webm",
  quality: "standard",
  video: {},
  audio: {},
  seal: null,
} as unknown as RecordOptions;

test("two recordings of the same second are both kept", async () => {
  setSystemTime(new Date(2026, 11, 23, 12, 0, 0));
  for (word of ["first", "second"]) await (await startRecording(options)).stop();

  const listed = await listRecordings();
  const texts = await Promise.all(listed.map(async (r) => (await readRecording(r.name)).text()));
  expect(texts.sort()).toEqual(["first", "second"]);
  expect(listed.map((r) => r.name).sort()).toEqual([
    "obscura-20261223-120000-2.webm",
    "obscura-20261223-120000.webm",
  ]);
  for (const r of listed) await deleteRecording(r.name);
});

test("a last part that cannot be read is told, not saved as a whole recording", async () => {
  word = "lost";
  const { arrayBuffer } = Blob.prototype;
  Blob.prototype.arrayBuffer = () => Promise.reject(new Error("the disk is full"));
  try {
    await expect((await startRecording(options)).stop()).rejects.toThrow("the disk is full");
  } finally {
    Blob.prototype.arrayBuffer = arrayBuffer;
  }
  for (const r of await listRecordings()) await deleteRecording(r.name);
});
