import { expect, test } from "bun:test";
import type * as Settings from "./settings";

test("encryption turned on in one tab is not turned off by the next change in another", async () => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    },
    configurable: true,
  });
  // A module of its own for each tab.
  const open = async () =>
    (await import(`./settings.ts?tab=${crypto.randomUUID()}`)) as typeof Settings;
  const [here, there] = [await open(), await open()];
  const page = new EventTarget();
  here.followOtherTabs(page);

  there.setSettings({ encrypt: true });
  const newValue = data.get(here.SETTINGS_KEY) ?? "";
  // A second change, before this tab hears of the first.
  there.setSettings({ quality: "high" });
  page.dispatchEvent(Object.assign(new Event("storage"), { key: here.SETTINGS_KEY, newValue }));
  expect(here.settings.value.encrypt).toBe(true);
  here.setSettings({ guides: true });

  const kept = (await open()).settings.value;
  expect(kept).toMatchObject({ encrypt: true, quality: "high", guides: true });
});

test("a change made before this tab hears of the other one keeps encryption on", async () => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    },
    configurable: true,
  });
  const open = async () =>
    (await import(`./settings.ts?tab=${crypto.randomUUID()}`)) as typeof Settings;
  const [here, there] = [await open(), await open()];

  there.setSettings({ encrypt: true });
  // A tab in the background is told late.
  here.setSettings({ guides: true });
  expect(here.settings.value).toMatchObject({ encrypt: true, guides: true });
  expect((await open()).settings.value).toMatchObject({ encrypt: true, guides: true });
});

test("a change is kept for the session when the storage cannot be written", async () => {
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: () => JSON.stringify({ quality: "high" }),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    },
    configurable: true,
  });
  const here = (await import(`./settings.ts?tab=${crypto.randomUUID()}`)) as typeof Settings;
  here.setSettings({ encrypt: true });
  here.setSettings({ guides: true });
  expect(here.settings.value).toMatchObject({ encrypt: true, quality: "high", guides: true });
});
