/**
 * The Mail scribe's start-dialog choices, as plain state and validation. Task 6b renders the
 * controls; this module owns the defaults, the "since" domain and the options sent to start.
 */
import { defaultOptions, MAIL_SCHEDULE } from "./catalog.js";
export const MAIL_SINCE_CHOICES = ["7d", "30d", "today"];
/** Initial Mail choices: ongoing, the last 7 days, sent mail included. */
export function mailFieldState(initial = defaultOptions("mail")) {
    return { mode: "ongoing", since: initial.since, sent: initial.sent };
}
/** Whether `value` is one of the "Starting from" choices. */
export function mailSinceValid(value) {
    return MAIL_SINCE_CHOICES.includes(value);
}
/** Whether `options` can start a Mail run: a known window and a boolean sent choice. */
export function mailOptionsValid(options) {
    return mailSinceValid(options.since) && typeof options.sent === "boolean";
}
/** The options a start sends, keeping the schedule an earlier automation saved. */
export function mailFieldOptions(state, initial = defaultOptions("mail")) {
    return {
        since: state.since,
        sent: state.sent,
        schedule: initial.schedule ?? MAIL_SCHEDULE,
    };
}
//# sourceMappingURL=mail-fields.js.map