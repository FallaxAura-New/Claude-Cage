import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";
import { startDisplay } from "./rfb-wire-fixture.mjs";

let retryRequest;
const pendingRetry = new Promise(resolve => { retryRequest = resolve; });
let callCount = 0;
const { page, browser, state } = await createWorkbench({
  async beforeNavigate(page, state) {
    state.status.ready = state.status.vm_running = true;
    // A focused login tab uses the ordinary viewer. The sidebar now opens
    // an independent account display with its own credential endpoint.
    state.tabs = [{ id: "login", kind: "web", title: "Login", url: "about:blank", login: true }];
    state.active = "login";
    await page.addInitScript(() => {
      window.EventSource = class extends EventSource {
        constructor(url, ...args) {
          super(url, ...args);
          if (url.includes("/browser/events")) window.browserEvents = this;
        }
      };
    });
    return page.route("**/api/vnc-credentials", route => {
      if (++callCount === 1) return route.fulfill({ status: 503, body: "display offline" });
      retryRequest(route);
    });
  },
});

try {
  await page.waitForFunction(() => window.browserEvents?.onmessage);
  await page.evaluate(snapshot => window.browserEvents.onmessage({ data: JSON.stringify(snapshot) }),
    { tabs: state.tabs, active: state.active, focus: true });
  const heading = page.getByRole("heading", { name: "画面连接已断开", exact: true });
  const reconnect = page.getByRole("button", { name: "重新连接画面", exact: true });
  await heading.waitFor();
  const original = await heading.boundingBox();
  await reconnect.click();
  const request = await pendingRetry;
  await page.locator(".view-overlay svg.spin").waitFor();
  assert.ok(await heading.isVisible());
  assert.ok(await reconnect.isVisible());
  assert.deepEqual(await heading.boundingBox(), original);
  await request.fulfill({ status: 503, body: "display offline" });
  console.log("Display retry preserves its heading and reconnect button while credentials are pending.");

  Object.assign(state.status, { ready: false, network_paused: true, environment_control_failure: "transport", environment_update_required: true });
  let starts = 0;
  await page.route("**/api/start", route => {
    starts++;
    assert.equal(route.request().method(), "POST");
    state.status.job = { id: "reconnect", kind: "start", running: true, message: "正在准备…" };
    return route.fulfill({ json: state.status.job });
  });
  const overlay = page.locator(".browser-recovery");
  await overlay.getByRole("button", { name: "重新连接环境" }).waitFor();
  assert.match(await overlay.innerText(), /重新连接环境.*取消外网暂停/);
  assert.doesNotMatch(await overlay.innerText(), /终端仍可运行/);
  // SSH can recover before the browser. The action still clears the pause.
  delete state.status.environment_update_required;
  delete state.status.environment_control_failure;
  const restore = overlay.getByRole("button", { name: "恢复浏览器", exact: true });
  await restore.waitFor();
  assert.match(await overlay.innerText(), /「恢复浏览器」会取消外网暂停/);
  assert.doesNotMatch(await overlay.innerText(), /SSH/);
  assert.equal(starts, 0);
  await restore.click();
  await page.locator(".status-feedback").filter({ hasText: "正在准备…" }).waitFor();
  assert.equal(starts, 1);
  assert.doesNotMatch(await overlay.innerText(), /终端仍可运行|恢复浏览器|取消外网暂停/);
  assert.match(await overlay.innerText(), /正在准备…/);
  assert.ok(await overlay.getByRole("button").isDisabled());
} finally {
  await browser.close();
}

// A WebSocket can open while the remote display never sends its RFB greeting.
// The next attempt must draw a frame without restarting the running Desktop.
const display = await startDisplay(process.env.CAGE_UI_URL || "http://127.0.0.1:5198", {
  stallFirstHandshake: true,
});
let desktop;
try {
  desktop = await createWorkbench({
    mockWebSockets: false, url: display.url,
    async beforeNavigate(page, state) {
      await page.clock.install();
      state.status.vm_running = state.status.ready = true;
      return page.route("**/api/claude-desktop**", route => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/vnc-credentials")) return route.fulfill({ json: { password: "fixture" } });
        if (path.endsWith("/resize")) return route.fulfill({ json: { ok: true } });
        return route.fulfill({ json: { installed: true, running: true, managed: true, version: "fixture" } });
      });
    },
  });
  const view = desktop.page;
  await view.getByRole("button", { name: "Claude Desktop", exact: true }).click();
  await view.getByText("正在连接画面", { exact: true }).waitFor({ timeout: 5000 });
  await view.waitForFunction(() => {
    const canvas = document.querySelector(".claude-desktop-view .remote-canvas canvas");
    return canvas?.width && canvas.getContext("2d").getImageData(0, 0, 1, 1).data[0] > 0;
  }, null, { timeout: 25000 });
  // A static screen after a successful handshake must never time out.
  display.pauseFrames(true);
  await view.clock.fastForward(30000);
  await view.clock.fastForward(5000);
  await view.locator(".claude-desktop-view .remote-canvas canvas").waitFor({ timeout: 2000 });
  assert.equal(display.stats.connections, 2);
  assert.equal(display.stats.closed, 1);
  assert.deepEqual(desktop.errors, []);
  console.log("Desktop recovered frames after one stalled handshake and closed the old connection.");
} finally {
  console.log("Display connections, closed, frames:", display.stats.connections, display.stats.closed, display.stats.frames);
  await desktop?.browser.close();
  await display.close();
}
