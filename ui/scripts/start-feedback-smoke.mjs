import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const { browser, page, state, errors } = await createWorkbench();
let releaseStart;
const startGate = new Promise(resolve => { releaseStart = resolve; });
let starts = 0;
const loading = page.getByRole("button", { name: "正在处理…", exact: true });
const assertLoading = async () => {
  await loading.waitFor({ timeout: 500 });
  assert.equal(await loading.isDisabled(), true);
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.getByRole("heading", { name: "正在准备 Cage 环境", exact: true }).waitFor({ timeout: 500 });
};
try {
  await page.route("**/api/start", async route => {
    starts++;
    await startGate;
    await route.fulfill({ json: { id: "delayed-start" } });
  });
  const startRequested = page.waitForRequest("**/api/start");
  await page.getByRole("button", { name: "启动 Cage 环境", exact: true }).click();
  await startRequested;
  await assertLoading();
  const startResponse = page.waitForResponse("**/api/start");
  releaseStart();
  await startResponse;
  // An older idle status must not re-enable the button after acceptance.
  await page.waitForResponse("**/api/status");
  await assertLoading();
  assert.equal(starts, 1);
  state.status.job = { id: "delayed-start", kind: "start", running: true, message: "正在准备测试环境…" };
  await page.locator(".welcome-subtitle").getByText("正在准备测试环境…", { exact: true }).waitFor();
  await assertLoading();
  state.status.job = { ...state.status.job, running: false, error: "测试启动失败" };
  await page.getByRole("button", { name: "启动 Cage 环境", exact: true }).waitFor();

  await page.route("**/api/start", route => route.fulfill({ status: 503, contentType: "text/plain; charset=utf-8", body: "测试请求失败" }));
  await page.getByRole("button", { name: "启动 Cage 环境", exact: true }).click();
  await page.getByText("测试请求失败", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "启动 Cage 环境", exact: true }).isEnabled(), true);

  assert.equal(state.requests.some(request => request.path === "/host/git"), false);
  const home = page.locator(".welcome");
  Object.assign(state.status, { vm_running: true, network_paused: true, environment_control_failure: "transport", job: {} });
  await home.getByText(/「重新连接环境」会取消外网暂停/).waitFor();
  // A version query started before the lost connection may publish an update
  // afterwards. It must not replace the current diagnosis or its action.
  Object.assign(state.status, { environment_update_required: true, environment_update_error: "环境组件需要更新" });
  await page.getByRole("button", { name: "查看并更新" }).waitFor();
  assert.match(await home.innerText(), /SSH/);
  assert.match(await home.innerText(), /重新连接环境.*取消外网暂停/);
  assert.doesNotMatch(await home.innerText(), /恢复浏览器|继续使用终端/);
  Object.assign(state.status, { environment_update_required: false, environment_update_error: "浏览器控制服务尚未安装" });
  await home.getByText("浏览器控制服务尚未安装").waitFor();
  assert.match(await home.innerText(), /SSH/);
  delete state.status.environment_update_error;
  delete state.status.environment_control_failure;
  await home.getByText(/「恢复浏览器」会取消外网暂停/).waitFor();
  assert.doesNotMatch(await home.innerText(), /SSH/);
  state.status.ready = true;
  await home.getByRole("heading", { name: "Cage 环境已就绪" }).waitFor();
  assert.doesNotMatch(await home.innerText(), /取消外网暂停/);
  Object.assign(state.status, { ready: false, network_paused: false });
  // A later monitor tick can restore the environment without replacing the
  // failed job. Keep the record available even if the job has no log.
  const error = "连接环境控制通道失败：请重新连接。（代码 environment.control.attach）";
  Object.assign(state.status, { vm_running: true, environment_control_failure: "transport",
    job: { id: "reconnect", kind: "start", running: false, message: "启动环境失败", error } });
  await page.getByRole("alert").filter({ hasText: error }).waitFor();
  state.status.ready = true;
  delete state.status.environment_control_failure;
  await page.getByRole("heading", { name: "Cage 环境已就绪" }).waitFor();
  assert.doesNotMatch(await page.locator(".welcome").innerText(), /请重新连接|查看恢复选项/);
  await page.getByRole("button", { name: "查看操作详情", exact: true }).click();
  await page.getByRole("dialog", { name: "上次连接失败，现已恢复" }).filter({ hasText: error }).waitFor();
  await page.keyboard.press("Escape");
  // A later browser outage must not revive the old attach alert.
  Object.assign(state.status, { ready: false, environment_control_rechecked: true });
  await home.getByRole("button", { name: "恢复浏览器", exact: true }).waitFor();
  assert.equal(await home.locator(".start-error").count(), 0);
  await home.getByRole("button", { name: "查看操作详情", exact: true }).click();
  await page.getByRole("dialog", { name: "操作详情", exact: true }).filter({ hasText: error }).waitFor();
  await page.keyboard.press("Escape");
  delete state.status.environment_control_rechecked;
  // Automatic rechecks also store the error in the network monitor. A
  // successful attach does not clear the incident or grant network access.
  const retry = "自动重检将在 30 秒后尝试";
  Object.assign(state.status, {
    ready: false, environment_control_failure: "transport",
    job: { kind: "network-recovery", message: "恢复联网失败", error },
    safety: { gate: { mode: "closed" } },
    network_error: error + "；" + retry,
    network_interruption: { reason: "出口检查失败", last_error: error, recovery_status: retry },
  });
  await page.getByRole("alert").filter({ hasText: error }).waitFor();
  state.status.ready = true;
  delete state.status.environment_control_failure;
  await page.getByRole("heading", { name: "Cage 环境已就绪" }).waitFor();
  assert.equal(await page.locator(".welcome .start-error").count(), 0);
  await page.locator(".sidebar-status").click();
  const panel = page.getByRole("dialog", { name: "网络与隔离检查" });
  const summary = panel.locator(".safety-summary");
  await summary.getByText(retry).waitFor();
  assert.doesNotMatch(await summary.innerText(), /请重新连接/);
  await summary.locator("summary").click();
  await summary.getByText(error).waitFor();
  Object.assign(state.status, {
    network_paused: true, network_error: error, network_interruption: null,
    safety: { gate: { mode: "closed", reason: "已手动暂停外网；离线终端和文件仍可使用" } },
  });
  await summary.getByText(/重新检测.*取消外网暂停/).waitFor();
  assert.doesNotMatch(await summary.innerText(), /请重新连接/);
  Object.assign(state.status, { ready: false, environment_control_failure: "transport", environment_update_required: true, network_error: "", job: {} });
  await panel.locator(".save-note").filter({ hasText: "SSH" }).waitFor();
  assert.match(await summary.innerText(), /重启并检查.*取消外网暂停/);
  assert.doesNotMatch(await panel.innerText(), /离线终端和文件仍可使用/);
  // The pause intent clears before a retry can replace the saved gate reason.
  state.status.network_paused = false;
  await summary.getByText(/完成关键检查后/).waitFor();
  assert.doesNotMatch(await panel.innerText(), /暂停外网|已手动暂停|离线终端和文件仍可使用/);
  state.status.ready = true;
  delete state.status.environment_update_required;
  delete state.status.environment_control_failure;
  await panel.locator(".save-note").filter({ hasText: "离线终端和文件仍可使用" }).waitFor();
  await page.keyboard.press("Escape");
  state.status.job = { id: "settings", kind: "settings", running: false, error: "项目目录不可用" };
  await page.getByRole("alert").filter({ hasText: "项目目录不可用" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: immediate feedback; direct start without Git checks; continuous loading across delayed requests and stale polling; job handoff; failure allows retry.");
} finally {
  releaseStart();
  await browser.close();
}

// Smoke-test the actual settings prefix and startup progress used by the Go backend.
{
  const locale = "ru";
  const clientContext = { mode: "local", client_platform: "darwin", server_platform: "darwin" };
  const { browser, page, state, errors } = await createWorkbench({
    viewport: { width: 820, height: 580 },
    waitForReady: false,
    clientContext,
    clientRequest: (route, path) => {
      if (path === "/client/language") return route.fulfill({ json: { language: locale, active: locale, system: "zh-CN" } });
      if (path === "/client/context") return route.fulfill({ json: clientContext });
      return route.fulfill({ json: {} });
    },
    beforeNavigate: async (_, fixture) => {
      fixture.status.vm_running = true;
      fixture.status.job = {
        id: "settings", kind: "settings", running: true,
        message: "设置已保存，正在启动本机环境与共享文件…",
      };
    },
  });
  const welcome = page.locator(".welcome");
  const checkCard = async () => {
    for (const size of [14, 24]) {
      const result = await welcome.evaluate((root, px) => {
        document.documentElement.style.fontSize = px + "px";
        const box = root.querySelector(".start-project-box");
        const button = box.querySelector(".start-project-row .primary");
        const label = box.querySelector(".environment-summary strong");
        const status = box.querySelector(".environment-status-line");
        const a = button.getBoundingClientRect(), b = status.getBoundingClientRect();
        return {
          overflow: [root, box, button, label, status].some(el => el.scrollWidth > el.clientWidth + 1),
          overlap: Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top),
        };
      }, size);
      assert.deepEqual(result, { overflow: false, overlap: false }, `Russian home card at ${size}px`);
    }
  };
  try {
    const subtitle = welcome.locator(".welcome-status .welcome-subtitle");
    const text = await subtitle.innerText();
    assert.match(text, /^Настройки сохранены\. Запуск локальной среды/);
    assert.doesNotMatch(text, /\p{Script=Han}/u);
    await checkCard();
    state.status.job = { running: false };
    state.status.vm_running = false;
    await welcome.getByRole("button", { name: "Запустить среду Cage" }).waitFor();
    await checkCard();
    assert.deepEqual(errors, []);
    console.log("PASS: saved settings and Russian home card at default and maximum text sizes");
  } finally { await browser.close(); }
}
