import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

let release = Promise.withResolvers();
const dismissed = [];
const { browser, page, errors } = await createWorkbench({
  viewport: { width: 390, height: 844 },
  beforeNavigate: async (page, state) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
    const projects = ["/projects/alpha", "/projects/beta", "/projects/gamma"];
    Object.assign(state.status, { ready: true, vm_running: true, projects });
    state.settings.workspace = projects[0];
    state.terminals = Array.from({ length: 4 }, (_, i) => ({
      workspace: projects[i % 2], id: "t" + i, generation: i + 1, title: "任务 " + i, kind: "shell", closed: true,
    }));
    await page.route("**/api/terminals/dismiss-ended", async route => {
      const [target] = route.request().postDataJSON().terminals;
      dismissed.push(target);
      await release.promise;
      state.terminals = state.terminals.filter(tab => tab.id !== target.id);
      await route.fulfill({ json: { dismissed: [target.id] } });
    });
  },
});

try {
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole("button", { name, exact: true });
  const row = i => page.getByRole("tab", { name: "任务 " + i, exact: true });
  const pane = i => page.locator('[data-terminal-pane="terminal:t' + i + '"]');
  const close = () => Promise.all([
    page.waitForRequest("**/api/terminals/dismiss-ended"),
    button("关闭当前标签").click(),
  ]);
  await row(0).click();
  await close();
  await button("展开侧栏").click();
  await button("alpha 的操作").click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).click();
  const blue = page.getByRole("radio", { name: "蓝色" });
  await page.keyboard.press("ArrowRight");
  assert.ok(await blue.isChecked());
  release.resolve();
  await pane(1).waitFor();
  assert.ok(await blue.isVisible(), "a late close must not discard the sidebar dialog");
  assert.ok(await blue.evaluate(input => input.checked && input === document.activeElement));

  await page.keyboard.press("Meta+w");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await button("工作台").click();
  await page.evaluate(() => window.cageNativeAction("closeTab"));
  assert.deepEqual(dismissed, [{ id: "t0", generation: 1 }]);
  await page.reload();
  await row(1).click();

  // If the closing tab owns a newly opened menu, removing its header must
  // release the shortcuts for the remaining terminals.
  release = Promise.withResolvers();
  await close();
  await page.keyboard.press("Meta+Shift+Enter");
  const menu = page.getByRole("menu", { name: "新建终端" });
  await menu.waitFor();
  release.resolve();
  await pane(2).waitFor();
  await menu.waitFor({ state: "hidden" });
  await page.keyboard.press("Meta+2");
  await pane(3).waitFor();
  await page.keyboard.press("Meta+Shift+Enter");
  await menu.waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await pane(3).evaluate(node => node.contains(document.activeElement)));
  // The home page should still create terminals in the project chosen
  // while the previous terminal was closing.
  await page.keyboard.press("Meta+1");
  await pane(2).waitFor();
  release = Promise.withResolvers();
  await close();
  await button("展开侧栏").click();
  await page.locator('[data-sidebar-project="/projects/gamma"] .project-disclosure').click();
  release.resolve();
  await pane(3).waitFor();
  const sidebarOpen = await button("工作台").isVisible();
  if (!sidebarOpen) await button("展开侧栏").click();
  await button("工作台").click();
  await page.locator('[data-terminal-location="start"]').click();
  const [created] = await Promise.all([
    page.waitForRequest(r => r.url().endsWith("/api/terminals") && r.method() === "POST"),
    page.getByRole("menuitem", { name: "普通终端" }).click(),
  ]);
  assert.equal(created.postDataJSON().workspace, "/projects/gamma");
  assert.ok(sidebarOpen, "a late close must keep the new project visible");
  assert.deepEqual(errors, []);
  console.log("PASS terminal close preserves project selection and appearance, ignores hidden tabs and releases shortcuts");
} finally {
  release.resolve();
  await browser.close();
}
