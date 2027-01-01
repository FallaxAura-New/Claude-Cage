import { setMessages, translate } from "../message-catalog.mjs";
import { localizeBackendMessage } from "../backend-message.mjs";

export const mobileLocale = typeof location !== "undefined" && location.pathname === "/" &&
  navigator.userAgent.endsWith(" CageMobile/1 CageLocale/ru") ? "ru" : "zh-CN";

if (mobileLocale === "ru") {
  const [{ default: desktopRussian }, { default: mobileRussian }] = await Promise.all([
    import("../locales/ru.json", { with: { type: "json" } }),
    import("./ru.json", { with: { type: "json" } }),
  ]);
  setMessages({ ...desktopRussian, ...mobileRussian });
  document.documentElement.lang = mobileLocale;
}

export const mobileText = translate;

export function mobileBackendText(message) {
  return mobileLocale === "ru" ? localizeBackendMessage(message, mobileText) : message;
}

// A failed turn can also contain verbatim CLI output. Only translate the
// diagnostics Cage itself writes after a restart or a failed record save.
export function mobileTurnError({ status, error }) {
  if ((status === "interrupted" && error === "主机服务重新启动。请检查本轮结果后再发送消息。") ||
      (status === "failed" && error === "本轮结果未能保存，请检查主机磁盘后重新读取会话")) {
    return mobileText(error);
  }
  return error;
}
