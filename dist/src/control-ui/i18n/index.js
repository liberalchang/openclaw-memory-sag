import { translateControlUiMessage } from "../../host-compat/browser-sdk.js";
import { enMessages } from "./en.js";
import { zhCnMessages } from "./zh-CN.js";
let currentLocale = () => typeof navigator !== "undefined" && navigator.language ? navigator.language : "en";
const localeListeners = new Set();
/** Select active dictionary for `locale` (`zh*` -> `zh-CN`, otherwise `en`). */
export function selectMessages(locale) {
    return locale.toLowerCase().startsWith("zh") ? zhCnMessages : enMessages;
}
/** Bind reactive locale resolution to the OpenClaw Control UI host. */
export function bindLocale(host) {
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
    return typeof unsub === "function" ? unsub : () => { };
}
/** Subscribe to locale updates driven by `host.ui.onLocaleChange`. */
export function onLocaleUpdated(listener) {
    localeListeners.add(listener);
    return () => localeListeners.delete(listener);
}
/** Read current UI locale string. */
export function getLocale() {
    return currentLocale();
}
/** Translate a dotted message key using the active Control UI locale with `en` fallback. */
export function t(key, params) {
    return translateControlUiMessage(selectMessages, currentLocale(), key, params);
}
export { enMessages, zhCnMessages };
//# sourceMappingURL=index.js.map