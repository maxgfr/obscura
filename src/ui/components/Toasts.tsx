/**
 * Short messages. A modal sheet hides and disables everything outside it, so
 * an open sheet shows them itself (see Sheet.tsx).
 */
import type { JSX } from "preact";
import { dismiss, toasts } from "../toast";
import { Icon } from "./Icons";

export function Toasts(): JSX.Element {
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.value.map((t) => (
        <div key={t.id} class={`toast toast-${t.tone}`}>
          {t.tone !== "info" && <Icon name="alert" size={16} />}
          <span>{t.text}</span>
          {t.action && (
            <button
              type="button"
              class="btn sm"
              onClick={() => {
                t.action?.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
