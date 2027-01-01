import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const versions = "/api/environment/versions";
const desktop = "/api/claude-desktop";
for (const scenario of ["late success", "late error", "update failure", "new error"]) {
  let version = "1.0.0", hold, updates = 0;
  const captured = Promise.withResolvers(), gate = Promise.withResolvers();
  const { browser, page, state, errors } = await createWorkbench({
    async beforeNavigate(page, state) {
      state.status.vm_running = state.status.ready = true;
      await page.clock.install();
      for (const path of [versions, desktop]) {
        await page.route("**" + path, async route => {
          const snapshot = version;
          const delayed = hold === path;
          if (delayed) {
            hold = null;
            captured.resolve(route.request());
            await gate.promise;
          }
          if (path === desktop) return route.fulfill({ json: {
            installed: true, version: snapshot, running: false, any_running: snapshot === "3.0.0",
          } });
          if ((delayed && scenario === "late error") || (snapshot === "3.0.0" && scenario === "new error"))
            return route.fulfill({ status: 503, contentType: "text/plain", body: "无法读取当前版本" });
          return route.fulfill({ json: { controller: { version: snapshot }, components: { status: "current" } } });
        });
      }
      await page.route("**" + desktop + "/update", route => {
        updates++;
        return route.fulfill({ status: 409, contentType: "text/plain", body: "另一个操作仍在进行，请稍候" });
      });
    },
  });
  try {
    page.setDefaultTimeout(7000);
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("navigation", { name: "设置分组" }).getByRole("button", { name: "环境与恢复" }).click();
    const panel = page.getByRole("region", { name: "环境版本" });
    const refresh = panel.getByRole("button", { name: "刷新版本" });
    const update = panel.getByRole("button", { name: "更新 Claude Desktop" });
    const alert = panel.getByRole("alert");
    await panel.getByText("1.0.0", { exact: true }).waitFor();

    // Delay either a manual read or the Desktop probe after a rejected update.
    const recovery = scenario === "update failure";
    hold = recovery ? desktop : versions;
    await (recovery ? update : refresh).click();
    const request = await captured.promise;
    if (scenario === "new error") {
      assert.ok(await update.isDisabled(), "do not act on a stale stopped state while reading");
    }
    for (const running of [true, false]) {
      state.status.job = { id: "start", kind: "start", running };
      version = running ? "2.0.0" : "3.0.0";
      await page.clock.fastForward(4100);
      if (!running && scenario === "new error") await alert.filter({ hasText: "无法读取当前版本" }).waitFor();
      else await panel.getByText(version, { exact: true }).waitFor();
    }
    gate.resolve();
    await (await request.response()).finished();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const expected = scenario === "new error" ? "2.0.0" : "3.0.0";
    assert.equal(await panel.getByText(expected, { exact: true }).count(), 1);
    assert.equal(await panel.getByText("v3.0.0", { exact: true }).count(), 1);
    assert.equal(await alert.count(), scenario === "new error" ? 1 : 0);
    await update.click();
    const dialog = page.getByRole("dialog", { name: "更新 Claude Desktop？" });
    await dialog.getByRole("button", { name: "取消" }).click();
    assert.equal(updates, recovery ? 1 : 0, "a running Desktop needs confirmation before updating");
    assert.deepEqual(errors, []);
    console.log("PASS: lifecycle refresh wins after", scenario);
  } finally {
    gate.resolve();
    await browser.close();
  }
}
