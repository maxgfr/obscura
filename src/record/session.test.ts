import { afterEach, expect, test } from "bun:test";
import { effect } from "@preact/signals";
import { wouldLose } from "../ui/busy";
import { DEFAULTS, parseSettings } from "../ui/settings";
import {
  cancelCountdown,
  countIn,
  notStarted,
  type Program,
  rec,
  secondsLeft,
  startRecording,
  stopRecording,
} from "./session";
import { deleteRecording, listRecordings } from "./storage";

afterEach(() => {
  rec.value = { kind: "idle" };
});

test("the countdown shows whole seconds, then lets the recording start", async () => {
  const waiting = countIn(0.05);
  expect(rec.value.kind).toBe("countdown");
  expect(secondsLeft({ kind: "countdown", endsAt: 3000 }, 0)).toBe(3);
  expect(secondsLeft({ kind: "countdown", endsAt: 3000 }, 1)).toBe(3);
  expect(secondsLeft({ kind: "countdown", endsAt: 3000 }, 2100)).toBe(1);
  // The timer may be a little late: never "Starts in 0".
  expect(secondsLeft({ kind: "countdown", endsAt: 3000 }, 3010)).toBe(1);
  expect(await waiting).toBe(true);
  expect(rec.value.kind).toBe("starting");
});

test("an update accepted in another tab does not reload the page as the countdown ends", async () => {
  const waiting = countIn(0.05);
  let reloads = 0;
  const stop = effect(() => {
    if (!wouldLose()) reloads++;
  });
  await waiting;
  expect(reloads).toBe(0);
  // Nothing was recorded in the end: the page is free again.
  notStarted();
  expect(reloads).toBe(1);
  stop();
});

test("a cancelled countdown starts nothing", async () => {
  const waiting = countIn(60);
  cancelCountdown();
  expect(await waiting).toBe(false);
  expect(rec.value.kind).toBe("idle");
});

test("a second Record during the countdown is ignored", async () => {
  const first = countIn(60);
  expect(await countIn(60)).toBe(false);
  expect(rec.value.kind).toBe("countdown");
  cancelCountdown();
  await first;
});

test("no countdown unless it is asked for, and an unknown one is dropped", async () => {
  expect(DEFAULTS.countdown).toBe(0);
  expect(parseSettings({ quality: "high" }).countdown).toBe(0);
  expect(parseSettings({ countdown: 5 }).countdown).toBe(5);
  expect(parseSettings({ countdown: 9999 }).countdown).toBe(0);
  expect(await countIn(0)).toBe(true);
  expect(rec.value.kind).toBe("starting");
  expect(await countIn(0)).toBe(false);
});

test("the screen is kept awake again after the tab was hidden during a recording", async () => {
  // As the browser does: a lock is dropped with the tab, and none is given while it is hidden.
  let awake = false;
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const show = (visibilityState: string) => {
    page.visibilityState = visibilityState;
    if (visibilityState === "hidden") awake = false;
    page.dispatchEvent(new Event("visibilitychange"));
  };
  const request = async () => {
    if (page.visibilityState === "hidden") throw new Error("NotAllowedError");
    awake = true;
    const release = async () => {
      awake = false;
    };
    return { release };
  };
  class Recorder extends EventTarget {
    static isTypeSupported = () => true;
    state = "recording";
    start(): void {}
    stop(): void {
      this.state = "inactive";
      this.dispatchEvent(new Event("stop"));
    }
  }
  const globals: Record<string, unknown> = {
    document: page,
    MediaRecorder: Recorder,
    MediaStream: class {},
  };
  const before = Object.fromEntries(
    Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
  );
  for (const [k, value] of Object.entries(globals))
    Object.defineProperty(globalThis, k, { value, configurable: true });
  Object.defineProperty(navigator, "wakeLock", { value: { request }, configurable: true });
  try {
    await countIn(0);
    await startRecording({ video: {}, audio: {}, size: {} } as unknown as Program);
    await Bun.sleep(0);
    expect(awake).toBe(true);
    show("hidden");
    expect(awake).toBe(false);
    show("visible");
    await Bun.sleep(0);
    expect(awake).toBe(true);

    await stopRecording();
    await Bun.sleep(0);
    expect(awake).toBe(false);
    show("hidden");
    show("visible");
    await Bun.sleep(0);
    expect(awake).toBe(false);
  } finally {
    for (const r of await listRecordings()) await deleteRecording(r.name);
    Reflect.deleteProperty(navigator, "wakeLock");
    for (const [k, d] of Object.entries(before)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else Reflect.deleteProperty(globalThis, k);
    }
  }
});
