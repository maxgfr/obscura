/** Settings, passphrase, recordings library, sharing a layout, and live. */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { goLive, live, stopLive } from "../../live/whip";
import { formatBytes } from "../../record/names";
import {
  deriving,
  lastSaved,
  rec,
  recordings,
  refreshLibrary,
  sealKey,
  setPassphrase,
  storage,
} from "../../record/session";
import { deleteRecording, readRecording, type StoredRecording } from "../../record/storage";
import { engine } from "../../studio/engine";
import { encodeLink } from "../../studio/scene";
import { doc } from "../../studio/store";
import { saveOut } from "../save";
import { COUNTDOWNS, type Countdown, setSettings, settings } from "../settings";
import { toast } from "../toast";
import { Icon } from "./Icons";
import { Sheet } from "./Sheet";

export function PassphraseSheet(props: {
  open: boolean;
  onClose: () => void;
  onDone?: () => void;
}): JSX.Element {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const busy = deriving.value;
  useEffect(() => {
    if (!props.open) {
      setA("");
      setB("");
      setErr(null);
    }
  }, [props.open]);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (a.length < 8) return setErr("Use at least 8 characters; a few random words is best.");
    if (a !== b) return setErr("The two passphrases differ.");
    setErr(null);
    try {
      await setPassphrase(a);
      setA("");
      setB("");
      props.onClose();
      props.onDone?.();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    }
  };
  return (
    <Sheet
      open={props.open}
      title="Encryption passphrase"
      onClose={props.onClose}
      testid="passphrase-sheet"
    >
      <form class="stack" onSubmit={submit}>
        <p class="small">
          Recordings are sealed with XChaCha20-Poly1305 under a key stretched from this passphrase
          (Argon2id). The key is kept in memory for this session only, the passphrase not at all.{" "}
          <strong>Without it, a sealed recording cannot be opened</strong> — there is no recovery.
        </p>
        <label class="field">
          <span class="field-label">Passphrase</span>
          <input
            type="password"
            autocomplete="new-password"
            value={a}
            onInput={(e) => setA(e.currentTarget.value)}
            data-testid="passphrase"
          />
        </label>
        <label class="field">
          <span class="field-label">Again</span>
          <input
            type="password"
            autocomplete="new-password"
            value={b}
            onInput={(e) => setB(e.currentTarget.value)}
            data-testid="passphrase-confirm"
          />
        </label>
        {err && (
          <p class="error small" role="alert">
            {err}
          </p>
        )}
        <button
          type="submit"
          class="btn btn-primary"
          disabled={busy}
          data-testid="passphrase-submit"
        >
          {busy ? "Deriving key…" : "Use this passphrase"}
        </button>
        <p class="small muted">
          Open sealed files with the CLI: <code>obscura decrypt file.mp4.obscura</code>
        </p>
      </form>
    </Sheet>
  );
}

export function SettingsSheet(props: {
  open: boolean;
  onClose: () => void;
  onPassphrase: () => void;
}): JSX.Element {
  const s = settings.value;
  const busy = rec.value.kind !== "idle";
  const est = storage.value;
  useEffect(() => {
    if (props.open) void refreshLibrary();
  }, [props.open]);
  return (
    <Sheet open={props.open} title="Settings" onClose={props.onClose} testid="settings-sheet">
      <div class="stack">
        <fieldset class="group" disabled={busy}>
          <legend>Recording</legend>
          <label class="field">
            <span class="field-label">Format</span>
            <select
              value={s.container}
              onChange={(e) => setSettings({ container: e.currentTarget.value as "mp4" | "webm" })}
              data-testid="container"
            >
              <option value="mp4">MP4 (H.264 when available)</option>
              <option value="webm">WebM (VP9 / AV1)</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">Quality</span>
            <select
              value={s.quality}
              onChange={(e) =>
                setSettings({ quality: e.currentTarget.value as "standard" | "high" })
              }
            >
              <option value="standard">Standard</option>
              <option value="high">High (bigger files)</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">Countdown</span>
            <select
              value={s.countdown}
              onChange={(e) =>
                setSettings({ countdown: Number(e.currentTarget.value) as Countdown })
              }
              data-testid="countdown-setting"
            >
              {COUNTDOWNS.map((n) => (
                <option key={n} value={n}>
                  {n ? `${n} seconds` : "None"}
                </option>
              ))}
            </select>
          </label>
          <label class="check">
            <input
              type="checkbox"
              checked={s.encrypt}
              onChange={(e) => {
                setSettings({ encrypt: e.currentTarget.checked });
                if (e.currentTarget.checked && !sealKey.value) props.onPassphrase();
              }}
              data-testid="encrypt"
            />
            Encrypt recordings with a passphrase
          </label>
          {s.encrypt && (
            <p class="small">
              {sealKey.value ? "A passphrase is set for this session. " : "No passphrase yet. "}
              <button type="button" class="link" onClick={props.onPassphrase}>
                {sealKey.value ? "Change it" : "Set it"}
              </button>
            </p>
          )}
        </fieldset>
        <fieldset class="group">
          <legend>Preview</legend>
          <label class="check">
            <input
              type="checkbox"
              checked={s.guides}
              onChange={(e) => setSettings({ guides: e.currentTarget.checked })}
            />
            Show centre lines and the title-safe area (never recorded)
          </label>
        </fieldset>
        <fieldset class="group">
          <legend>Privacy</legend>
          <ul class="small facts">
            <li>Nothing leaves this device: the recording page cannot connect anywhere.</li>
            <li>
              Recordings are written to this site's private storage as they are made, then saved
              where you choose.
            </li>
            <li>Layouts are saved in this browser; device names and ids never are.</li>
            {est && (
              <li>
                Storage: {formatBytes(est.usage)} used of {formatBytes(est.quota)} available.
              </li>
            )}
          </ul>
        </fieldset>
        <fieldset class="group">
          <legend>Live</legend>
          <p class="small">
            Streaming over WHIP needs a network connection, so it lives on a separate page with its
            own, wider security policy. Your scenes come along.
          </p>
          <a class="btn sm" href="./live.html" data-testid="live-link">
            <Icon name="broadcast" size={15} /> Open live mode
          </a>
        </fieldset>
        <p class="small muted">
          Open source, MIT.{" "}
          <a href="https://github.com/maxgfr/obscura" rel="noopener noreferrer" target="_blank">
            Source and CLI
          </a>
          {" · "}
          <a href="./about/" rel="noopener noreferrer" target="_blank">
            About obscura
          </a>
        </p>
      </div>
    </Sheet>
  );
}

/** Stable, so that a re-render does not take the focus back. */
const focus = (el: HTMLButtonElement | null) => el?.focus();

export function RecordingsSheet(props: { open: boolean; onClose: () => void }): JSX.Element {
  useEffect(() => {
    if (props.open) void refreshLibrary();
  }, [props.open]);
  // The recording whose deletion is being confirmed.
  const [asking, setAsking] = useState<string | null>(null);
  useEffect(() => setAsking(null), [props.open]);
  const list = recordings.value;
  const remove = async (r: StoredRecording) => {
    setAsking(null);
    try {
      await deleteRecording(r.name);
      if (lastSaved.value?.name === r.name) lastSaved.value = null;
    } catch {
      toast("Could not delete it: close other obscura tabs and try again.", "warn");
    }
    await refreshLibrary();
  };
  return (
    <Sheet
      open={props.open}
      title="Recordings"
      onClose={props.onClose}
      wide
      testid="recordings-sheet"
    >
      <div class="stack">
        <p class="small muted">
          Kept in this browser's private storage until you delete them. Save them somewhere safe;
          clearing site data deletes them.
        </p>
        {list.length === 0 ? (
          <p class="empty">No recordings yet.</p>
        ) : (
          <ul class="files" data-testid="recordings">
            {list.map((r) => {
              const display = r.name.replace(/\.part$/, "");
              return (
                <li key={r.name} class="file">
                  <div class="file-main">
                    <span class="file-name">
                      {r.sealed && <Icon name="lock" size={14} label="Encrypted" />} {display}
                    </span>
                    <span class="small muted tabular">
                      {formatBytes(r.size)} · {new Date(r.modified).toLocaleString()}
                      {r.interrupted && (
                        <span
                          class="badge badge-warn"
                          title="The tab closed or crashed during this recording"
                        >
                          Interrupted — playable up to the cut
                        </span>
                      )}
                      {r.writing && <span class="badge">Recording…</span>}
                      {r.memory && (
                        <span class="badge badge-warn">In memory — save it before closing</span>
                      )}
                    </span>
                  </div>
                  {asking === r.name ? (
                    <fieldset class="file-actions" aria-label={`Delete ${display}?`}>
                      <button
                        type="button"
                        class="btn sm btn-danger"
                        onClick={() => void remove(r)}
                        data-testid="confirm-delete"
                      >
                        Delete for good
                      </button>
                      <button
                        type="button"
                        class="btn sm"
                        ref={focus}
                        onClick={() => setAsking(null)}
                      >
                        Keep
                      </button>
                    </fieldset>
                  ) : (
                    <div class="file-actions">
                      <button
                        type="button"
                        class="btn sm"
                        disabled={r.writing}
                        onClick={() => void saveOut(r.name, () => readRecording(r.name))}
                        data-testid="save-recording"
                      >
                        <Icon name="download" size={15} /> Save…
                      </button>
                      <button
                        type="button"
                        class="icon-btn sm"
                        disabled={r.writing}
                        aria-label={`Delete ${display}`}
                        title="Delete"
                        onClick={() => setAsking(r.name)}
                        data-testid="delete-recording"
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Sheet>
  );
}

export function ShareSheet(props: { open: boolean; onClose: () => void }): JSX.Element {
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!props.open) return;
    setLink("");
    setError(null);
    encodeLink(doc.value).then(
      (frag) => {
        const u = new URL(location.href);
        u.search = "";
        u.hash = frag;
        setLink(u.href);
      },
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    );
  }, [props.open]);
  return (
    <Sheet open={props.open} title="Share this layout" onClose={props.onClose} testid="share-sheet">
      <div class="stack">
        <p class="small">
          The link carries your scenes and layout in its <code>#fragment</code>, which browsers
          never send to a server. It contains no capture, no device and no image: whoever opens it
          picks their own screen and camera.
        </p>
        <textarea
          class="mono small"
          readOnly
          rows={4}
          value={link}
          aria-label="Layout link"
          data-testid="share-link"
        />
        {error && (
          <p class="error small" role="alert">
            {error}
          </p>
        )}
        <button
          type="button"
          class="btn btn-primary"
          disabled={!link}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(link);
              toast("Link copied.");
            } catch {
              toast("Copy failed: select the link and copy it.", "warn");
            }
          }}
        >
          <Icon name="copy" size={15} /> Copy link
        </button>
      </div>
    </Sheet>
  );
}

export function LivePanel(): JSX.Element {
  const [endpoint, setEndpoint] = useState("");
  const [token, setToken] = useState("");
  const state = live.value;
  const on = state.kind === "connecting" || state.kind === "live";
  return (
    <section class="panel live-panel" aria-labelledby="live-title" data-testid="live-panel">
      <header class="panel-head">
        <h2 id="live-title">Live (WHIP)</h2>
        {state.kind === "live" && <span class="badge badge-live">LIVE</span>}
      </header>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const en = engine;
          if (!en) return;
          if (on) void stopLive();
          else {
            void en.mixer.resume();
            void goLive(endpoint, token, en.videoTrack, en.mixer.track);
          }
        }}
      >
        <label class="field">
          <span class="field-label">WHIP URL</span>
          <input
            type="url"
            inputMode="url"
            placeholder="https://…"
            value={endpoint}
            disabled={on}
            onInput={(e) => setEndpoint(e.currentTarget.value)}
            data-testid="whip-url"
          />
        </label>
        <label class="field">
          <span class="field-label">Bearer token</span>
          <input
            type="password"
            autocomplete="off"
            value={token}
            disabled={on}
            onInput={(e) => setToken(e.currentTarget.value)}
            data-testid="whip-token"
          />
          <span class="field-hint">Kept in memory only, sent to this URL only.</span>
        </label>
        <button
          type="submit"
          class={on ? "btn btn-stop" : "btn btn-primary"}
          disabled={!on && !endpoint}
          data-testid="go-live"
        >
          <Icon name="broadcast" size={16} />
          {state.kind === "connecting" ? "Connecting…" : on ? "End stream" : "Go live"}
        </button>
        {state.kind === "error" && (
          <p class="error small" role="alert">
            {state.message}
          </p>
        )}
      </form>
    </section>
  );
}
