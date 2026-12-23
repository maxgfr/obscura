import { afterEach, expect, test } from "bun:test";
import { DEFAULTS, parseSettings } from "../ui/settings";
import { cancelCountdown, countIn, rec, secondsLeft } from "./session";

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
  expect(rec.value.kind).toBe("idle");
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
  expect(rec.value.kind).toBe("idle");
});
