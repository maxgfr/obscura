/** File names carry the local date and time, and nothing about the device or the content. */

const pad = (n: number) => String(n).padStart(2, "0");

export function stamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** `n`: which recording of that second it is (the clocks going back give an hour twice, too). */
export function recordingName(d: Date, ext: "mp4" | "webm", sealed: boolean, n = 1): string {
  return `obscura-${stamp(d)}${n > 1 ? `-${n}` : ""}.${ext}${sealed ? ".obscura" : ""}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}
