/** The studio as it is used: mistakes, two tabs, a full disk, an update at the wrong moment. */
import { readFileSync, writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { recordFor, studio } from "./helpers";

const scenes = (page: Page) => page.getByTestId("scenes").getByRole("listitem");
const layers = (page: Page) => page.getByTestId("layers").getByRole("listitem");

test("an odd size and a quick reload do not cost the layout", async ({ browser }) => {
  const { page, errors, ctx } = await studio(browser);
  await page.getByTestId("add-scene").click();
  await page.getByTestId("scene-0").click();
  await page.getByTestId("layer-camera").click();
  await page.getByLabel("W", { exact: true }).fill("2");
  await page.getByLabel("W", { exact: true }).press("Tab");
  await page.waitForTimeout(400);
  await page.reload();
  await expect(scenes(page)).toHaveCount(3);

  await page.getByTestId("add-scene").click();
  await page.reload();
  await expect(scenes(page)).toHaveCount(4);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("two tabs keep one layout", async ({ browser }) => {
  const { page, ctx } = await studio(browser);
  const other = await ctx.newPage();
  await other.goto("/?nosw");
  await expect(scenes(other)).toHaveCount(2);
  await page.bringToFront();
  await page.getByTestId("add-scene").click();
  await expect(scenes(other)).toHaveCount(3);
  await other.bringToFront();
  await other.getByTestId("add-scene").click();
  await expect(scenes(page)).toHaveCount(4);
  await ctx.close();
});

test("what another tab adds during a recording comes in at its end", async ({ browser }) => {
  const { page, ctx } = await studio(browser);
  const other = await ctx.newPage();
  await other.goto("/?nosw");
  await expect(scenes(other)).toHaveCount(2);
  await page.bringToFront();
  await page.getByTestId("record").click();
  await page.getByTestId("stop").waitFor();
  await other.bringToFront();
  await other.getByTestId("add-scene").click();
  await other.waitForTimeout(400);
  await page.bringToFront();
  await page.getByTestId("add-scene").click();
  await expect(scenes(page)).toHaveCount(3);
  // Both scenes are saved, though this tab does not change its picture while it records.
  await expect(scenes(other)).toHaveCount(4);
  await page.getByTestId("stop").click();
  // The end is once the file is finished, which can take a slow machine longer than an assertion waits.
  await page.getByTestId("saved").waitFor();
  await expect(scenes(page)).toHaveCount(4);
  await ctx.close();
});

test("what is removed can be put back", async ({ browser }) => {
  const { page, ctx } = await studio(browser);
  await page.getByTestId("layer-camera").click();
  await page.getByTestId("remove-camera").click();
  await expect(layers(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(layers(page)).toHaveCount(3);
  await page.getByTestId("layer-camera").click();
  await page.keyboard.press("Delete");
  await expect(layers(page)).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(layers(page)).toHaveCount(3);
  await ctx.close();
});

test("the menu of sources works from the keyboard, and a sheet shows its messages", async ({
  browser,
}) => {
  const { page, ctx } = await studio(browser);
  await page.getByTestId("add-source").press("Enter");
  await expect(page.getByTestId("add-display")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("add-camera")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("add-source")).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);

  await page.getByTestId("open-share").click();
  await page.getByRole("button", { name: "Copy link" }).click();
  const toast = page.getByText(/Link copied|Copy failed/);
  await expect(toast).toBeVisible();
  // On top of the sheet, not dimmed behind it.
  const onTop = await toast.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  expect(onTop).toBe(true);
  await ctx.close();
});

test("a layout link does not cut a recording", async ({ browser }) => {
  const { page, ctx } = await studio(browser);
  await page.getByTestId("open-share").click();
  await expect(page.getByTestId("share-link")).toHaveValue(/#s=/);
  const hash = new URL(await page.getByTestId("share-link").inputValue()).hash;
  await page.keyboard.press("Escape");
  await page.getByTestId("pick-camera").click();
  const captures = page.getByTestId("captures").getByRole("listitem");
  await expect(captures).toHaveCount(2);
  await page.getByTestId("record").click();
  await page.getByTestId("stop").waitFor();
  await page.evaluate((h) => {
    location.hash = h;
  }, hash);
  await expect(page.getByText(/stop recording/i)).toBeVisible();
  await expect(captures).toHaveCount(2);
  await page.getByTestId("stop").click();
  await page.getByTestId("saved").waitFor();
  await ctx.close();
});

test("a picture's place in a shared layout can be filled", async ({ browser }) => {
  const { page, ctx } = await studio(browser);
  const picture = "public/icons/icon-192.png";
  await page.getByTestId("image-input").setInputFiles(picture);
  await expect(layers(page)).toHaveCount(4);
  await page.getByTestId("open-share").click();
  await expect(page.getByTestId("share-link")).toHaveValue(/#s=/);
  const link = await page.getByTestId("share-link").inputValue();
  const friend = await studio(browser);
  await friend.page.goto(link.replace("/#", "/?nosw#"));
  await expect(layers(friend.page)).toHaveCount(4);
  await friend.page.getByTestId("layer-image").click();
  await friend.page.getByTestId("replace-image").setInputFiles(picture);
  await expect
    .poll(() => friend.page.evaluate(() => localStorage.getItem("obscura.studio.v1") ?? ""))
    .toMatch(/"image":"[a-z0-9]+"/);
  await ctx.close();
  await friend.ctx.close();
});

test("without private storage, a recording is listed and leaving asks first", async ({
  browser,
}) => {
  const { page, ctx } = await studio(browser);
  await page.addInitScript(() => {
    Object.defineProperty(StorageManager.prototype, "getDirectory", { value: undefined });
  });
  await page.reload();
  await recordFor(page, 1500);
  await expect(page.getByTestId("saved")).toContainText("Not on disk yet");
  await page.getByTestId("open-recordings").click();
  await expect(page.getByTestId("recordings")).toContainText("save it before closing");
  const asked = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.accept();
  await ctx.close();
});

test("strong noise reduction that cannot be downloaded says so", async ({ browser }) => {
  const { page, ctx } = await studio(browser);
  await page.route("**/assets/noise/**", (r) => r.abort());
  await expect(page.getByTestId("mute")).toBeVisible();
  await page.getByTestId("layer-mic").click();
  await page.getByLabel("Noise reduction").selectOption("rnnoise");
  const alert = page.getByTestId("mixer").getByRole("alert");
  await expect(alert).toContainText("without it");
  await page.unroute("**/assets/noise/**");
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByTestId("mute")).toBeVisible();
  await ctx.close();
});

test("a full disk stops the recording, says so, and leaves a file that can be deleted", async ({
  browser,
}) => {
  const { page, ctx } = await studio(browser);
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (
      this: Worker,
      m: { op?: string; id?: number },
      ...r: unknown[]
    ) {
      if (m?.op === "write" && (window as { full?: boolean }).full) {
        const data = { op: "error", id: m.id, message: "QuotaExceededError: no space" };
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data })));
        return;
      }
      send.call(this, m, ...(r as []));
    } as typeof send;
  });
  await page.getByTestId("record").click();
  await page.getByTestId("stop").waitFor();
  await page.waitForTimeout(2500);
  await page.evaluate(() => {
    (window as { full?: boolean }).full = true;
  });
  await expect(page.getByRole("alert")).toContainText("no room left");
  await expect(page.getByTestId("record")).toBeEnabled();
  await page.getByTestId("open-recordings").click();
  await expect(page.getByTestId("recordings")).toContainText("Interrupted");
  await page.getByTestId("delete-recording").click();
  await page.getByTestId("confirm-delete").click();
  await expect(page.getByTestId("recordings")).toHaveCount(0);
  await ctx.close();
});

test("another tab sees a recording in progress, and its update waits for the end", async ({
  browser,
}) => {
  const sw = "dist/sw.js";
  const built = readFileSync(sw, "utf8");
  const { page, ctx } = await studio(browser, "/", { offline: true });
  try {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    const dialogs: string[] = [];
    page.on("dialog", (d) => {
      dialogs.push(d.type());
      void d.dismiss();
    });
    await page.getByTestId("record").click();
    await page.getByTestId("stop").waitFor();
    const other = await ctx.newPage();
    await other.goto("/");
    await other.getByTestId("open-recordings").click();
    // Its text is there a moment before the sheet opens, and Escape would then come too early.
    await expect(other.getByTestId("recordings")).toBeVisible();
    await expect(other.getByTestId("recordings")).toContainText("Recording…");
    await expect(other.getByTestId("recordings")).not.toContainText("Interrupted");
    await other.keyboard.press("Escape");

    writeFileSync(sw, `${built}\n// next version`);
    await other.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
    await other.getByRole("button", { name: "Reload" }).click();
    await other.waitForEvent("load");
    await page.waitForTimeout(800);
    expect(dialogs).toEqual([]);
    await page.bringToFront();
    // Once the recording is on disk, this tab moves to the new version by itself.
    const moved = page.waitForEvent("load");
    await page.getByTestId("stop").click();
    await moved;
    await page.getByTestId("open-recordings").click();
    await expect(page.getByTestId("recordings").getByRole("listitem")).toHaveCount(1);
  } finally {
    writeFileSync(sw, built);
    await ctx.close();
  }
});
