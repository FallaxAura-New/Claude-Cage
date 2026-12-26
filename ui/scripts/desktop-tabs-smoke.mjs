// Exercise the real workbench and noVNC over isolated, local RFB sockets.
import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";
import { startDisplay } from "./rfb-wire-fixture.mjs";

const display = await startDisplay(process.env.CAGE_UI_URL || "http://127.0.0.1:5198", { frameInterval: 300 });
const instances = ["default", "1234567890abcdef12345678", "1234567890abcdef12345679", "1234567890abcdef1234567a"]
  .map((id, i) => ({ id, label: ["设计", "开发", "测试", "文档"][i], number: i + 1,
    account_id: String(i + 1).repeat(24), running: true, generation: 1, browser_profile: i > 0 }));
const accounts = instances.map(({ account_id: id, label, number }) => ({ id, label, number }));
const stops = [], starts = [];
instances[2].running = false;
let failLaunch = true;
const { page, browser, errors } = await createWorkbench({
  url: display.url, mockWebSockets: false, viewport: { width: 1460, height: 940 },
  beforeNavigate: async (page, state) => {
    state.status.vm_running = state.status.ready = state.status.account_desktops_supported = true;
    page.on("request", req => { if (req.url().endsWith("/stop")) stops.push(req.url()); });
    await page.route("**/api/desktop-instances", route => route.fulfill({ json: { supported: true, instances, accounts } }));
    await page.route("**/api/claude-desktop", route => route.fulfill({ json: { installed: true, running: true, managed: true } }));
    await page.route("**/api/**/vnc-credentials", route => route.fulfill({ json: { display_scale: 1, native_input: false } }));
    await page.route("**/api/desktop-instances/*/start", route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-2);
      starts.push(id);
      const instance = instances.find(item => item.id === id);
      if (!instance.running && failLaunch) return route.fulfill({ json: { running: false, error: "窗口切换失败" } });
      if (!instance.running) instance.generation++;
      instance.running = true;
      return route.fulfill({ json: { running: false } });
    });
  },
});
try {
  page.setDefaultTimeout(15000);
  const nav = page.getByRole("navigation", { name: "主导航" });
  await nav.getByRole("button", { name: "Claude Desktop", exact: true }).click();
  const row = i => nav.locator(".account-desktop-nav:not(.browser-nav) .account-desktop-list .sidebar-link").nth(i);
  const pane = i => page.locator("#desktop-pane-" + instances[i].id);
  await row(0).click();
  await pane(0).locator("canvas").waitFor();
  await row(1).hover();
  await nav.getByRole("group", { name: /开发 的操作/ }).getByRole("button", { name: "并排打开" }).click();
  await pane(1).locator("canvas").waitFor();
  await pane(1).locator(".account-desktop-message").waitFor({ state: "hidden" });
  const handle = i => pane(i).locator(".desktop-tab-handle");
  const screen = i => pane(i).locator(i ? ".account-desktop-screen" : ".claude-desktop-view");
  for (const i of [0, 1]) {
    assert.deepEqual(await screen(i).boundingBox(), await pane(i).boundingBox(),
      "a single tab should not use a row or a side rail, even with a browser profile");
    assert.equal(await handle(i).getAttribute("aria-expanded"), "false");
  }
  const tab = i => page.getByRole("tab", { name: new RegExp(instances[i].label) });
  const close = i => page.getByRole("button", { name: new RegExp("关闭标签.*" + instances[i].label) });
  const visible = page.locator(".account-desktop-pane:visible");
  const preview = page.locator('.desktop-preview[data-target="true"]');
  const drag = async (source, target, x, y, cancel = false) => {
    const start = await source.boundingBox(), dest = await pane(target).boundingBox();
    await page.mouse.move(start.x + start.width * 0.4, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(dest.x + x * dest.width, dest.y + y * dest.height, { steps: 8 });
    await preview.waitFor();
    assert.deepEqual(await pane(target).boundingBox(), dest, "hover changed the live viewport");
    const expected = await preview.boundingBox();
    if (cancel) await capture("preview");
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
    await preview.waitFor({ state: "hidden" });
    return expected;
  };
  const place = async (source, i, target, x, y) => {
    const expected = await drag(source, target, x, y);
    await pane(i).locator("canvas").waitFor();
    await pane(i).locator(".account-desktop-message").waitFor({ state: "hidden" });
    await page.waitForFunction(({ id, expected }) => {
      const box = document.getElementById("desktop-pane-" + id)?.getBoundingClientRect();
      return box && Object.keys(expected).every(key => Math.abs(box[key] - expected[key]) < 1);
    }, { id: instances[i].id, expected });
  };
  const capture = async name => {
    if (process.env.CAGE_TEST_CAPTURE) await page.screenshot({ path: process.env.CAGE_TEST_CAPTURE + name + ".png" });
  };
  const reveal = async i => {
    await handle(i).hover();
    await tab(i).waitFor();
  };
  await capture("collapsed");
  const canvas = await pane(1).locator("canvas").elementHandle();
  await reveal(1);
  assert.equal(await tab(0).count(), 0);
  await capture("expanded");
  assert.deepEqual(await screen(1).boundingBox(), await pane(1).boundingBox());
  await screen(1).hover();
  await tab(1).waitFor({ state: "hidden" });
  await handle(1).click();
  await tab(1).waitFor();
  await handle(1).click();
  await tab(1).waitFor({ state: "hidden" });
  const pull = await handle(1).boundingBox();
  await page.mouse.move(pull.x + pull.width / 2, pull.y + 3);
  await page.mouse.down();
  await page.mouse.move(pull.x + pull.width / 2, pull.y + 30, { steps: 4 });
  await page.mouse.up();
  await tab(1).waitFor();
  await screen(1).hover();
  await tab(1).waitFor({ state: "hidden" });
  assert.ok(await canvas.isVisible(), "revealing a tab must keep the display connected");
  await handle(0).press("Enter");
  await tab(0).press("Escape");
  await tab(0).waitFor({ state: "hidden" });
  assert.ok(await handle(0).evaluate(button => button === document.activeElement));
  await drag(row(2), 1, .5, .9, true);
  assert.ok(!starts.includes(instances[2].id), "canceling a preview started the instance");
  await drag(row(2), 1, .5, .9);
  await page.getByText("窗口切换失败", { exact: true }).first().waitFor();
  assert.equal(await visible.count(), 2, "a failed start changed the split");
  failLaunch = false;
  await place(row(2), 2, 1, .5, .9);
  const left = await pane(0).boundingBox(), right = await pane(1).boundingBox(), below = await pane(2).boundingBox();
  assert.ok(left.height > right.height && right.x === below.x && right.y < below.y);
  await capture("three");
  await place(row(3), 3, 0, .5, .9);
  assert.equal(await visible.count(), 4);
  const original = await pane(2).locator("canvas").elementHandle();
  await capture("four");
  const mask = value => page.evaluate(hidden => {
    localStorage.setItem("cage-hide-claude-account-names", hidden ? "1" : "0");
    window.dispatchEvent(new StorageEvent("storage", { key: "cage-hide-claude-account-names" }));
  }, value);
  await mask(true);
  await handle(2).hover();
  await pane(2).getByRole("tab", { name: /Claude 账号/ }).waitFor();
  assert.doesNotMatch(await page.locator(".desktop-canvas").innerHTML(), /设计|开发|测试|文档/);
  await mask(false);
  await reveal(3);
  await place(tab(3), 3, 2, .95, .5);
  assert.ok(await original.isVisible(), "moving another tab remounted the canvas");
  await reveal(3);
  await place(tab(3), 3, 2, .5, .5);
  assert.equal(await visible.count(), 3);
  await capture("group");
  await tab(3).dragTo(tab(2), { targetPosition: { x: 5, y: 14 } });
  const checkOrder = async (first, second) => {
    const labels = pane(3).getByRole("tab").locator(".account-desktop-label");
    await labels.first().filter({ hasText: first }).waitFor();
    assert.deepEqual(await labels.allTextContents(), [first, second]);
  };
  await checkOrder("文档", "测试");
  await tab(3).press("Alt+ArrowRight");
  await checkOrder("测试", "文档");
  await tab(3).press("ArrowLeft");
  await pane(2).waitFor();
  await page.waitForFunction(() => document.activeElement?.matches('[role="tab"][aria-selected="true"]'));
  await place(tab(3), 3, 2, .1, .5);
  await reveal(3);
  await close(3).hover();
  await page.getByRole("tooltip").filter({ hasText: "关闭标签" }).waitFor();
  await close(3).click();
  await pane(3).waitFor({ state: "hidden" });
  await reveal(2);
  await place(tab(2), 2, 1, .9, .5);
  const widths = await visible.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
  assert.equal(widths.length, 3);
  assert.ok(Math.max(...widths) - Math.min(...widths) < 6);
  await capture("columns");
  const divider = page.locator(".desktop-canvas .terminal-divider").first();
  const before = await pane(0).boundingBox();
  await divider.press("ArrowRight");
  assert.ok((await pane(0).boundingBox()).width > before.width);
  const grip = await divider.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 50);
  await page.mouse.down();
  await page.mouse.move(grip.x - 35, grip.y + 50, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(width => document.getElementById("desktop-pane-default").getBoundingClientRect().width < width, before.width);
  await reveal(1);
  await place(tab(1), 1, 0, .5, .9);
  await reveal(2);
  await place(tab(2), 2, 1, .5, .9);
  const heights = await visible.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
  assert.equal(heights.length, 3);
  assert.ok(Math.max(...heights) - Math.min(...heights) < 6);
  await capture("rows");
  await reveal(1);
  await close(1).click();
  await handle(2).press("Enter");
  await tab(2).press(process.env.CAGE_TEST_BROWSER === "webkit" ? "Alt+Tab" : "Tab");
  await page.getByRole("tooltip").filter({ hasText: "关闭标签" }).waitFor();
  await close(2).press("Enter");
  await reveal(0);
  await close(0).click();
  await visible.waitFor({state: "hidden"});
  await row(3).click();
  await pane(3).locator("canvas").waitFor();
  assert.equal(await visible.count(), 1);
  await row(1).click();
  await pane(1).locator("canvas").waitFor();
  await pane(1).getByRole("tab", { name: /文档/ }).waitFor();
  await page.evaluate(() => window.cageWorkbenchAction("closeTab"));
  await pane(3).waitFor();
  assert.equal(await tab(1).count(), 0);
  assert.deepEqual(stops, []);
  assert.deepEqual(errors, []);
  console.log("PASS: four Desktop displays, preview, cancel, nested layout, tabs, resize, focus, masking and view-only close");
} finally {
  await browser.close();
  await display.close();
}
