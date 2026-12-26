import React, { useRef, useState, useEffect, useLayoutEffect, useMemo, useCallback, forwardRef, useImperativeHandle } from "react";
import { accountNamesHidden, useAccountPrivacy } from "./account-privacy";
import { anonymousDesktop, desktopRowLabel, originalDesktop } from "./account-privacy-state.mjs";
import {
  ChevronDown,
  ChevronRight,
  Monitor,
  Columns2,
  Power,
  RefreshCw,
  X,
} from "lucide-react";
import RFB from "../.generated/novnc/core/rfb.js";
import { api, native, nativeAvailable } from "./api";
import { AccountIconNumber } from "./agent-icon";
import { ClaudeDesktop } from "./claude-desktop";
import { BrowserUploads } from "./browser-uploads";
import { ProjectDialog } from "./project-dialog";
import { sendFiles } from "./file-transfer";
import { prepareClipboardPaste, sendImage } from "./image-transfer";
import { shareClipboard } from "./shared-clipboard.mjs";
import { accountTextInput } from "./desktop-text-input.mjs";
import { desktopInputChannel } from "./desktop-input-channel.mjs";
import { installRemoteInput } from "./remote-input";
import { guestKeys } from "./guest-keys.mjs";
import { DisplaySizeWarning } from "./display-size-warning";
import { workbenchHasFocus, followDisplaySize, limitDisplayHandshake } from "./remote-display.mjs";
import { isRemoteClient, runtimeSocketURL } from "./client-context.mjs";
import { translate, useTranslation } from "./interface-language.mjs";
import { localizeBackendMessage } from "./backend-message.mjs";
import {
  accountInstance,
  desktopClipboardState,
  desktopInstances,
  desktopMergeNoticeTarget,
  desktopTitle as title,
  flatDesktopTooltip,
  hasDefaultDesktop,
  isMultiDesktopMode,
  showDefaultDesktop,
  pasteActiveDesktopPane,
  soleDesktopInstance,
} from "./account-desktop-state.mjs";

import { closeDesktopTab, desktopGroup, emptyLayout, placeDesktop, refreshDesktopLayout, resizeDesktop, selectedDesktop, singleDesktop } from "./desktop-layout.mjs";
import { PaneTabs, useTabDrag } from "./workspace-tabs";
import { closestSplitEdge, terminalGeometry } from "./terminal-splits.mjs";
import { SplitDivider, useSplitSize } from "./terminal-split-view";

const entry = (id) => "/desktop-instances/" + id;
const keepsFocus = ".chrome, .desktop-tabs, .terminal-divider, [data-browser-dialog]";

function DesktopAccountLabel({ account }) {
  return <>
    <Monitor size={20} strokeWidth={1.75} aria-hidden="true">
      {account.number > 0 && <AccountIconNumber number={account.number} y={10} />}
    </Monitor>
    <span className="account-desktop-label">{desktopRowLabel(account)}</span>
  </>;
}

function DesktopRowAction({ label, icon: Icon, disabled, className = "", onClick, ...props }) {
  return (
    <button
      type="button"
      className={`icon-button ${className}`.trim()}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      {...props}
    >
      <Icon size={14} />
    </button>
  );
}

export function InstanceGroupHeader({ icon: Icon, label, accessibleLabel, expanded, active, onToggle }) {
  return (
    <div className={"account-desktop-row instance-group-header" + (active ? " active" : "")}>
      <button type="button" className="sidebar-link" aria-label={accessibleLabel} aria-expanded={expanded} onClick={onToggle}>
        <Icon size={17} />
        <span className="instance-group-label">{label}</span>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
    </div>
  );
}

export function useAccountDesktops(onShow, onHide, notify, confirm, visible, revision, onDefaultRemoved, preload = false) {
  const hideNames = useAccountPrivacy();
  const tr = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [catalog, setCatalog] = useState(null);
  const [browserWindows, setBrowserWindows] = useState({});
  const [layout, setLayout] = useState(emptyLayout);
  const [preview, setPreview] = useState(null);
  const isBrowser = pane => pane.browser_only || browserWindows[pane.id];
  const [pending, setPending] = useState("");
  const [installID, setInstallID] = useState("");
  const lock = useRef(false);
  const loading = useRef(null);
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const previousDefaultRedirect = useRef(null);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const onHideRef = useRef(onHide);
  onHideRef.current = onHide;
  const onDefaultRemovedRef = useRef(onDefaultRemoved);
  onDefaultRemovedRef.current = onDefaultRemoved;
  useEffect(() => () => { loading.current = null; }, []);
  const refresh = useCallback(async function readCatalog(background = false, silent = false) {
    const read = { request: api("/desktop-instances"), refreshAgain: false };
    loading.current = read;
    const current = () => loading.current === read && !read.refreshAgain;
    try {
      const next = await read.request;
      if (next.instances) next.instances = next.instances.map(item => accountInstance(item, next.accounts));
      // A newer request owns the rendered list, but the caller may still
      // need this response to focus a specific authorized instance.
      if (!current()) return next;
      const nextDefaultRedirect = next?.redirects?.default || "";
      if (previousDefaultRedirect.current !== null) {
        const merged = desktopMergeNoticeTarget(previousDefaultRedirect.current, next);
        if (merged) {
          notifyRef.current(translate("默认 Desktop 与 {0} 为同一账号，已合并到该实例。", title(accountNamesHidden() ? anonymousDesktop(merged, translate) : merged)));
        }
      }
      previousDefaultRedirect.current = nextDefaultRedirect;
      setCatalog(next);
      const previous = layoutRef.current;
      const viewing = Boolean(visibleRef.current);
      const updated = refreshDesktopLayout(previous, next, viewing);
      if (viewing && !updated.tree) {
        if (next.default_removed) onDefaultRemovedRef.current?.();
        const mergedToDefault = previous.groups.some(g => next.redirects?.[g.active] === "default");
        if (next.default_removed || (previous.tree && !mergedToDefault)) onHideRef.current?.();
      }
      setLayout(old => old === previous ? updated : refreshDesktopLayout(old, next, viewing));
      return next;
    } catch (e) {
      if (current() && !silent && !(background && e.status === 409)) notifyRef.current(e.message);
    } finally {
      if (loading.current === read) {
        loading.current = null;
        if (read.refreshAgain) void readCatalog(true);
      }
    }
  }, []);
  // A click during startup can join the preload. Mutations always refresh
  // from the server, even when the first read hasn't finished.
  const getCatalog = async () => {
    if (catalogRef.current) return catalogRef.current;
    if (!loading.current) return refresh();
    try {
      return await loading.current.request;
    } catch (error) {
      notifyRef.current(error.message);
    }
  };
  // Guest login and window lifecycle events advance the revision in the
  // normal workbench status response. Idle panes need no extra SSH polling.
  useEffect(() => {
    if (expanded || visible) void refresh(true);
    else if (preload) void refresh(true, true);
  }, [expanded, visible, preload, revision, refresh]);
  // Keyboard selection replaces the old strip with the new display's strip.
  // Restore focus after React commits it, before remote input can claim it.
  const keyboardTab = useRef("");
  useLayoutEffect(() => {
    if (keyboardTab.current && layout.focus === keyboardTab.current) {
      document.getElementById("desktop-pane-" + layout.focus)?.querySelector('[role="tab"][aria-selected="true"]')?.focus();
    }
  }, [layout]);
  useEffect(() => {
    if (!pending) keyboardTab.current = "";
  }, [pending, layout]);
  const focus = id => {
    if (keyboardTab.current === id) return;
    requestAnimationFrame(() => document.getElementById("desktop-pane-" + id)?.querySelector("canvas")?.focus());
  };
  function selectBrowser(account) {
    if (!account.running || !account.browser_only) return act(account, "browser");
    if (lock.current) return;
    // The guest already has a standalone browser window. Only move the
    // workbench viewport; explicit open/URL actions still go through the job.
    setInstallID("");
    setLayout(singleDesktop(originalDesktop(account)));
    onShow();
    focus(account.id);
    return true;
  }
  function hidePane(id) {
    const current = layoutRef.current;
    if (!desktopGroup(current, id)) return;
    const next = closeDesktopTab(current, id);
    setLayout(next);
    if (!next.tree) onHide();
    else if (current.focus === id) focus(next.focus);
  }
  async function act(account, action, placement = false, create = false, anchor = null, url) {
    if (lock.current) return;
    const unassigned = account.unassigned;
    lock.current = true;
    account = originalDesktop(account);
    try {
      if (
        action === "stop" &&
        !(await confirm({
          title: translate("关闭 {0}？", title(hideNames ? anonymousDesktop(account, translate) : account)),
          privateTitle: translate("关闭 {0}？", title(anonymousDesktop(account, translate))),
          body: translate(account.browser_profile ? "关闭前请先保存该浏览器和 Desktop 中的工作。" : "请先保存这个 Desktop 中的工作。"),
          confirm: translate("关闭实例"),
          anchor,
        }))
      )
        return;
      setPending(account.id);
      if (unassigned) {
        const registered = await api("/claude-account-browsers", account.id ? { account_id: account.id } : {});
        account = accountInstance(registered, catalogRef.current?.accounts);
        setPending(account.id);
      }
      if (create) {
        account = accountInstance(await api("/desktop-instances", {account_id: account.id}), catalogRef.current?.accounts);
        setPending(account.id);
      }
      // A retained account or a running browser does not imply that the
      // Desktop package survived an environment rebuild.
      if (action === "start" && account.id !== "default" && (!account.running || account.browser_only)) {
        const desktop = await api("/claude-desktop");
        if (desktop.installed === false) {
          setInstallID(account.id);
          setLayout(singleDesktop(account));
          onShow();
          return true;
        }
      }
      const showAccount = old => {
        const existing = desktopGroup(old, account.id);
        if (action !== "start") return existing ? placeDesktop(old, account) : singleDesktop(account);
        if (placement === true) {
          const catalog = catalogRef.current;
          const fallback = catalog?.instances?.find(item => item.id === "default") ||
            { id: "default", label: translate("默认 Desktop") };
          const base = old.tree || !hasDefaultDesktop(catalog) ? old : singleDesktop(fallback);
          const target = desktopGroup(base, base.focus);
          return placeDesktop(base, account, { key: target?.key, side: account.id === "default" ? "left" : "right" });
        }
        if (!placement && !existing && old.groups.some(group => isBrowser(selectedDesktop(group)))) {
          return singleDesktop(account);
        }
        return placeDesktop(old, account, placement || null);
      };
      if (action === "start" && (account.id === "default" ||
          (account.running && !account.browser_profile && installID !== account.id &&
           (placement || desktopGroup(layoutRef.current, account.id))))) {
        setInstallID("");
        setLayout(showAccount);
        onShow();
        focus(account.id);
        return true;
      }
      const switching = account.running && (action === "start" || action === "browser");
      if (action !== "focus") {
        let job = await api(entry(account.id) + "/" + action, url ? { url } : {});
        // The controller can wake this request as soon as focus is confirmed.
        // Older controllers ignore wait and continue with normal polling.
        if (switching && job.running) job = await api("/agent/jobs/" + job.id + "?wait=1");
        let delay = switching ? 150 : 500;
        while (job.running) {
          await new Promise((resolve) => setTimeout(resolve, delay));
          delay = Math.min(delay * 2, 500);
          job = await api("/agent/jobs/" + job.id);
        }
        if (job.error || job.canceled) throw new Error(translate(job.error || "操作已取消"));
      }
      // A cold start assigns a new generation. Mount only that display,
      // otherwise the catalog refresh immediately tears down its first stream.
      const coldStart = (action.startsWith("browser") || action === "start") && !account.running;
      if (coldStart) {
        const next = await refresh();
        account = next?.instances?.find(item => item.id === account.id) || account;
      }
      setBrowserWindows(previous => ({ ...previous,
        [account.id]: account.browser_profile && (action.startsWith("browser") || action === "focus"),
      }));
      if (action !== "stop") {
        setInstallID("");
        setLayout(showAccount);
        onShow();
      } else {
        hidePane(account.id);
      }
      // A confirmed switch can accept input immediately. During a burst,
      // discard the older snapshot and inspect ownership once more at the
      // end. Explicit mutations and lifecycle events still read immediately.
      if (switching && loading.current) loading.current.refreshAgain = true;
      else if (switching) void refresh(true);
      else if (!coldStart) await refresh();
      if (action !== "stop") focus(account.id);
      return true;
    } catch (e) {
      notify(e.message);
    } finally {
      lock.current = false;
      setPending("");
    }
  }
  async function restoreDefault() {
    if (lock.current) return;
    await confirm({
      title: translate("恢复默认 Desktop"),
      body: translate("旧默认 Desktop 的本机应用资料会归档。恢复后可在电脑上重新登录，再从手机打开默认 Desktop。"),
      confirm: translate("恢复默认 Desktop"),
      submit: async () => {
        if (lock.current) throw new Error(translate("另一个操作仍在进行，请稍候"));
        lock.current = true;
        setPending("restore-default");
        try {
          await api("/desktop-instances/restore-default", {confirm:true});
          await refresh();
        } finally {
          lock.current = false;
          setPending("");
        }
      },
    });
  }
  // Project only the view. Account IDs and the controller's stored names are
  // used for actions and are never replaced by a placeholder in the registry.
  const visibleCatalog = useMemo(() => !hideNames || !catalog ? catalog : {
    ...catalog, accounts: catalog.accounts?.map(item => anonymousDesktop(item, tr)), instances: catalog.instances?.map(item => anonymousDesktop(item, tr)),
  }, [catalog, hideNames, tr]);
  const visibleLayout = useMemo(() => !hideNames ? layout : {
    ...layout, groups: layout.groups.map(group => ({
      ...group, tabs: group.tabs.map(item => anonymousDesktop(item, tr)),
    })),
  }, [layout, hideNames, tr]);
  const panes = visibleLayout.groups.map(selectedDesktop);
  const hasTabs = isMultiDesktopMode(catalog) || layout.groups.length > 1 ||
    layout.groups[0]?.tabs.length > 1 || panes.some(p => p.id !== "default" && !isBrowser(p));
  const move = (account, drop, keyboard = false) => {
    const source = desktopGroup(layout, account.id);
    if (!source || isBrowser(account) || !account.running && account.id !== "default") {
      return act(account, "start", drop);
    }
    setLayout(old => placeDesktop(old, originalDesktop(account), drop));
    if (!keyboard) focus(account.id);
  };
  return {
    expanded,
    catalog: visibleCatalog,
    installID,
    isBrowser,
    panes,
    layout: visibleLayout,
    activeID: layout.focus || "default",
    hasTabs,
    activeTab: hasTabs && panes.some(pane => pane.id === layout.focus && !isBrowser(pane)),
    preview,
    setPreview,
    move,
    selectTab(account, pointer) {
      if (lock.current) return;
      keyboardTab.current = pointer === false ? account.id : "";
      return act(account, "start");
    },
    focusPane: id => setLayout(old => old.focus === id || !old.groups.some(g => g.active === id)
      ? old : { ...old, focus: id }),
    resize: (id, ratio) => setLayout(old => resizeDesktop(old, id, ratio)),
    pending,
    selectBrowser,
    act,
    restoreDefault,
    getCatalog,
    refresh,
    hidePane,
    clear: () => { setInstallID(""); setLayout(emptyLayout); },
    toggle: () => {
      setExpanded(!expanded);
    },
  };
}

export function DesktopList({ model, disabled, selected, defaultRunning = false, onDefault, onDefaultStop }) {
  const tr = useTranslation();
  const { catalog, expanded, panes, pending } = model;
  const instances = desktopInstances(catalog);
  const multiMode = isMultiDesktopMode(catalog);
  const showDefault = showDefaultDesktop(catalog);
  const original = instances.find((a) => a.id === "default");
  const defaultEntry = original || { id: "default", label: tr("默认 Desktop") };
  const isDefaultRunning = Boolean(defaultEntry.running || defaultRunning);
  const defaultSelected = selected && (!panes.length || panes.some((p) => p.id === "default"));
  const otherInstances = catalog?.supported ? instances.filter((a) => a.id !== "default") : [];
  const { drag, handlers } = useTabDrag(desktopDrag(model, rowsByID, disabled));
  function rowsByID(id) { return id === "default" ? defaultEntry : instances.find(item => item.id === id); }
  const focusRowActions = (event) => {
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.parentElement?.querySelector(":is(.terminal-row-actions, .instance-actions) button:not(:disabled)")?.focus();
  };
  if (!multiMode) {
    const sole = soleDesktopInstance(catalog);
    const isDefaultSole = !sole || sole.id === "default";
    const isSoleRunning = isDefaultSole ? isDefaultRunning : Boolean(sole.running);
    const isSolePending = pending === (sole?.id || "default");
    const flatSelected = Boolean(selected);
    const hasCustomDefault = Boolean(
      isDefaultSole &&
        sole &&
        (sole.number > 0 || (sole.label && sole.label !== tr("默认 Desktop") && sole.label !== "默认 Desktop")),
    );
    const showStop = isSoleRunning && (isDefaultSole ? Boolean(onDefaultStop) : true);
    const openSole = () => {
      if (isDefaultSole) onDefault();
      else void model.act(sole, "start");
    };
    const stopSole = (event) => {
      if (isDefaultSole) onDefaultStop(hasCustomDefault ? sole : null, event.currentTarget);
      else void model.act(sole, "stop", false, false, event.currentTarget);
    };
    return (
      <div className="account-desktop-nav">
        <div className={`account-desktop-row ${flatSelected ? "active" : ""}`}>
          <button
            type="button"
            className="sidebar-link"
            title={flatDesktopTooltip(sole, tr("默认 Desktop"))}
            aria-current={flatSelected ? "page" : undefined}
            disabled={Boolean(pending) || disabled}
            onClick={openSole}
            onContextMenu={focusRowActions}
            onKeyDown={(event) => {
              if (event.key === "F10" && event.shiftKey) focusRowActions(event);
            }}
          >
            <Monitor size={17} />
            <span className="instance-group-label">Claude Desktop</span>
            {isSolePending || isSoleRunning ? (
              <span className="account-desktop-status" aria-hidden="true">
                {isSolePending ? "…" : "●"}
              </span>
            ) : null}
          </button>
          {showStop && (
            <div className="instance-actions" role="group" aria-label={tr("{0} 的操作", "Claude Desktop")}>
              <DesktopRowAction label={tr("关闭应用")} icon={Power} disabled={Boolean(pending) || disabled} onClick={stopSole} />
            </div>
          )}
        </div>
      </div>
    );
  }
  // The original display has its own actions, but once bound it belongs
  // beside the same accounts as its browser. Leave the registry untouched.
  const rows = showDefault ? [defaultEntry, ...otherInstances] : otherInstances;
  const accountOrder = new Map(catalog?.accounts?.map((account, index) => [account.id, index]));
  const position = (item) => accountOrder.get(item.account_id) ?? (item.id === "default" ? -1 : accountOrder.size);
  rows.sort((a, b) => position(a) - position(b));
  const anyChildActive =
    (showDefault && defaultSelected) ||
    otherInstances.some((a) => selected && panes.some((p) => p.id === a.id));
  const headerSelected = selected && (!expanded || !anyChildActive);
  return (
    <div className="account-desktop-nav">
      <InstanceGroupHeader icon={Monitor} label="Claude Desktop" expanded={expanded} active={headerSelected}
        onToggle={model.toggle} />
      {expanded && (
        <div className="account-desktop-list">
          {rows.map((a) => {
            const isDefault = a.id === "default";
            const opened = panes.some((p) => p.id === a.id && !model.isBrowser(p));
            const active = isDefault ? defaultSelected : selected && opened;
            const running = isDefault ? isDefaultRunning : a.running;
            const showBeside = catalog?.supported && !opened && (panes.some(p => p.id !== a.id) || (!panes.length && !isDefault && showDefault));
            const canStop = running && (!isDefault || Boolean(onDefaultStop));
            const status = running ? tr("· 运行中") : tr("· 未启动");
            return (
              <div className={`account-desktop-row ${active ? "active" : ""}`} key={a.id}>
                <button
                  type="button"
                  title={isDefault ? title(a) : `${title(a)} ${status}`}
                  aria-label={isDefault ? undefined : `${title(a)} ${pending === a.id ? tr("· 处理中") : status}`}
                  aria-pressed={active}
                  className={"sidebar-link desktop-drag-source" + (drag?.id === a.id ? " dragging" : "")}
                  {...handlers(a)}
                  disabled={Boolean(pending) || disabled}
                  onClick={() => model.act(a, "start")}
                  onContextMenu={focusRowActions}
                  onKeyDown={(event) => {
                    if (event.key === "F10" && event.shiftKey) focusRowActions(event);
                  }}
                >
                  <DesktopAccountLabel account={a} />
                  {pending === a.id || running ? <span className="account-desktop-status" aria-hidden="true">{pending === a.id ? "…" : "●"}</span> : null}
                </button>
                {(showBeside || canStop) && (
                  <div className="terminal-row-actions" role="group" aria-label={tr("{0} 的操作", title(a))}>
                    {showBeside && (
                      <DesktopRowAction
                        label={tr("并排打开")}
                        icon={Columns2}
                        disabled={Boolean(pending) || disabled}
                        onClick={() => model.act(a, "start", true)}
                      />
                    )}
                    {canStop && (
                      <DesktopRowAction
                        label={tr("关闭")}
                        icon={Power}
                        disabled={Boolean(pending) || disabled}
                        onClick={(event) => isDefault
                          ? onDefaultStop(a, event.currentTarget)
                          : model.act(a, "stop", false, false, event.currentTarget)}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function desktopDrop(model, id, { clientX: x, clientY: y }) {
  const hit = document.elementFromPoint(x, y);
  const pane = hit?.closest("[data-desktop-group]");
  if (!pane) return null;
  const key = pane.dataset.desktopGroup;
  const group = model.layout.groups.find(item => item.key === key);
  if (!group) return null;
  const local = group.tabs.some(tab => tab.id === id);
  if (hit.closest(".desktop-tabs:not(.desktop-drawer), .pane-tabs")) {
    const tab = hit.closest("[data-desktop-tab]");
    if (!tab) return local && group.tabs.at(-1).id === id ? null : { key };
    const { left, width } = tab.getBoundingClientRect();
    const to = tab.dataset.desktopTab;
    return to === id ? null : { key, to, after: (x > left + width / 2) !== (document.dir === "rtl") };
  }
  if (local && group.tabs.length === 1) return null;
  const box = pane.getBoundingClientRect();
  const top = pane.querySelector(":scope > .desktop-tabs:not(.desktop-drawer)")?.getBoundingClientRect().bottom ?? box.top;
  const [side, distance] = closestSplitEdge({ left: box.left, width: box.width, top, height: box.bottom - top }, x, y);
  if (distance < 0.3) return { key, side };
  return local ? null : { key };
}

function desktopDrag(model, find, disabled) {
  return {
    enabled: () => !disabled && !model.pending && model.hasTabs,
    clear: () => model.setPreview(null),
    onHover(id, event) {
      const drop = desktopDrop(model, id, event);
      model.setPreview(old => {
        if (!drop) return null;
        return old?.id === id && old.key === drop.key && old.side === drop.side &&
          old.to === drop.to && old.after === drop.after ? old : { ...drop, id };
      });
      return drop;
    },
    onDrop(id, event) {
      const drop = desktopDrop(model, id, event);
      const account = find(id);
      if (drop && account && !model.pending) model.move(account, drop);
    },
  };
}

// A lone tab floats over the display. Keep the handle mounted when the
// pointer enters it so a pull never lands on the remote app underneath.
function DesktopDrawer({ account, children }) {
  const tr = useTranslation();
  const drawer = useRef(null);
  const handle = useRef(null);
  const pull = useRef(null);
  const [mode, setMode] = useState("");
  const open = Boolean(mode);
  useEffect(() => {
    if (!open) return;
    const outside = event => {
      if (!drawer.current?.contains(event.target)) setMode("");
    };
    const dismiss = () => setMode("");
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("blur", dismiss);
    };
  }, [open]);
  return <header className="desktop-tabs desktop-drawer" ref={drawer} data-open={open}
    onPointerLeave={event => {
      if (event.pointerType === "mouse" && !event.currentTarget.querySelector(":focus-visible")) setMode("");
    }}
    onKeyDown={event => {
      if (event.key !== "Escape" || !open) return;
      event.preventDefault();
      handle.current.focus();
      setMode("");
    }}>
    <button className="desktop-tab-handle" type="button" ref={handle} aria-expanded={open}
      aria-label={tr(open ? "收起 {0} 的工具栏" : "展开 {0} 的工具栏", title(account))}
      onPointerEnter={event => {
        if (event.pointerType === "mouse" && !event.buttons && !open) setMode("hover");
      }}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pull.current = { y: event.clientY, moved: false };
      }}
      onPointerMove={event => {
        if (!pull.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const distance = event.clientY - pull.current.y;
        if (Math.abs(distance) < 4) return;
        pull.current.moved = true;
        setMode(distance > 0 ? "open" : "");
      }}
      onPointerCancel={() => setMode("")}
      onClick={event => {
        if (!event.detail || !pull.current?.moved) setMode(mode === "open" ? "" : "open");
      }}
    />
    {open && children}
  </header>;
}

function DesktopFrame({ account, group, model, bounds, background, focused, onFocus, children }) {
  const tr = useTranslation();
  const showTabs = group && model.hasTabs && (!model.isBrowser(account) || group.tabs.length > 1);
  const find = id => group.tabs.find(tab => tab.id === id);
  const tabs = showTabs && <PaneTabs tabs={group.tabs} active={account.id} title={title} label={"Claude Desktop · " + tr("标签页")}
        dragOptions={desktopDrag(model, find)} insertion={model.preview}
        onSelect={(id, pointer) => model.selectTab(find(id), pointer)}
        onReorder={(id, to, after) => model.move(find(id), { key: group.key, to, after }, true)}
        renderTab={(tab, props) => <div className="desktop-tab" data-desktop-tab={tab.id} key={tab.id}>
          <button {...props} aria-label={title(tab)}><DesktopAccountLabel account={tab} /></button>
          <button type="button" className="icon-button desktop-tab-close" disabled={Boolean(model.pending)}
            aria-label={tr("关闭标签") + " · " + title(tab)} onClick={() => model.hidePane(tab.id)}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>} />;
  return <section className={"account-desktop-pane" + (account.id === "default" ? " split-default-pane" : "")}
    style={bounds} hidden={background} id={"desktop-pane-" + account.id}
    data-desktop-group={group?.key} aria-label={title(account)} data-focused={focused}
    onPointerDownCapture={onFocus} onFocusCapture={onFocus}>
    {showTabs && (group.tabs.length === 1
      ? <DesktopDrawer account={account}>{tabs}</DesktopDrawer>
      : <header className="desktop-tabs">{tabs}</header>)}
    {children}
  </section>;
}

function DesktopPreview({ model, size }) {
  const tr = useTranslation();
  const drop = model.preview;
  if (!drop || drop.to) return null;
  const { layout } = model;
  const account = desktopGroup(layout, drop.id)?.tabs.find(tab => tab.id === drop.id)
    || model.catalog?.instances?.find(item => item.id === drop.id);
  if (!account) return null;
  const next = placeDesktop(layout, account, drop);
  const geometry = terminalGeometry(next.tree, size.width, size.height);
  const label = { left: tr("向左拆分"), right: tr("向右拆分"), top: tr("向上拆分"), bottom: tr("向下拆分") }[drop.side] || tr("标签页");
  return next.groups.map(group => {
    const target = group.active === drop.id;
    return <div className="desktop-preview" data-target={target} key={group.key}
      style={geometry.panes.get(group.key)} aria-hidden="true">
      <span>{target ? label + " · " : ""}{title(selectedDesktop(group))}</span>
    </div>;
  });
}

// DesktopPane shows one Desktop instance's display. A plugin's desktop
// application uses it too, with its own address and labels.
export function DesktopPane({
  account, isBrowser,
  claudeDesktop = false,
  path: instancePath = entry(account.id),
  group, model, bounds,
  inputLabel = "Claude Desktop 输入",
  ready = true,
  visible,
  background = false,
  windowVisible = true,
  focused,
  onFocus,
  keyboard,
  systemClipboard = true,
  onStatus,
  onFallback,
  onControl,
}) {
  const tr = useTranslation();
  const box = useRef(null);
  const rfb = useRef(null);
  const input = useRef(null);
  const clipboardRef = useRef(null);
  const clipboardReady = useRef(false);
  const screenVisible = visible && windowVisible;
  const clipboardState = desktopClipboardState({
    ready,
    focused,
    visible,
    windowVisible,
    native: nativeAvailable(),
  });
  const clipboardVisibleRef = useRef(clipboardState.pollingVisible);
  clipboardVisibleRef.current = clipboardState.pollingVisible;
  const current = useRef({ visible: screenVisible && focused, keyboard, systemClipboard, onStatus, onFallback });
  current.current = { visible: screenVisible && focused, keyboard, systemClipboard, onStatus, onFallback };
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!isBrowser || !focused || !screenVisible) return;
    const command = event => {
      const key = { newTab: "t", closeTab: "w" }[event.detail];
      const client = rfb.current;
      if (!key || !client) return;
      event.preventDefault();
      client.sendKey(0xffe3, "ControlLeft", true);
      client.sendKey(key.charCodeAt(0), "Key" + key.toUpperCase());
      client.sendKey(0xffe3, "ControlLeft", false);
    };
    window.addEventListener("browser-tab-command", command);
    return () => window.removeEventListener("browser-tab-command", command);
  }, [isBrowser, focused, screenVisible]);
  const [sizeError, setSizeError] = useState(false);
  const [connected, setConnected] = useState(false);
  const streamWanted = screenVisible || (background && connected);
  const [attempt, retry] = useState(0);
  const failures = useRef(0);
  const frameFallback = useRef(null);
  const sizingRef = useRef(null);
  useEffect(() => {
    if (!focused || !screenVisible) input.current?.deactivate();
    if (rfb.current) {
      rfb.current.viewOnly = !screenVisible;
      rfb.current.cagePaused = !screenVisible;
    }
  }, [focused, screenVisible]);
  useEffect(() => {
    if (focused && screenVisible && connected) {
      const timer = setTimeout(() => {
        if (!workbenchHasFocus()) rfb.current?.focus();
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [focused, screenVisible, connected]);
  useEffect(() => {
    if (!clipboardState.connected) return;
    clipboardReady.current = false;
    const clipboard = shareClipboard({
      connect: () => new WebSocket(runtimeSocketURL(instancePath + "/clipboard")),
      native,
      onStatus: (text) => current.current.onStatus?.(text),
      setActive: (active) => { clipboardReady.current = Boolean(active); },
      isVisible: () => clipboardVisibleRef.current,
    });
    clipboardRef.current = clipboard;
    return () => {
      clipboardReady.current = false;
      clipboardRef.current = null;
      clipboard.dispose();
    };
  }, [account.id, account.generation, clipboardState.connected, instancePath]);
  useEffect(() => {
    clipboardRef.current?.setVisible(clipboardState.pollingVisible);
  }, [clipboardState.pollingVisible]);
  useEffect(() => {
    if (background) return;
    onControl(account.id, {
      focus: () => rfb.current?.focus(),
      edit: (action) => (input.current?.focused() ? input.current.edit(action) : false),
      pasteText: (text) => Boolean(input.current?.paste(text)),
    });
    return () => onControl(account.id, null);
  }, [account.id, onControl, background]);
  useEffect(() => {
    if (!streamWanted) { setConnected(false); return; }
    const container = box.current;
    if (!container) return;
    let live = true,
      client,
      keys,
      channel,
      sizing,
      clearHandshake,
      reconnectTimer;
    const valid = () => live && current.current.visible;
    setConnected(false);
    setMessage("正在连接…");
    setSizeError(false);
    const path = instancePath;
    const scheduleRetry = (text) => {
      if (!live) return;
      setConnected(false);
      setMessage(text);
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(
        () => retry((v) => v + 1),
        Math.min(1000 * 2 ** failures.current++, 5000),
      );
    };
    const stopSizing = () => {
      sizing?.dispose();
      sizing = undefined;
      sizingRef.current = null;
    };
    const credentials = new AbortController();
    api(path + "/vnc-credentials", undefined, "GET", {}, { signal: credentials.signal })
      .then(({ password, native_input, display_scale, dynamic_scale, browser_wheel_divisor }) => {
        if (!live) return;
        // The local link can request a fresh frame without a WAN round trip.
        // Keep continuous updates and stronger compression for remote links.
        const paceFrames = account.browser_profile && !isRemoteClient();
        const reuse = paceFrames && (frameFallback.current?.path !== path ||
          frameFallback.current.generation !== account.generation);
        client = new RFB(container, runtimeSocketURL(path + (reuse ? "/vnc?frames=copy" : "/vnc")), {
          credentials: { password },
          cagePacedUpdates: paceFrames,
          cageWheelDivisor: () => browser_wheel_divisor || 0,
        });
        clearHandshake = limitDisplayHandshake(client);
        rfb.current = client;
        keys = guestKeys(client.sendKey.bind(client));
        client.sendKey = keys.sendKey;
        client.scaleViewport = true;
        client.background = "var(--paper)";
        // The workbench sizes the display in screen pixels and sets its density;
        // noVNC's own request would use CSS pixels at 96 DPI.
        client.resizeSession = false;
        client.focusOnClick = true;
        client.qualityLevel = 8;
        client.compressionLevel = paceFrames ? 1 : 2;
        client.addEventListener("firstframe", () => {
          if (!live) return;
          // A recovery stream only needs to cover this interruption.
          // The next connection should try frame reuse again.
          frameFallback.current = null;
          failures.current = 0;
          setConnected(true);
          setMessage("");
        });
        client.addEventListener("connect", () => {
          if (!live) return;
          setMessage("正在连接画面");
          stopSizing();
          // A session started by an earlier version keeps 96 DPI and reports
          // display_scale 1: its pane is sized in CSS pixels as before.
          sizing = followDisplaySize({
            client, container, desktop: true, density: display_scale ?? 1, follow: dynamic_scale === true,
            resize: (size) => api(path + "/resize", size),
            onError: () => { if (live) setSizeError(true); },
            onSuccess: () => { if (live) setSizeError(false); },
          });
          sizingRef.current = sizing;
          input.current?.dispose();
          channel?.dispose();
          const connection = desktopInputChannel(() => new WebSocket(runtimeSocketURL(path + "/input")));
          channel = connection;
          const request = async (value) => {
            if (value.mode !== "cancel" && !valid()) throw new Error("输入实例已切换，请重新点击输入框");
            const result = await connection.request(value);
            if (value.mode !== "cancel" && !valid()) throw new Error("输入实例已切换，请重新点击输入框");
            return result;
          };
          input.current = installRemoteInput(
            {
              events: client,
              setKeyboardTarget: (target) => client.cageSetKeyboardTarget(target),
              sendKey: (...key) => client.sendKey(...key),
              focus: () => client.focus(),
              pasteText: (text) => client.cagePasteText(text),
              runKeyAction: (action) => client.cageRunInput(action),
            },
            container,
            {
              claudeDesktop,
              systemClipboard: () => current.current.systemClipboard,
              clipboardActive: () => clipboardReady.current,
              syncClipboard: async () => {
                const clipboard = clipboardRef.current;
                if (!clipboard || !clipboardReady.current) throw new Error("剪贴板连接尚未就绪");
                await clipboard.sync();
                if (!valid() || clipboard !== clipboardRef.current) throw new Error("粘贴实例已切换");
              },
              caretRect: native_input ? (session) => request({ mode: "status", session }) : undefined,
              insertComposition: native_input
                ? (_id, value) => client.cageRunInput(async () => {
                    const result = await request(value);
                    if (value.mode !== "cancel" && !result.available) {
                      throw new Error("输入位置已失去焦点，请重新点击输入框");
                    }
                    return result;
                  }, value)
                : undefined,
              // Legacy plugin displays can still lack an input relay. Never
              // use their clipboard transport for an account's typed text.
              insertText: native_input || account.browser_profile || account.browser_only
                ? accountTextInput(client, connection.request, committed => live && (committed || current.current.visible))
                : text => client.cagePasteContent(Promise.resolve({ text }), undefined, valid),
              // Browser-only and plugin displays have their own input paths.
              preparePaste: claudeDesktop
                ? () => prepareClipboardPaste("desktop", undefined, { valid, desktop: account.id })
                : undefined,
              pasteContent: (content, prepared) => client.cagePasteContent(
                content,
                (payload) => {
                  if (!valid()) throw new Error("输入目标已切换，请重新传递文件");
                  if (payload.files || payload.fileSelection) {
                    return sendFiles(payload, "desktop", undefined, {
                      valid,
                      desktop: account.id,
                    });
                  }
                  if (!prepared) throw new Error("请从本机复制图片后，在此实例按粘贴快捷键，或以文件方式拖入图片");
                  return sendImage(payload, "desktop", undefined, { prepared });
                },
                valid,
              ),
              inputLabel,
              tabId: () => `desktop:${account.id}`,
              mode: () => current.current.keyboard,
              isActive: valid,
              onStatus: (text) => current.current.onStatus?.(text),
              onFallback: (...args) => current.current.onFallback?.(...args),
            },
          );
          if (valid() && !workbenchHasFocus()) {
            client.focus();
          }
        });
        client.addEventListener("disconnect", () => {
          if (!live) return;
          rfb.current = null;
          // Older displays may lack shared memory or damage notifications.
          // Reuse the normal reconnect path with Xvnc's own encoder.
          if (reuse) frameFallback.current = { path, generation: account.generation };
          keys?.stop();
          stopSizing();
          input.current?.dispose();
          input.current = null;
          channel?.dispose();
          channel = undefined;
          scheduleRetry("画面已断开");
        });
        client.addEventListener("securityfailure", () => {
          scheduleRetry("画面连接校验失败");
        });
      })
      .catch((e) => {
        scheduleRetry(e.message || "画面连接失败");
      });
    return () => {
      live = false;
      credentials.abort();
      clearTimeout(reconnectTimer);
      stopSizing();
      input.current?.dispose();
      input.current = null;
      channel?.dispose();
      keys?.stop();
      clearHandshake?.();
      rfb.current?.disconnect();
      rfb.current = null;
    };
  }, [account.id, account.generation, account.browser_profile, account.browser_only, streamWanted, attempt, instancePath, claudeDesktop]);
  return (
    <DesktopFrame account={account} group={group} model={model} bounds={bounds} background={background}
      focused={focused} onFocus={onFocus}>
      <div className="account-desktop-screen" ref={box} />
      {sizeError && !message && (
        <DisplaySizeWarning className="account-desktop-message" onRetry={() => sizingRef.current?.retry()} />
      )}
      {message && (
        <div className="account-desktop-message" role="status">
          {localizeBackendMessage(message, tr)}{" "}
          {message !== "正在连接…" && (
            <button onClick={() => retry(attempt + 1)}>{tr("重新连接")}</button>
          )}
        </div>
      )}
    </DesktopFrame>
  );
}

export const accountDisplayKey = item => item.id + ":" + item.generation;

// Keep two recent local displays while switching accounts. Their paced
// viewers stop asking for pixels until shown. Continuous streams (remote
// clients and the ordinary browser) retain only a brief round trip.
export function useRecentDisplays(key) {
  const [recent, setRecent] = useState([]);
  const local = key !== "web" && !isRemoteClient();
  useEffect(() => {
    if (!key) { setRecent([]); return; }
    // Each hidden display owns two canvases and, for local copy frames,
    // two full-resolution capture buffers. Age it from its own last use.
    const now = performance.now();
    setRecent(old => [
      { key, expires: Infinity },
      ...old.filter(item => item.key !== key && item.expires > now)
        .slice(0, local ? 2 : 1)
        .map(item => ({
          key: item.key,
          expires: Math.min(item.expires, now + (local && item.key !== "web" ? 15000 : 5000)),
        })),
    ]);
  }, [key, local]);
  useEffect(() => {
    if (recent.length < 2) return;
    const next = Math.min(...recent.map(item => item.expires));
    const timer = setTimeout(() => {
      const now = performance.now();
      setRecent(old => old.filter(item => item.expires > now));
    }, Math.ceil(next - performance.now()));
    return () => clearTimeout(timer);
  }, [recent]);
  return key ? recent.map(item => item.key).filter(id => id !== key).slice(0, local ? 2 : 1) : [];
}

export const DesktopPanes = forwardRef(function DesktopPanes(
  {
    model,
    ready = true,
    visible,
    windowVisible = true,
    keyboard,
    systemClipboard = true,
    uploads = [],
    status,
    onProjectOpened,
    onStatus,
    onFallback,
    onDetails,
    retainedDisplays = [],
    background = false,
    renderDefault,
    defaultControl,
  },
  ref,
) {
  const tr = useTranslation();
  const [closedChooser, setClosedChooser] = useState("");
  const desktopUpdating = Boolean(status?.job?.running && status.job.kind === "claude-desktop-update");
  const controls = useRef(new Map());
  const setControl = useCallback((id, control) => {
    if (control) controls.current.set(id, control);
    else controls.current.delete(id);
  }, []);
  const defaultEntry = model.catalog?.instances?.find((item) => item.id === "default") || { id: "default", label: tr("默认 Desktop") };
  const panes = model.panes.length ? model.panes : [defaultEntry];
  const displays = background ? panes : [...panes, ...retainedDisplays];
  const hasDefaultPane = panes.some((pane) => pane.id === "default");
  const { layout, activeID: activePaneID } = model;
  const split = layout.groups.length > 1;
  const { viewport, size } = useSplitSize(model.hasTabs);
  const geometry = split ? terminalGeometry(layout.tree, size.width, size.height) : null;
  useEffect(() => {
    if (!split || !visible) return;
    document.getElementById("desktop-pane-" + activePaneID)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [split, activePaneID, visible]);
  useImperativeHandle(
    ref,
    () => ({
      edit: (action) => {
        const target = activePaneID === "default" ? defaultControl?.current : controls.current.get(activePaneID);
        return target?.edit(action) || false;
      },
      pasteText: (text) => pasteActiveDesktopPane({
        activePaneID,
        defaultControl: defaultControl?.current,
        controls: controls.current,
        text,
        onUnavailable: () => onStatus?.(tr("粘贴连接未就绪，请重新连接画面后重试")),
      }),
    }),
    [activePaneID, defaultControl, onStatus, tr],
  );
  const paneIDs = new Set(model.panes.filter((pane) => pane.id !== "default").map((pane) => pane.id));
  const paneUploads = uploads.filter((item) => item.desktop && paneIDs.has(item.desktop));
  const directoryRequest = paneUploads.find((item) => item.directory && item.id !== closedChooser);
  return (
    <div className="account-desktop-shell" hidden={background}>
      {desktopUpdating && !hasDefaultPane && (
        <div className="desktop-progress" role="status">
          <RefreshCw size={16} className="spin" />
          {localizeBackendMessage(status.job.message, tr)}
          {onDetails && (
            <button className="text-button" onClick={onDetails}>
              {tr("查看进度")}
            </button>
          )}
        </div>
      )}
      <div className="account-desktop-panes desktop-viewport" ref={viewport}>
        {!nativeAvailable() && <BrowserUploads requests={paneUploads} onStatus={onStatus} />}
        {directoryRequest && status && (
          <ProjectDialog
            key={directoryRequest.id}
            status={status}
            activate={false}
            onClose={() => {
              setClosedChooser(directoryRequest.id);
              void api("/input/files/cancel", {
                target: "desktop",
                id: directoryRequest.id,
                desktop: directoryRequest.desktop,
              }).catch((e) => onStatus?.(e.message));
            }}
            onOpened={async (workspace) => {
              await api("/input/files/directory", {
                target: "desktop",
                id: directoryRequest.id,
                desktop: directoryRequest.desktop,
                workspace,
              });
              setClosedChooser(directoryRequest.id);
              await onProjectOpened?.(workspace);
            }}
          />
        )}
        <div className="desktop-canvas" data-split={split} style={geometry && {
          minWidth: geometry.minimum.width, minHeight: geometry.minimum.height,
        }}>
          {displays.map((a) => {
            const group = layout.groups.find(g => g.active === a.id);
            const hidden = background || retainedDisplays.includes(a);
            const frame = {
              account: a, model, group, background: hidden, bounds: geometry?.panes.get(group?.key),
              focused: !hidden && activePaneID === a.id,
              onFocus: () => model.focusPane(a.id),
            };
            if (a.id === "default") {
              return <DesktopFrame key={a.id} {...frame}>{renderDefault?.(frame.focused)}</DesktopFrame>;
            }
            if (a.id === model.installID && !hidden) {
              return <ClaudeDesktop key={a.id} status={status} visible={visible} autoStart={false}
                onDetails={onDetails} onStatus={onStatus} startAccount={() => model.act(a, "start")} />;
            }
            return <DesktopPane
              key={a.browser_profile ? accountDisplayKey(a) : a.id}
              {...frame}
              isBrowser={model.isBrowser(a)}
              claudeDesktop={!a.browser_only}
              ready={ready && !(desktopUpdating && !a.browser_only)}
              visible={visible && !hidden}
              windowVisible={windowVisible}
              keyboard={keyboard}
              systemClipboard={systemClipboard}
              onStatus={onStatus}
              onFallback={onFallback}
              onControl={setControl}
            />;
          })}
          {geometry?.dividers.map(divider => <SplitDivider key={"divider-" + divider.id} divider={divider}
            onResize={model.resize} label="Claude Desktop" />)}
          <DesktopPreview model={model} size={size} />
        </div>
      </div>
    </div>
  );
});
