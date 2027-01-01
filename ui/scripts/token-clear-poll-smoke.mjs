import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const path = "/api/token-usage";
const stored = { enabled: true, available: true, cutoff: 0, sources: {}, snapshot: {
  version: 1, today: "2026-11-16",
  days: [{ date: "2026-11-16", model: "fixture", source: "default", input_tokens: 15, output_tokens: 10, requests: 1 }],
} };
let gate, clears = 0;
const { browser, page, errors } = await createWorkbench({
  async beforeNavigate(page, state) {
    state.status.ready = state.status.vm_running = true;
    state.terminals = [{ id: "term-1", title: "测试终端", workspace: state.settings.workspace }];
    await page.clock.install();
    await page.route("**" + path, async route => {
      const body = route.request().postDataJSON();
      if (!body && gate) {
        const { promise } = gate;
        gate = null;
        if (await promise) return route.fulfill({ status: 503, body: "unavailable" });
      }
      if (body?.action === "clear") {
        clears++;
        stored.snapshot.days = [];
      }
      return route.fulfill({ json: stored });
    });
  },
});
try {
  page.setDefaultTimeout(6000);
  const panel = page.getByRole("region", { name: "Claude 本地用量" });
  const clear = panel.getByRole("button", { name: "清除统计", exact: true });
  const dialog = page.getByRole("dialog");
  const refresh = panel.getByRole("button", { name: "刷新统计", exact: true });
  async function open() {
    await page.getByRole("button", { name: /^账户菜单，/ }).click();
    await page.getByRole("menuitem", { name: "设置", exact: true }).click();
    await refresh.waitFor();
    await panel.locator(".token-settings summary").click();
  }
  async function leave() {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("cage-notification-click", {
      detail: { terminal_id: "term-1", connection_id: "local" },
    })));
    await panel.waitFor({ state: "detached" });
  }

  // A notification can take the user to a terminal without dismissing the dialog.
  await open();
  await clear.click();
  await dialog.waitFor();
  await leave();
  await dialog.getByRole("button", { name: "清除统计" }).click();
  await open();
  assert.equal(clears, 0, "confirmation after leaving settings must not clear usage");

  for (const scenario of ["cancel", "leave", "success", "read failure"]) {
    const previous = clears;
    await clear.click();
    await dialog.waitFor();
    gate = Promise.withResolvers();
    const release = gate.resolve;
    const started = page.waitForRequest(r => r.url().endsWith(path) && r.method() === "GET");
    await page.clock.fastForward(15000);
    const read = await started;
    try {
      const name = scenario === "cancel" ? "取消" : "清除统计";
      await dialog.getByRole("button", { name, exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      if (scenario === "leave") await leave();
      assert.equal(clears, previous, "clear must wait for the existing read");
    } finally {
      release(scenario === "read failure");
    }
    await (await read.response()).finished();
    if (scenario === "leave") await open();
    await refresh.waitFor();
    if (scenario === "cancel" || scenario === "leave") {
      assert.equal(clears, 0);
      assert.equal(await panel.locator(".token-totals dd").nth(2).textContent(), "1");
    } else {
      await panel.getByText(/^尚无可统计的 Token 记录/).waitFor();
      assert.equal(clears, previous + 1, "submit each confirmed clear exactly once");
      assert.equal(await panel.getByRole("alert").count(), 0);
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS: clear waits for success or failure, and skips canceled or unmounted requests.");
} finally { await browser.close(); }
