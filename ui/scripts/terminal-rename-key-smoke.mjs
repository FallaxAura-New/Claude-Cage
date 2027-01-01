import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

// F2 on a focused sidebar terminal row opens the existing rename dialog.
const engine = process.env.CAGE_TEST_BROWSER || "chromium";
const { page, state, browser, errors } = await createWorkbench({
  url: process.env.CAGE_UI_URL || "http://127.0.0.1:5217",
});
const workspace = state.settings.workspace;
const dialog = page.getByRole("dialog", { name: "重命名标签", exact: true });
const input = dialog.getByLabel("标签名称");
const row = name => page.locator(".workspace-sidebar").getByRole("tab", { name, exact: true });
const focused = locator => locator.evaluate(node => node === document.activeElement);
try {
  state.status.ready = state.status.vm_running = true;
  state.terminals = [
    { id: "rename-a", workspace, title: "终端 A" },
    { id: "rename-b", workspace, title: "终端 B" },
  ];
  await row("终端 B").waitFor();
  await row("终端 A").click();
  assert.match(await row("终端 A").getAttribute("aria-keyshortcuts"), /(^| )F2( |$)/);

  // Arrow keys move focus to another terminal; F2 targets the focused row.
  await row("终端 A").focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(row("终端 B")), true, "ArrowDown did not focus the next terminal");
  await page.keyboard.press("F2");
  await dialog.waitFor();
  assert.equal(await focused(input), true, "rename field is not focused");
  assert.equal(await input.inputValue(), "终端 B");

  await input.fill("不应保存");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await row("终端 B").waitFor();
  assert.equal(await focused(row("终端 B")), true, "Escape did not return focus to the row");

  await page.keyboard.press("Shift+F2");
  assert.equal(await dialog.count(), 0, "modified F2 opened rename");

  await page.keyboard.press("F2");
  await dialog.waitFor();
  await input.fill("构建终端");
  // A local title must be retryable if the layout could not be saved.
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key !== "cage-tab-layout") return write.call(this, key, value);
      Storage.prototype.setItem = write;
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    };
  });
  await page.keyboard.press("Enter");
  await dialog.getByRole("alert").waitFor();
  assert.equal(await focused(input), true, "failed local rename lost focus");
  assert.equal(await input.inputValue(), "构建终端");
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await row("构建终端").waitFor();
  assert.equal(await row("终端 A").count(), 1, "F2 renamed the wrong terminal");
  assert.equal(await focused(row("构建终端")), true, "Enter did not return focus to the row");

  // F2 typed inside a terminal belongs to the terminal program.
  const xterm = page.locator(".xterm-helper-textarea");
  assert.ok(await xterm.count() > 0, "no terminal input to test");
  await xterm.last().focus();
  await page.keyboard.press("F2");
  assert.equal(await dialog.count(), 0, "F2 inside a terminal opened rename");

  // Shared titles go through the host. Enter and Escape must not submit
  // twice or discard the draft while the first write is pending.
  const path = "**/api/terminals/rename-shared/metadata";
  let release, requests = 0;
  const reply = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => {
    requests++;
    await reply;
    await route.fulfill({ status: 400, contentType: "text/plain", body: "保存失败，请重试" });
  });
  state.terminals.push({
    id: "rename-shared", kind: "claude", workspace, title: "共享终端",
    cli_session_id: "12345678-1234-4321-aaaa-123456789abc", metadata_set: true,
  });
  await row("共享终端").press("F2");
  await input.fill("共享任务");
  await Promise.all([page.waitForRequest(path), page.keyboard.press("Enter")]);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  assert.equal(await input.isDisabled(), true);
  release();
  await dialog.getByRole("alert").waitFor();
  assert.equal(requests, 1);
  assert.equal(await input.isEnabled(), true);
  assert.equal(await input.inputValue(), "共享任务");
  assert.equal(await focused(input), true, "rejected host rename lost focus");
  await page.keyboard.press("Escape");

  // A poll can remove a private tab while its rename dialog is open.
  state.terminals.push({ id: "private", workspace, title: "临时", incognito: true });
  const privateRow = row("无痕 · 临时");
  await privateRow.press("F2");
  await input.fill("不应写入本地");
  state.terminals = state.terminals.filter(tab => tab.id !== "private");
  await privateRow.waitFor({ state: "hidden" });
  await page.keyboard.press("Enter");
  await dialog.getByRole("alert").waitFor();
  assert.equal(await input.inputValue(), "不应写入本地");
  const layout = await page.evaluate(() => localStorage.getItem("cage-tab-layout"));
  assert.ok(!layout?.includes("不应写入本地"));

  assert.deepEqual(errors, []);
  console.log(`${engine}: sidebar F2 rename, focus, Enter/Escape, modifiers and terminal passthrough passed`);
} finally {
  await browser.close();
}
