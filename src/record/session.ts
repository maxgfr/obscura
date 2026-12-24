/**
 * The recording session: the optional passphrase key, the current
 * recording, and the library of recordings kept on this device.
 */
import { signal } from "@preact/signals";
import type { AudioBlock } from "../audio/mixer";
import type { SealKey } from "../crypto/stream";
import { trustedScriptUrl } from "../security";
import { settings } from "../ui/settings";
import type { Recording } from "./recorder";
import {
  listRecordings,
  persistStorage,
  type Saved,
  type StoredRecording,
  storageEstimate,
} from "./storage";

export type RecState =
  | { kind: "idle" }
  | { kind: "countdown"; endsAt: number }
  | { kind: "starting" }
  | {
      kind: "recording" | "paused";
      rec: Recording;
      startedAt: number;
      pausedMs: number;
      pausedAt: number | null;
    }
  | { kind: "stopping" };

export const rec = signal<RecState>({ kind: "idle" });
export const lastSaved = signal<Saved | null>(null);
export const recordings = signal<StoredRecording[]>([]);
export const storage = signal<{ usage: number; quota: number } | null>(null);
export const recError = signal<string | null>(null);

/** The session's encryption key; the passphrase itself is never kept. */
export const sealKey = signal<SealKey | null>(null);
/** True while a passphrase is being stretched. */
export const deriving = signal(false);

export async function setPassphrase(passphrase: string): Promise<void> {
  if (!passphrase) {
    sealKey.value = null;
    return;
  }
  deriving.value = true;
  const worker = new Worker(trustedScriptUrl(__KDF_WORKER_URL__) as string, { type: "module" });
  try {
    const { key, salt } = await new Promise<{ key: Uint8Array; salt: Uint8Array }>((ok, fail) => {
      worker.onmessage = (
        e: MessageEvent<{ key?: Uint8Array; salt?: Uint8Array; error?: string }>,
      ) => {
        if (e.data.key && e.data.salt) ok({ key: e.data.key, salt: e.data.salt });
        else fail(new Error(e.data.error ?? "key derivation failed"));
      };
      worker.onerror = () => fail(new Error("key derivation failed"));
      worker.postMessage({ passphrase });
    });
    sealKey.value = { key, salt };
  } finally {
    worker.terminate();
    deriving.value = false;
  }
}

export async function refreshLibrary(): Promise<void> {
  try {
    recordings.value = await listRecordings();
  } catch {
    recordings.value = [];
  }
  storage.value = await storageEstimate();
}

type WakeLock = { release(): Promise<void> };
let wakeLock: WakeLock | null = null;

async function requestWake(): Promise<void> {
  if (document.visibilityState === "hidden") return;
  try {
    wakeLock =
      (await (
        navigator as { wakeLock?: { request(t: "screen"): Promise<WakeLock> } }
      ).wakeLock?.request("screen")) ?? null;
  } catch {
    wakeLock = null;
  }
}

/** Keeps the screen awake. The browser lets go of it with a hidden tab: asked again on return. */
async function holdWake(on: boolean): Promise<void> {
  if (on) {
    document.addEventListener("visibilitychange", requestWake);
    await requestWake();
    return;
  }
  document.removeEventListener("visibilitychange", requestWake);
  const held = wakeLock;
  wakeLock = null;
  await held?.release().catch(() => {});
}

/** Why a recording failed, in words: the browser says "QuotaExceededError" for a full disk. */
export function reason(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  if (/QuotaExceeded/.test(text)) return "there is no room left on this device";
  return err instanceof Error ? err.message : text;
}

export interface Program {
  canvas: HTMLCanvasElement;
  video: MediaStreamTrack;
  audio: MediaStreamTrack | null;
  clock: () => number;
  tap: (fn: (b: AudioBlock) => void) => Promise<() => void>;
  onFrame: (fn: (() => void) | null) => void;
  size: { width: number; height: number; fps: number };
}

let endCountdown: ((go: boolean) => void) | null = null;

/**
 * Wait before a recording. False when it was cancelled, or when something else is under way.
 * When true, the recording counts as starting: `startRecording` or `notStarted` must follow, with
 * no idle instant in between, when a waiting update would reload the page.
 */
export async function countIn(seconds: number): Promise<boolean> {
  if (rec.value.kind !== "idle") return false;
  if (seconds <= 0) {
    rec.value = { kind: "starting" };
    return true;
  }
  recError.value = null;
  rec.value = { kind: "countdown", endsAt: performance.now() + seconds * 1000 };
  const go = await new Promise<boolean>((done) => {
    const timer = setTimeout(done, seconds * 1000, true);
    endCountdown = (go) => {
      clearTimeout(timer);
      done(go);
    };
  });
  endCountdown = null;
  rec.value = { kind: go ? "starting" : "idle" };
  return go;
}

export function cancelCountdown(): void {
  endCountdown?.(false);
}

/** After `countIn`, when no recording followed. */
export function notStarted(): void {
  if (rec.value.kind === "starting") rec.value = { kind: "idle" };
}

/** Whole seconds left before the recording starts, never 0 while it is still to come. */
export function secondsLeft(s: RecState, now: number): number {
  return s.kind === "countdown" ? Math.max(1, Math.ceil((s.endsAt - now) / 1000)) : 0;
}

/** Once `countIn` said so. */
export async function startRecording(p: Program): Promise<void> {
  if (rec.value.kind !== "starting") return;
  recError.value = null;
  try {
    void persistStorage();
    const { startRecording: start } = await import("./recorder");
    const s = settings.value;
    const r = await start({
      canvas: p.canvas,
      clock: p.clock,
      tap: p.tap,
      onFrame: p.onFrame,
      video: p.video,
      audio: p.audio,
      width: p.size.width,
      height: p.size.height,
      fps: p.size.fps,
      container: s.container,
      quality: s.quality,
      seal: s.encrypt ? sealKey.value : null,
    });
    rec.value = {
      kind: "recording",
      rec: r,
      startedAt: performance.now(),
      pausedMs: 0,
      pausedAt: null,
    };
    void holdWake(true);
    r.failed.catch(async (err: unknown) => {
      if (rec.value.kind !== "recording" && rec.value.kind !== "paused") return;
      recError.value = `Recording stopped: ${reason(err)}. What was recorded is kept, under Recordings.`;
      await stopRecording();
    });
  } catch (err) {
    rec.value = { kind: "idle" };
    recError.value = `Could not start recording: ${reason(err)}.`;
  }
}

export function togglePause(): void {
  const s = rec.value;
  if (s.kind === "recording") {
    s.rec.pause();
    rec.value = { ...s, kind: "paused", pausedAt: performance.now() };
  } else if (s.kind === "paused") {
    s.rec.resume();
    rec.value = {
      ...s,
      kind: "recording",
      pausedMs: s.pausedMs + (performance.now() - (s.pausedAt ?? performance.now())),
      pausedAt: null,
    };
  }
}

export async function stopRecording(): Promise<void> {
  const s = rec.value;
  if (s.kind !== "recording" && s.kind !== "paused") return;
  rec.value = { kind: "stopping" };
  try {
    lastSaved.value = await s.rec.stop();
  } catch (err) {
    // The first failure is the one to tell: this one only follows from it.
    recError.value ??= `Could not finish the file: ${reason(err)}. The partial recording is listed under Recordings.`;
  } finally {
    void holdWake(false);
    rec.value = { kind: "idle" };
    await refreshLibrary();
  }
}

export function elapsed(s: RecState, now: number): number {
  if (s.kind !== "recording" && s.kind !== "paused") return 0;
  const paused = s.pausedMs + (s.pausedAt !== null ? now - s.pausedAt : 0);
  return Math.max(0, now - s.startedAt - paused);
}
