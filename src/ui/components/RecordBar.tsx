/** Record, pause and stop; the timer, the size on disk and whether the file is sealed. */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { formatBytes, formatDuration } from "../../record/names";
import {
  cancelCountdown,
  countIn,
  elapsed,
  lastSaved,
  notStarted,
  rec,
  recError,
  sealKey,
  secondsLeft,
  startRecording,
  stopRecording,
  togglePause,
} from "../../record/session";
import { engine } from "../../studio/engine";
import { doc } from "../../studio/store";
import { saveOut } from "../save";
import { settings } from "../settings";
import { Icon } from "./Icons";

export function useNow(active: boolean, ms = 500): number {
  const [now, setNow] = useState(performance.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(performance.now()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return now;
}

/** Ask for the passphrase when recordings are to be sealed and there is none yet. */
function lacksKey(onNeedKey: () => void): boolean {
  if (!settings.value.encrypt || sealKey.value) return false;
  onNeedKey();
  return true;
}

export async function record(onNeedKey: () => void): Promise<void> {
  const e = engine;
  if (!e || lacksKey(onNeedKey)) return;
  // Asked within the click: a browser may refuse it later.
  const sound = e.mixer.resume();
  if (!(await countIn(settings.value.countdown))) return;
  try {
    await sound;
    // Encryption may have been turned on during the countdown.
    if (lacksKey(onNeedKey)) return;
    await startRecording({
      canvas: e.canvas,
      video: e.videoTrack,
      audio: e.mixer.track,
      clock: () => e.mixer.now,
      tap: (fn) => e.mixer.tap(fn),
      onFrame: (fn) => {
        e.frameHook = fn;
      },
      size: doc.value.canvas,
    });
  } finally {
    notStarted();
  }
}

export function RecordBar(props: { onNeedKey: () => void; onPip?: () => void }): JSX.Element {
  const s = rec.value;
  const active = s.kind === "recording" || s.kind === "paused";
  const now = useNow(active || s.kind === "countdown", active ? 500 : 100);
  const sealed = settings.value.encrypt;
  const saved = lastSaved.value;

  return (
    <div class="recbar" data-testid="recbar">
      {active ? (
        <>
          <button
            type="button"
            class="btn btn-stop"
            onClick={() => void stopRecording()}
            data-testid="stop"
          >
            <Icon name="stop" /> Stop
          </button>
          <button
            type="button"
            class="btn"
            onClick={togglePause}
            aria-pressed={s.kind === "paused"}
            data-testid="pause"
          >
            <Icon name={s.kind === "paused" ? "play" : "pause"} />
            {s.kind === "paused" ? "Resume" : "Pause"}
          </button>
          <span class={s.kind === "paused" ? "rec-status paused" : "rec-status"} role="timer">
            <span class="rec-dot" />
            <span class="tabular">{formatDuration(elapsed(s, now))}</span>
            <span class="tabular muted">{formatBytes(s.rec.bytes())}</span>
          </span>
        </>
      ) : s.kind === "countdown" ? (
        <button type="button" class="btn btn-rec" onClick={cancelCountdown} data-testid="countdown">
          <span class="tabular">Starts in {secondsLeft(s, now)}</span> · Cancel
        </button>
      ) : (
        <button
          type="button"
          class="btn btn-rec"
          disabled={s.kind !== "idle"}
          onClick={() => void record(props.onNeedKey)}
          data-testid="record"
        >
          <span class="rec-dot" />
          {s.kind === "starting" ? "Starting…" : s.kind === "stopping" ? "Saving…" : "Record"}
        </button>
      )}
      <span
        class={sealed ? "chip chip-ok" : "chip"}
        title={
          sealed
            ? sealKey.value
              ? "Recordings are encrypted with your session passphrase."
              : "You will be asked for a passphrase."
            : "Recordings are not encrypted."
        }
      >
        <Icon name={sealed ? "lock" : "unlock"} size={14} />
        {sealed ? "Encrypted" : "Not encrypted"}
      </span>
      {active && (
        <span class="chip" title="Engine and codec">
          {s.rec.engine === "webcodecs" ? s.rec.codec.toUpperCase() : "MediaRecorder"}
          {s.rec.sink === "memory" ? " · in memory" : ""}
        </span>
      )}
      {props.onPip && (
        <button
          type="button"
          class="icon-btn"
          onClick={props.onPip}
          aria-label="Pop out recording controls"
          title="Pop out controls (stays on top)"
        >
          <Icon name="pip" />
        </button>
      )}
      {!active && saved && s.kind === "idle" && (
        <span class="saved" data-testid="saved">
          <span class="small">
            {saved.kind === "memory" ? "Not on disk yet: save " : "Saved "}
            <strong>{saved.name.replace(/\.part$/, "")}</strong> · {formatBytes(saved.size)}
          </span>
          <button
            type="button"
            class="btn sm"
            onClick={() => void saveOut(saved.name, () => saved.file)}
            data-testid="save-last"
          >
            <Icon name="download" size={15} /> Save…
          </button>
        </span>
      )}
      {recError.value && (
        <p class="rec-error" role="alert">
          {recError.value}
        </p>
      )}
    </div>
  );
}
