import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";

const script = await readFile(new URL("../../flutter/assets/page_video_previews.js", import.meta.url), "utf8");

test("Android Browser shows a paused first frame or the site's poster without playing", async (t) => {
  // Give Blink the same fallback as WebView. Desktop Chromium normally has none.
  const browser = await chromium.launch({
    args: ["--blink-settings=defaultVideoPosterURL=https://example.invalid/default.svg"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 240, height: 80 } });
  await page.route("https://example.invalid/**", (route) => route.fulfill({
    contentType: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80">
      <rect width="80" height="80" fill="${route.request().url().endsWith("site.svg") ? "blue" : "gray"}"/></svg>`,
  }));
  await page.addInitScript(script);
  await page.goto("data:text/html,<style>body{margin:0}video{width:80px;height:80px}</style>");
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 80;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "green";
    const recorder = new MediaRecorder(canvas.captureStream(), { mimeType: "video/webm;codecs=vp8" });
    const clip = new Promise<Blob>((resolve) => { recorder.ondataavailable = (event) => resolve(event.data); });
    recorder.start();
    for (let i = 0; i < 6; i++) {
      context.fillRect(0, 0, 80, 80);
      await new Promise(requestAnimationFrame);
    }
    recorder.stop();
    const url = URL.createObjectURL(await clip);
    const poster = "https://example.invalid/site.svg";
    for (const when of ["never", "before", "onload"]) {
      const video = document.createElement("video");
      if (when === "before") video.poster = poster;
      if (when === "onload") video.onloadeddata = () => { video.poster = poster; };
      document.body.append(video);
      video.src = url;
    }
  });
  await page.waitForFunction(() => [...document.querySelectorAll("video")].every((v) => v.readyState >= 2 && !v.seeking));
  assert.deepEqual(await page.evaluate(() =>
    [...document.querySelectorAll("video")].map((v) => [v.paused, v.currentTime])), [[true, 0], [true, 0], [true, 0]]);

  // Inspect the rendered pixels. Drawing a video to a canvas bypasses its poster.
  const pixels = await page.evaluate(async (png) => {
    const image = await createImageBitmap(await (await fetch(png)).blob());
    const context = new OffscreenCanvas(240, 80).getContext("2d")!;
    context.drawImage(image, 0, 0);
    return [40, 120, 200].map((x) => [...context.getImageData(x, 40, 1, 1).data]);
  }, `data:image/png;base64,${(await page.screenshot()).toString("base64")}`);
  const [[r, g, b], site, late] = pixels;
  assert.ok(g > r && g > b, `Expected a green video frame, saw ${pixels[0]}`);
  assert.deepEqual(site, [0, 0, 255, 255]);
  assert.deepEqual(late, site);
});
