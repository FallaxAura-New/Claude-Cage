// Run against the packaged phone UI with a delayed receipt from a previous host.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { phoneURL, serveMobileBuild } from "./mobile-built-fixture.mjs";

const require = createRequire(import.meta.url);
const playwright = require(process.env.CAGE_PLAYWRIGHT_MODULE || "playwright");
const browser = await playwright[process.env.CAGE_TEST_BROWSER || "webkit"].launch();

async function checkDelivery(alreadyDelivered) {
  const page = await browser.newPage({viewport: {width: 390, height: 844}, isMobile: true, userAgent: "CageMobile/1"});
  page.setDefaultTimeout(6000);
  const receipt = Promise.withResolvers(), read = Promise.withResolvers();
  const posts = [], errors = [];
  const id = "1d3c18a9-91df-432b-a8e7-0d5fde3d6dfe";
  const old = {id, workspace: "/work", title: "原主机", generation: "A", revision: 1, turns: [], can_send: true};
  let session = old, receiptSent = false;
  const turn = ({request_id, text}, status) => ({id: request_id, prompt: text, status, text: ""});
  try {
    page.on("pageerror", error => errors.push(error.message));
    await serveMobileBuild(page);
    await page.addInitScript(value => history.replaceState({cageCLI: value}, ""), {tool: "code", project: old.workspace, session: id});
    await page.route("**/api/mobile/**", async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      const reply = json => route.fulfill({json});
      if (path.endsWith("/projects")) return reply({ready: true, projects: [{name: "项目", path: old.workspace}]});
      if (path.endsWith("/sessions")) return reply({sessions: [session]});
      if (path.endsWith("/account")) return reply({session, supported: false, candidates: []});
      if (path.endsWith("/" + id)) {
        if (receiptSent) await read.promise;
        return reply(session);
      }
      if (path.endsWith("/messages")) {
        const message = req.postDataJSON();
        posts.push(message);
        if (posts.length === 1) {
          await receipt.promise;
          receiptSent = true;
          return reply({...old, revision: 2, acknowledged_request_id: message.request_id, turns: [turn(message, "queued")]});
        }
        session = {...session, revision: session.revision + 1, turns: [...session.turns, turn(message, "completed")]};
        return reply({...session, acknowledged_request_id: message.request_id});
      }
      errors.push(path);
      return route.fulfill({status: 404});
    });

    await page.goto(phoneURL);
    const composer = page.getByRole("textbox", {name: "消息", exact: true});
    const button = name => page.getByRole("button", {name, exact: true});
    await composer.fill("第一条");
    await button("发送").click();
    await composer.fill("第二条");
    await button("加入待发队列").click();
    await composer.fill("草稿");

    session = {...old, generation: "B", title: "重启后"};
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.getByRole("heading", {name: session.title}).waitFor();
    const checking = page.waitForRequest(req => new URL(req.url()).pathname.endsWith("/" + id));
    receipt.resolve();
    await checking;
    await page.getByText("发送中…", {exact: true}).waitFor({state: "hidden"});
    assert.deepEqual(posts.map(item => item.text), ["第一条"], "queue advanced before confirming the original request");
    assert.match(await page.getByRole("article", {name: "正在发送的消息"}).innerText(), /第一条/);
    assert.match(await page.getByRole("article", {name: "排队待发消息"}).innerText(), /第二条/);

    session = {...session, revision: 2, turns: alreadyDelivered ? [turn(posts[0], "running")] : []};
    read.resolve();
    const delivered = page.getByRole("article", {name: "你的消息"});
    if (alreadyDelivered) {
      await delivered.getByText("第一条").waitFor();
      assert.equal(posts.length, 1, "queue must wait while the original turn is running");
      session = {...session, revision: 3, turns: [turn(posts[0], "completed")]};
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
    }
    await delivered.getByText("第二条").waitFor();
    assert.deepEqual(posts.map(item => item.text), alreadyDelivered ? ["第一条", "第二条"] : ["第一条", "第一条", "第二条"]);
    if (!alreadyDelivered) assert.deepEqual(posts[1], posts[0], "retry must preserve the original ID and text");
    assert.notEqual(posts.at(-1).request_id, posts[0].request_id);
    assert.equal(await composer.inputValue(), "草稿");
    assert.deepEqual(errors, []);
  } finally {
    receipt.resolve();
    read.resolve();
    await page.close();
  }
}

try {
  await checkDelivery(true);
  await checkDelivery(false);
  console.log("Verified mobile delivery order, retry identity and draft retention after a host restart");
} finally {
  await browser.close();
}
