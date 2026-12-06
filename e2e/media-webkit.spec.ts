import { expect, test } from "@playwright/test";
import { studio } from "./helpers";

test("a protected viewer receives the program on an encoded-transform capable browser", async ({
  browser,
  browserName,
}) => {
  test.skip(
    browserName === "webkit",
    "Headless WebKit cannot establish the original room ICE connection either; verify live playback on real Safari.",
  );
  const host = await studio(browser, "/live.html?nosw&relay=ws://localhost:4183/relay");
  await host.page.getByTestId("open-room").click();
  // Old engines must fail closed instead of silently transmitting clear media.
  const supported = await host.page.evaluate(
    () =>
      typeof RTCRtpScriptTransform !== "undefined" &&
      "transform" in RTCRtpSender.prototype &&
      "transform" in RTCRtpReceiver.prototype,
  );
  if (!supported) {
    await expect(host.page.getByRole("alert")).toContainText("Update your browser");
    await expect(host.page.getByTestId("viewer-link")).toHaveCount(0);
    await host.ctx.close();
    return;
  }
  const link = host.page.getByTestId("viewer-link");
  await expect(link).toHaveValue(/#watch3=/);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(await link.inputValue());
  await page.getByTestId("join-button").click();
  try {
    await expect
      .poll(() =>
        page
          .getByTestId("program")
          .evaluate((v: HTMLVideoElement) => v.videoWidth > 0 && v.srcObject !== null),
      )
      .toBe(true);
  } catch (error) {
    console.log(
      "join status",
      await page.getByTestId("join-status").allTextContents(),
      "alerts",
      await page.getByRole("alert").allTextContents(),
      "host viewers",
      await host.page.getByTestId("viewer-count").allTextContents(),
    );
    throw error;
  }
  await ctx.close();
  expect(host.errors).toEqual([]);
  await host.ctx.close();
});

test("a browser without encoded transforms cannot open an unprotected room", async ({
  browser,
}) => {
  const host = await studio(browser, "/live.html?nosw");
  await host.page.evaluate(() => {
    Object.defineProperty(window, "RTCRtpScriptTransform", {
      value: undefined,
      configurable: true,
    });
  });
  await host.page.getByTestId("open-room").click();
  await expect(host.page.getByRole("alert")).toContainText("Update your browser");
  await expect(host.page.getByTestId("viewer-link")).toHaveCount(0);
  await host.ctx.close();
});
