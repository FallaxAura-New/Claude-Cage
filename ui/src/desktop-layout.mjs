import { isMultiDesktopMode, reconcileAccountDesktopPanes } from "./account-desktop-state.mjs";
import { adjacentTerminal, reconcileSplits, resizeTerminalSplit, splitTerminal } from "./terminal-splits.mjs";

// The split tree addresses groups, not accounts. Selecting another tab changes
// only the displayed account, never the position or size of a group.
export const emptyLayout = { tree: null, groups: [], focus: "", serial: 0 };
export const selectedDesktop = group => group.tabs.find(tab => tab.id === group.active);
export const desktopGroup = (layout, id) => layout.groups.find(g => g.tabs.some(tab => tab.id === id));

export function singleDesktop(account) {
  return { tree: "0", groups: [{ key: "0", tabs: [account], active: account.id }], focus: account.id, serial: 0 };
}

// Equal shares along a row/column. A perpendicular branch occupies one
// share. Keep user-adjusted dividers outside the changed run intact.
function balance(tree, previous) {
  const shares = new Map();
  function visit(node, measure) {
    if (typeof node === "string") return { tree: node };
    const first = visit(node.first, measure), second = visit(node.second, measure);
    const a = first.tree.axis === node.axis ? first.count : 1;
    const b = second.tree.axis === node.axis ? second.count : 1;
    const count = a + b;
    if (measure) shares.set(node.id, { a, b });
    const old = shares.get(node.id);
    const ratio = old?.a === a && old.b === b ? node.ratio : a / count;
    return { tree: { ...node, first: first.tree, second: second.tree, ratio }, count };
  }
  visit(previous, true);
  return visit(tree, false).tree;
}

function prune(layout, groups) {
  if (!groups.length) return emptyLayout;
  const keys = new Set(groups.map(g => g.key));
  const old = desktopGroup(layout, layout.focus);
  const neighbor = keys.has(old.key) ? old.key : adjacentTerminal(layout.tree, old.key, keys);
  const focus = groups.find(g => g.key === neighbor).active;
  if (groups.length === layout.groups.length) return { ...layout, groups, focus };
  const [remaining] = reconcileSplits([layout.tree], keys);
  return { ...layout, groups, focus, tree: remaining ? balance(remaining, layout.tree) : groups[0].key };
}

function updateTabs(layout, resolve) {
  const groups = [];
  for (const group of layout.groups) {
    const tabs = group.tabs.map(resolve);
    const index = group.tabs.findIndex(tab => tab.id === group.active);
    const kept = tabs.filter(Boolean);
    if (!kept.length) continue;
    const active = (tabs[index] || kept[Math.min(index, kept.length - 1)]).id;
    groups.push({ ...group, tabs: kept, active });
  }
  return prune(layout, groups);
}

export function closeDesktopTab(layout, id) {
  return updateTabs(layout, tab => tab.id === id ? null : tab);
}

export function refreshDesktopLayout(layout, catalog, viewingDefault) {
  const updated = reconcileAccountDesktopPanes(layout.groups.flatMap(g => g.tabs), catalog, viewingDefault);
  // The single-account view can already be on screen when the catalog
  // discovers a second account. Make its implicit default a drag target.
  if (!layout.groups.length) {
    if (updated.length) return singleDesktop(updated[0]);
    const entry = viewingDefault && isMultiDesktopMode(catalog) && !catalog.default_removed &&
      catalog.instances?.find(item => item.id === "default");
    return entry ? singleDesktop(entry) : layout;
  }
  const byID = new Map(updated.map(tab => [tab.id, tab]));
  return updateTabs(layout, tab => {
    const id = catalog.redirects?.[tab.id] || tab.id;
    const next = byID.get(id);
    byID.delete(id);
    return next;
  });
}

export function resizeDesktop(layout, id, ratio) {
  return { ...layout, tree: resizeTerminalSplit([layout.tree], id, ratio)[0] };
}

// Preview and commit both use this transform. Remove the source first so a
// move cannot duplicate a viewer, even if its old group disappears.
export function placeDesktop(layout, account, drop) {
  if (!layout.tree) return singleDesktop(account);
  const id = account.id;
  const source = desktopGroup(layout, id);
  const target = drop ? layout.groups.find(g => g.key === drop.key) : source || desktopGroup(layout, layout.focus);
  if (!target) return layout;
  if (!drop && source) {
    const groups = layout.groups.map(g => g === source ? { ...g, active: id } : g);
    return { ...layout, groups, focus: id };
  }
  const side = drop?.side;
  if (source === target && ((side && target.tabs.length === 1) || drop.to === id)) return layout;
  const base = source && (source !== target || side) ? closeDesktopTab(layout, id) : layout;
  if (side) {
    const serial = base.serial + 1;
    const key = String(serial);
    const [tree] = splitTerminal([base.tree], target.key, key, side, key);
    const groups = [...base.groups, { key, active: id, tabs: [account] }];
    return { serial, groups, focus: id, tree: balance(tree, base.tree) };
  }
  const groups = base.groups.map(group => {
    if (group.key !== target.key) return group;
    const tabs = group.tabs.filter(tab => tab.id !== id);
    const index = tabs.findIndex(tab => tab.id === drop?.to);
    tabs.splice(index < 0 ? tabs.length : index + Number(drop.after), 0, account);
    return { ...group, active: id, tabs };
  });
  return { ...base, groups, focus: id };
}
