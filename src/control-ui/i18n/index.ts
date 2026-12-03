import { translateControlUiMessage } from "../../host-compat/browser-sdk.js";
import { enMessages } from "./en.js";
import { zhCnMessages } from "./zh-CN.js";

let currentLocale = (): string =>
  typeof navigator !== "undefined" && navigator.language ? navigator.language : "en";

const localeListeners = new Set<(locale: string) => void>();

/** Select active dictionary for `locale` (`zh*` -> `zh-CN`, otherwise `en`). */
export function selectMessages(locale: string) {
  return locale.toLowerCase().startsWith("zh") ? zhCnMessages : enMessages;
}

/** Bind reactive locale resolution to the OpenClaw Control UI host. */
export function bindLocale(host: {
  readonly locale?: string;
  ui?: { onLocaleChange?: (listener: (locale: string) => void) => () => void };
}): () => void {
  currentLocale = () => {
    const hostLocale = host.locale?.trim();
    if (hostLocale) {
      return hostLocale;
    }
    return typeof navigator !== "undefined" && navigator.language ? navigator.language : "en";
  };
  const unsub = host.ui?.onLocaleChange?.((next) => {
    currentLocale = () => next;
    for (const cb of localeListeners) {
      cb(next);
    }
  });
  return typeof unsub === "function" ? unsub : () => {};
}

/** Subscribe to locale updates driven by `host.ui.onLocaleChange`. */
export function onLocaleUpdated(listener: (locale: string) => void): () => void {
  localeListeners.add(listener);
  return () => localeListeners.delete(listener);
}

/** Read current UI locale string. */
export function getLocale(): string {
  return currentLocale();
}

/** Translate a dotted message key using the active Control UI locale with `en` fallback. */
export function t(key: string, params?: Readonly<Record<string, string>>): string {
  return translateControlUiMessage(selectMessages, currentLocale(), key, params);
}

export { enMessages, zhCnMessages };
