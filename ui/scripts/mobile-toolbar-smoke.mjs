// Check the full hit area of the last action. Playwright's click would
// otherwise scroll a clipped control into view before activating it.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const engines = require(process.env.CAGE_PLAYWRIGHT_MODULE || "playwright");
const engine = process.env.CAGE_TEST_BROWSER || "chromium";
const origin = new URL(process.env.CAGE_UI_URL || "http://127.0.0.1:5399");
const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const ru = { ...read("../src/locales/ru.json"), ...read("../src/mobile-cli/ru.json") };
const browser = await engines[engine].launch({ executablePath: process.env.CAGE_TEST_BROWSER_PATH });
try {
  for (const language of ["zh-CN", "ru"]) {
    for (const tool of ["浏览器", "Claude.ai", "Claude Desktop"]) await check(language, tool);
  }
} finally {
  await browser.close();
}

async function check(language, tool) {
  const russian = language === "ru";
  const t = key => russian ? ru[key] ?? key : key;
  const page = await browser.newPage({ viewport: { width: 320, height: 730 }, isMobile: true, hasTouch: true,
    userAgent: russian ? "Test CageMobile/1 CageLocale/ru" : "CageMobile/1" });
  page.setDefaultTimeout(5000);
  const errors = [], actions = [];
  page.on("pageerror", e => errors.push(e.message));
  const image = await page.evaluate(() => document.createElement("canvas").toDataURL("image/jpeg").split(",")[1]);
  // The native phone locale depends on the document staying at /.
  if (russian) await page.route(url => url.pathname === "/", async route => {
    const response = await route.fetch({ url: new URL("/mobile.html", origin).href });
    await route.fulfill({ response });
  });
  let frame;
  await page.route("**/api/**", route => {
    const req = route.request(), path = new URL(req.url()).pathname, body = req.postDataJSON();
    if (path.endsWith("/projects")) return route.fulfill({ json: { ready: true, host: "Test", projects: [] } });
    if (path.endsWith("/sessions")) return route.fulfill({ json: { sessions: [] } });
    if (path.endsWith("/open")) {
      frame = { ...body, image, document: "test-page", focus: "example", window: "desktop",
        login_supported: true, photo_upload_supported: true, url: body.url || "https://example.org/" };
    }
    if (path.endsWith("/frame")) return route.fulfill({ json: frame });
    if (path.endsWith("/action")) {
      actions.push(body.type);
      if (body.type === "resize") Object.assign(frame, { width: body.width, height: body.height });
    }
    return route.fulfill({ json: { id: frame?.id } });
  });

  await page.goto(new URL(russian ? "/" : "/mobile.html", origin).href);
  const drawer = page.getByRole("dialog", { name: t("工作区侧栏") });
  await drawer.getByRole("button", { name: t(tool), exact: true }).tap();
  await drawer.waitFor({ state: "hidden" });
  const bar = page.locator(".remote-tools");
  await page.locator(".remote-screen").waitFor();
  await page.evaluate(() => document.fonts.ready);
  // Tap at the initial 320px width before resizing can temporarily disable the keyboard.
  const keyboard = bar.getByRole("button", { name: t("输入文字"), exact: true });
  await keyboard.tap();
  await page.getByRole("textbox", { name: t("待插入文字") }).waitFor();
  await page.getByRole("button", { name: t("收起输入框"), exact: true }).tap();
  await keyboard.waitFor();
  for (const width of [844, 390, 356, 355, 340, 320]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 730 });
    const data = await bar.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return [...el.querySelectorAll("button")].map(btn => {
        const { x, y, width, height } = btn.getBoundingClientRect();
        return {
          fits: x >= 0 && x + width <= innerWidth && y >= 0 && y + height <= innerHeight,
          center: btn.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
          size: width >= 44 && height >= 44,
        };
      });
    });
    if (tool === "浏览器") assert.equal(data.length, 7);
    assert.ok(data.length && data.every(item => item.fits && item.center && item.size),
      language + " " + tool + " " + width + " " + JSON.stringify(data));
  }
  assert.ok(actions.every(action => action === "resize"));
  assert.deepEqual(errors, []);
  console.log(language, tool, "toolbar and keyboard passed");
  await page.close();
}
