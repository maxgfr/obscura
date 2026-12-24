/** Preferences (never secrets): saved in localStorage, validated when read back. */
import { effect, signal } from "@preact/signals";
import type { Container } from "../record/recorder";

export const COUNTDOWNS = [0, 3, 5, 10] as const;
export type Countdown = (typeof COUNTDOWNS)[number];

export interface Settings {
  container: Container;
  quality: "standard" | "high";
  /** Seconds between Record and the first frame, to get ready or change window. */
  countdown: Countdown;
  /** Seal recordings with the session passphrase (asked each session, never stored). */
  encrypt: boolean;
  /** Show a centre guide and safe areas over the preview (never recorded). */
  guides: boolean;
}

export const SETTINGS_KEY = "obscura.settings.v1";
export const DEFAULTS: Settings = {
  container: "mp4",
  quality: "standard",
  countdown: 0,
  encrypt: false,
  guides: false,
};

export function parseSettings(raw: unknown): Settings {
  const s = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    container: s.container === "webm" ? "webm" : "mp4",
    quality: s.quality === "high" ? "high" : "standard",
    countdown: COUNTDOWNS.find((n) => n === s.countdown) ?? 0,
    encrypt: s.encrypt === true,
    guides: s.guides === true,
  };
}

/** What is in localStorage, as last read or written by this page. */
let stored: string | null = null;

function load(): Settings {
  try {
    const raw = globalThis.localStorage?.getItem(SETTINGS_KEY) ?? null;
    stored = raw;
    return raw ? parseSettings(JSON.parse(raw)) : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export const settings = signal<Settings>(load());

effect(() => {
  const json = JSON.stringify(settings.value);
  try {
    globalThis.localStorage?.setItem(SETTINGS_KEY, json);
    stored = json;
  } catch {
    // Blocked storage: preferences last for this session.
  }
});

/** The settings to change: another tab may have saved some that this one has not heard of yet. */
function latest(): Settings {
  try {
    const now = globalThis.localStorage?.getItem(SETTINGS_KEY) ?? null;
    if (now !== null && now !== stored) return load();
  } catch {
    // Blocked storage: this page's own.
  }
  return settings.value;
}

export function setSettings(patch: Partial<Settings>): void {
  settings.value = { ...latest(), ...patch };
}

/**
 * Takes what another tab saved: this one would otherwise write its older copy back over it with
 * its next change, and encryption turned on there would go off by itself. Read from the storage,
 * not from the event: what is taken is written again, and must not undo a later change.
 */
export function followOtherTabs(target: EventTarget): void {
  target.addEventListener("storage", (e) => {
    const { key, newValue } = e as StorageEvent;
    if (key === SETTINGS_KEY && newValue) settings.value = load();
  });
}
if (typeof window !== "undefined") followOtherTabs(window);
