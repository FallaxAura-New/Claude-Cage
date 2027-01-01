import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const language of ["zh-CN", "ru", "ar"]) {
  const catalog = language === "zh-CN" ? {} :
    JSON.parse(await readFile(new URL(`../src/locales/${language}.json`, import.meta.url), "utf8"));
  const label = key => catalog[key] ?? key;
  const clientContext = { mode: "local", client_platform: "darwin", server_platform: "darwin" };
  const { browser, page, errors } = await createWorkbench({
    waitForReady: false,
    beforeNavigate: async (_, state) => {
      state.status.ready = state.status.vm_running = true;
    },
    clientContext,
    clientRequest: (route, path) => {
      if (path === "/client/language") return route.fulfill({ json: { language, active: language, system: "zh-CN" } });
      if (path === "/client/context") return route.fulfill({ json: clientContext });
      if (path === "/client/about") return route.fulfill({ json: { version: "0.2.9", commit: "a".repeat(40) } });
      return route.fulfill({ json: {} });
    },
  });
  const button = (parent, key) => parent.getByRole("button", { name: label(key), exact: true });
  try {
    await button(page, "设置").click();
    const sidebar = page.locator(".settings-sidebar");
    const nav = sidebar.getByRole("navigation", { name: label("设置分组"), exact: true });
    const back = button(sidebar, "返回工作台");
    const about = button(nav, "关于");
    await back.waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, height, size] of [[1280, 850, 14], [720, 500, 14], [390, 540, 14], [520, 540, 24], [520, 400, 14]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(px => document.documentElement.style.setProperty("--ui-font-size", px + "px"), size);
      const overflow = await sidebar.evaluate(el =>
        [el, el.querySelector("nav"), ...el.querySelectorAll("button, h2")]
          .filter(node => node.scrollWidth > node.clientWidth + 1)
          .map(node => node.getAttribute("aria-label") ?? node.className));
      assert.deepEqual(overflow, [], `${language} sidebar at ${width}px, font ${size}px`);
      const notifications = button(nav, "通知");
      await notifications.waitFor();
      if (language === "ru" && width === 390) {
        for (const target of [sidebar.getByRole("heading", { name: label("设置") }), notifications]) {
          const lines = await target.evaluate(el => {
            const text = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.data.trim());
            const range = document.createRange();
            range.selectNodeContents(text);
            return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size;
          });
          assert.equal(lines, 1, `${await target.innerText()} should fit on one line`);
        }
      }
      assert.ok(await back.locator("svg").isVisible());
      if (width === 1280) assert.ok(await notifications.locator("svg").isVisible());
    }

    // Focus must reveal the last item without moving the return button away.
    await back.focus();
    const count = await nav.getByRole("button").count();
    // macOS WebKit uses Option+Tab to include buttons in keyboard navigation.
    const nextControl = process.platform === "darwin" && browser.browserType().name() === "webkit" ? "Alt+Tab" : "Tab";
    for (let i = 0; i < count; i++) await page.keyboard.press(nextControl);
    assert.ok(await about.evaluate(el => {
      const area = el.closest("nav").getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return document.activeElement === el && el.matches(":focus-visible") &&
        style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 &&
        bounds.left - ring >= area.left - 1 && bounds.right + ring <= area.right + 1 &&
        bounds.top - ring >= area.top - 1 && bounds.bottom + ring <= area.bottom + 1;
    }), `${language} focus outline must fit the scrollport`);
    for (const control of [back, about]) {
      assert.ok(await control.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), `${language} focused section or return button is off screen`);
    }
    await page.keyboard.press("Enter");
    await page.getByRole("region", { name: label("关于 Cage"), exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await sidebar.waitFor({ state: "hidden" });
    // The settings shortcut bypasses click-away dismissal. Workspace menus
    // are mounted outside the inert shell and must not keep handling keys.
    await page.setViewportSize({ width: 720, height: 500 });
    const modifier = await page.evaluate(() => /Mac/i.test(navigator.platform) ? "Meta" : "Control");
    for (const selector of [".project-heading [data-terminal-location]", ".project-more-button", ".account-trigger"]) {
      const trigger = page.locator(selector).first();
      await trigger.press("Enter");
      const menu = page.getByRole("menu");
      await menu.waitFor();
      await page.keyboard.press(modifier + "+,");
      await back.waitFor();
      await page.keyboard.press("ArrowDown");
      assert.ok(await back.evaluate(el => el === document.activeElement), selector + " stole focus from settings");
      assert.equal(await menu.count(), 0, selector + " left a menu over settings");
      await page.keyboard.press("Escape");
      await sidebar.waitFor({ state: "hidden" });
      assert.ok(await trigger.evaluate(el => el === document.activeElement), selector + " did not regain focus");
    }
    // Entering settings hides the panel without losing a terminal in progress.
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.locator(".project-heading [data-terminal-location]").first().press("Enter");
    await page.getByRole("menuitem").filter({ hasText: label("Claude 终端") }).press("Enter");
    const form = page.locator(".terminal-create-form");
    const handoff = form.getByRole("checkbox", { name: label("额度用尽后自动接续") });
    await handoff.check();
    await form.getByRole("checkbox", { name: label("在独立 Git 工作树中启动") }).check();
    const name = form.getByRole("textbox");
    await name.fill("feature-settings");
    for (const open of [
      () => page.keyboard.press(modifier + "+,"),
      () => page.evaluate(() => window.cageWorkbenchAction("settings")),
      () => button(page, "设置").click(),
    ]) {
      await open();
      await back.waitFor();
      assert.equal(await form.count(), 0, "terminal form remained over settings");
      await page.keyboard.press("Escape");
      await sidebar.waitFor({ state: "hidden" });
      assert.equal(await form.count(), 1, "settings discarded the terminal form");
      assert.equal(await name.inputValue(), "feature-settings");
      assert.ok(await handoff.isChecked());
      assert.ok(await name.evaluate(el => el === document.activeElement));
    }
    await page.keyboard.press("Escape");
    assert.equal(await form.count(), 0, "Escape did not close the restored form");
    assert.deepEqual(errors, []);
    console.log("PASS: localized settings sidebar and keyboard navigation", language);
  } finally { await browser.close(); }
}
