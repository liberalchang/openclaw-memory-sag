/**
 * Truncate `value` to at most `maxChars` UTF-16 code units without splitting
 * a surrogate pair at the boundary.
 */
export function truncateUtf16Safe(value, maxChars) {
    const limit = Number.isFinite(maxChars) ? Math.floor(maxChars) : 0;
    if (limit <= 0 || value.length === 0) {
        return "";
    }
    if (value.length <= limit) {
        return value;
    }
    let end = limit;
    const lastCode = value.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        end -= 1;
    }
    return value.slice(0, end);
}
//# sourceMappingURL=text.js.map