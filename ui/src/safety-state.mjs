export function isSafetyCheckMessage(message) {
  return typeof message === "string" && /关键(?:检查|检测)(?:尚未|未|失败|证据不完整)|完成关键检查|外网(?:未放行|保持关闭)|浏览器配置检查未通过/.test(message);
}

const waitLabels = {
  static_ip: "等待绑定的静态 IP 恢复",
  guest_memory: "等待客机内存缓解",
  host_memory: "等待主机内存缓解",
  both_memory: "等待客机和主机内存缓解",
  memory: "等待内存缓解",
  browser_check: "浏览器检查未通过",
};

// The status bar uses the backend's wait token. Unrecognized values stay on
// the ordinary exit label.
export function exitStatusLabel(status) {
  return waitLabels[status?.network_interruption?.wait] || "";
}

// An earlier component warning can outlive the last successful SSH read.
// Only the snapshot failure itself diagnoses the current connection.
export function environmentControlLabel(status, tr) {
  if (!status?.vm_running || status.ready || status.job?.running || status.storage_missing ||
      status.storage_recovery?.required || status.local_vm_storage === false) return "";
  switch (status.environment_control_failure) {
    case "transport": return tr("与环境的 SSH 连接失败");
    case "timeout": return tr("读取环境连接信息超时");
    default: return "";
  }
}

// usererror.Coded closes the message with this code. Only network_error
// can append the gate's current retry schedule.
export function isAttachError(message, retry) {
  const code = "（代码 environment.control.attach）";
  return typeof message === "string" &&
    (message.endsWith(code) || Boolean(retry && message.endsWith(code + "；" + retry)));
}

// A newer read can supersede a job before the browser is healthy. Older
// servers provide no such evidence until the environment is ready.
export function historicalAttachError(status, message, retry) {
  return Boolean(status?.vm_running && (status.ready || status.environment_control_rechecked) &&
    isAttachError(message, retry));
}

export function historicalAttachJob(status) {
  const job = status?.job;
  return Boolean(job && !job.running && !job.canceled &&
    ["start", "safety", "network-recovery"].includes(job.kind) && historicalAttachError(status, job.error));
}

export function networkPauseNote(status, label, tr) {
  if (!status?.network_paused) return "";
  return label ? tr("「{0}」会取消外网暂停，通过检查后才会联网。", label)
    : tr("启动环境时会取消外网暂停，通过检查后才会联网。");
}

export function networkState(status, now = Date.now()) {
  if (!status?.vm_running) return { mode: "stopped", label: "环境已停止" };
  const gate = status.safety?.gate;
  if (!gate) return { mode: "unknown", label: "外网状态待确认" };
  const until = Date.parse(gate.until);
  if (gate.mode === "open" && Number.isFinite(until) && until > now) {
    // DNS availability affects the health display, not the exit permission.
    if (gate.dns_unavailable)
      return { mode: "open", healthy: false, dnsUnavailable: true, label: "连接失败" };
    return { mode: "open", healthy: true, label: "外网已放行" };
  }
  if (gate.mode === "checking" && Number.isFinite(until) && until > now)
    return { mode: "checking", label: "正在检查" };
  if (gate.mode === "closed" || (Number.isFinite(until) && until <= now))
    return { mode: "closed", label: "外网已关闭" };
  return { mode: "unknown", label: "外网状态待确认" };
}

export function canRepairShare(status) {
  return Boolean(status?.ready && !status.network_paused && networkState(status).mode === "closed" &&
    status.safety?.report?.checks?.some(check =>
      check.id === "filesystem_boundary" && check.state === "failed" && check.can_repair_share === true));
}

export function networkLabel(network, tr) {
  return network.dnsUnavailable
    ? `${tr("加密 DNS")} · ${tr(network.label)}`
    : tr(network.label);
}

export function canonicalExitPolicy(value = {}) {
  return {
    mode: value.mode || "dynamic",
    scope: value.scope || "country",
    ip: (value.ip || "").trim(),
    country_code: (value.country_code || "").trim().toUpperCase(),
    region: (value.region || "").trim().replace(/\s+/g, " "),
    city: (value.city || "").trim().replace(/\s+/g, " "),
  };
}

// Only the copy for the clipboard is localized. Keep raw report data,
// diagnostics, state tokens and the list of exported fields unchanged.
export function reportForSharing(report, display = text => text) {
  return {
    policy: report.policy,
    created_at: report.created_at,
    checks: report.checks.map(check => ({
      ...check,
      title: display(check.title),
      evidence: display(check.evidence),
      ...(check.remedy && { remedy: display(check.remedy) }),
    })),
    scope: display("采样与运行时策略检查；不代表平台账号资格或完整虚拟化审计"),
  };
}

export function isGuestLocalURL(value) {
  if (value === "about:blank") return true;
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}
