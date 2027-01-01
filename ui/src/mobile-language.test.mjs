import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { localizeBackendMessage } from "./backend-message.mjs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("the Russian mobile catalog covers mobile labels and preserves interpolation", () => {
  const mobile = JSON.parse(read("./mobile-cli/ru.json"));
  const desktop = JSON.parse(read("./locales/ru.json"));
  const catalog = { ...desktop, ...mobile };
  const args = message => (message.match(/\{\d+\}/g) || []).sort();
  for (const [source, value] of Object.entries(mobile)) {
    assert.ok(value.trim(), source);
    assert.doesNotMatch(value, /\p{Script=Han}/u, source);
    assert.deepEqual(args(value), args(source), source);
  }
  for (const file of readdirSync(new URL("./mobile-cli/", import.meta.url)).filter(file => /\.(jsx|mjs)$/.test(file))) {
    for (const [, literal] of read("./mobile-cli/" + file).matchAll(/\bmobileText\(("(?:[^"\\]|\\.)*")/g)) {
      const source = JSON.parse(literal);
      assert.ok(catalog[source], `${file}: ${source}`);
    }
  }
});

test("the phone translates current host errors and retains older Desktop guidance", () => {
  const ru = { ...JSON.parse(read("./locales/ru.json")), ...JSON.parse(read("./mobile-cli/ru.json")) };
  for (const source of [
    "请在电脑的「Claude 账号管理」中选择「恢复默认 Desktop」，然后从手机重试",
    "请在电脑的「新建 Desktop」中选择「恢复默认 Desktop」，然后从手机重试",
    "主机已更改 Claude 启动命令。请恢复原配置或新建会话",
    "原会话的 Claude 账号已停用或发生变化",
    "与电脑的连接已中断。请检查手机网络和电脑上的 Cage，再重新读取会话。",
  ]) {
    const message = localizeBackendMessage(source, key => ru[key] ?? key);
    assert.match(message, /\p{Script=Cyrillic}/u, source);
    assert.doesNotMatch(message, /\p{Script=Han}/u, source);
  }
});
