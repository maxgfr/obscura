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
