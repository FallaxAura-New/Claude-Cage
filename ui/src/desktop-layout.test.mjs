import test from "node:test";
import assert from "node:assert/strict";
import { closeDesktopTab, desktopGroup, emptyLayout, placeDesktop, refreshDesktopLayout,
  resizeDesktop, singleDesktop } from "./desktop-layout.mjs";
import { terminalGeometry } from "./terminal-splits.mjs";

const [a, b, c, d] = ["default", "b", "c", "d"].map(id => ({ id, account_id: id, running: true }));
const split = (layout, tab, target, side) => placeDesktop(layout, tab, { key: desktopGroup(layout, target.id).key, side });
const positions = layout => {
  const { panes } = terminalGeometry(layout.tree, 1200, 900);
  return Object.fromEntries(layout.groups.map(g => [g.active, panes.get(g.key)]));
};

test("a third Desktop shares the row or column, and moving it to another edge collapses its old slot", () => {
  const pair = split(singleDesktop(a), b, a, "right");
  const three = split(pair, c, b, "left");
  const columns = positions(three);
  assert.ok(columns.default.left < columns.c.left && columns.c.left < columns.b.left);
  assert.ok(Object.values(columns).every(p => p.width > 390 && p.width < 400));
  const mixed = split(three, c, b, "top");
  const boxes = positions(mixed);
  assert.deepEqual(boxes.default, positions(pair).default);
  assert.equal(boxes.b.left, boxes.c.left);
  assert.ok(boxes.c.top < boxes.b.top);
  const grid = split(mixed, d, a, "bottom");
  assert.equal(positions(grid).d.top, boxes.b.top);
  assert.equal(closeDesktopTab(grid, d.id).focus, a.id);
  assert.deepEqual(positions(closeDesktopTab(grid, d.id)), boxes);
});

test("moving a background tab out, rejoining a group and closing its active tab preserve other groups", () => {
  let layout = placeDesktop(singleDesktop(a), b);
  layout = split(layout, a, b, "left");
  layout = resizeDesktop(layout, layout.tree.id, .38);
  const before = positions(layout);
  layout = split(layout, c, b, "bottom");
  assert.deepEqual(positions(layout).default, before.default);
  layout = placeDesktop(layout, c, { key: desktopGroup(layout, b.id).key, to: b.id, after: false });
  assert.deepEqual(desktopGroup(layout, b.id).tabs, [c, b]);
  assert.deepEqual(positions(closeDesktopTab(layout, c.id)), before);
  assert.deepEqual(positions(closeDesktopTab(layout, b.id)), { default: before.default, c: before.b });
  assert.equal(closeDesktopTab(singleDesktop(a), a.id), emptyLayout);
});

test("catalog changes update hidden tabs and merge redirected accounts without leaving empty panes", () => {
  const catalog = { supported: true, instances: [a, b, c] };
  const first = refreshDesktopLayout(emptyLayout, catalog, true);
  assert.equal(first.focus, a.id);
  assert.equal(refreshDesktopLayout(emptyLayout, catalog, false), emptyLayout);
  const layout = split(placeDesktop(first, b), c, b, "bottom");
  const refreshed = refreshDesktopLayout(layout, {
    instances: [{ ...b, label: "renamed" }, c], redirects: { default: "b" },
  }, true);
  assert.deepEqual(refreshed.groups.flatMap(g => g.tabs.map(t => t.id)), ["b", "c"]);
  assert.equal(desktopGroup(refreshed, "b").tabs[0].label, "renamed");
  const merged = refreshDesktopLayout(refreshed, { instances: [b], redirects: { c: "b" } }, true);
  assert.equal(merged.focus, b.id);
  assert.equal(merged.groups.length, 1);
  assert.deepEqual(positions(merged).b, { left: 0, top: 0, width: 1200, height: 900 });
});
