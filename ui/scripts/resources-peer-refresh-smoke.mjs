import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const path = "/api/environment/resources";
let allocation = { automatic: false, memory_gib: 4, cpus: 2, disk_gib: 24 };
const writes = [];
const captured = Promise.withResolvers(), release = Promise.withResolvers();
let holdReadback = false;
const { browser, page, errors } = await createWorkbench({
  async beforeNavigate(page) {
    await page.clock.install();
    await page.route("**" + path, async route => {
      if (route.request().method() === "POST") {
        allocation = route.request().postDataJSON().allocation;
        writes.push(allocation);
        holdReadback = true;
        return route.fulfill({ json: { ok: true } });
      }
      const snapshot = { ...allocation, recommended_memory_bytes: 8 * 2 ** 30,
        recommended_cpus: 6, half_memory_gib: 12, half_cpus: 6, max_memory_gib: 18, max_cpus: 9 };
      if (holdReadback) {
        holdReadback = false;
        captured.resolve();
        await release.promise;
      }
      return route.fulfill({ json: snapshot });
    });
  },
});
try {
  page.setDefaultTimeout(7000);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("navigation", { name: "设置分组" }).getByRole("button", { name: "环境与恢复" }).click();
  const memory = page.getByLabel("内存上限（GiB）", { exact: true });
  const cpus = page.getByLabel("CPU 逻辑核心数", { exact: true });
  const save = page.getByRole("button", { name: "保存资源配置", exact: true });
  const isRead = r => r.url().endsWith(path) && r.method() === "GET";
  async function peer(next) {
    allocation = { ...allocation, ...next };
    const response = page.waitForResponse(r => isRead(r.request()));
    await page.clock.fastForward(4100);
    await (await response).finished();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  }
  assert.equal(await memory.inputValue(), "4");
  assert.ok(await save.isDisabled());
  await peer({ memory_gib: 6, cpus: 3 });
  assert.equal(await memory.inputValue(), "6");
  assert.equal(await cpus.inputValue(), "3");
  assert.ok(await save.isDisabled());
  await memory.fill("5");
  await peer({ cpus: 4 });
  assert.equal(await memory.inputValue(), "5");
  assert.equal(await cpus.inputValue(), "4");
  assert.ok(await save.isEnabled());

  // While the save's readback is still in flight, another client saves again.
  try {
    await save.click();
    await captured.promise;
    assert.deepEqual(writes, [{ automatic: false, memory_gib: 5, cpus: 4, disk_gib: 24 }]);
    await peer({ memory_gib: 7, cpus: 5 });
    assert.equal(await cpus.inputValue(), "5");
  } finally { release.resolve(); }
  await page.getByText("已保存，下次启动环境时生效。", { exact: true }).waitFor();
  assert.equal(await memory.inputValue(), "7");
  assert.equal(await cpus.inputValue(), "5");
  assert.ok(await save.isDisabled());
  await page.getByRole("button", { name: "返回工作台", exact: true }).click();
  await memory.waitFor({ state: "detached" });
  assert.equal(writes.length, 1);
  assert.deepEqual(errors, []);
  console.log("PASS: resource drafts merge peer edits and ignore older save readbacks.");
} finally { await browser.close(); }
