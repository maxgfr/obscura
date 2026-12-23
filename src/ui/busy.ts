/** What a reload, a closed tab or a new layout would interrupt. */
import { effect } from "@preact/signals";
import { joined, room } from "../live/room-state";
import { live } from "../live/whip";
import { rec } from "../record/session";
import { unsavedInMemory } from "../record/storage";

/** Recording, streaming, or in a room. */
export function inUse(): boolean {
  const l = live.value.kind;
  return (
    rec.value.kind !== "idle" ||
    l === "connecting" ||
    l === "live" ||
    room.value.kind !== "off" ||
    joined.value
  );
}

/** Leaving the page now would lose something. */
export function wouldLose(): boolean {
  return inUse() || unsavedInMemory.value;
}

function ask(e: BeforeUnloadEvent): void {
  e.preventDefault();
}

/** The browser asks before closing the tab, only while there is something to lose. */
export function guardLeaving(): () => void {
  const stop = effect(() => {
    if (wouldLose()) window.addEventListener("beforeunload", ask);
    else window.removeEventListener("beforeunload", ask);
  });
  return () => {
    stop();
    window.removeEventListener("beforeunload", ask);
  };
}
