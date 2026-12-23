/** Saving a recording where the user picks, and saying so when it did not work. */
import { isUnsaved, markSaved, saveFile } from "../record/storage";
import { toast } from "./toast";

export function saveProblem(err: unknown): string {
  const name = err instanceof Error || err instanceof DOMException ? err.name : "";
  if (name === "QuotaExceededError")
    return "Not saved: there is no room left there. The recording is still under Recordings.";
  if (name === "NotFoundError" || name === "NotReadableError")
    return "Not saved: this recording is no longer here. It may have been deleted in another tab.";
  return "Not saved: the file could not be written. The recording is still under Recordings.";
}

export async function saveOut(name: string, get: () => Promise<File> | File): Promise<void> {
  try {
    const res = await saveFile(await get());
    if (res === "saved") {
      markSaved(name);
      toast("Saved.");
    } else if (res === "downloaded" && isUnsaved(name))
      // The browser does not tell whether a download was cancelled: only the user knows.
      toast(
        "Is the file in your downloads? Until you say so, closing this tab asks first.",
        "info",
        {
          label: "It is saved",
          run: () => markSaved(name),
        },
      );
  } catch (err) {
    toast(saveProblem(err), "error");
  }
}
