/**
 * The Mail scribe's start-dialog choices, as plain state and validation. Task 6b renders the
 * controls; this module owns the defaults, the "since" domain and the options sent to start.
 */
import { type MailSince, type ScribeMode } from "./catalog.js";
export declare const MAIL_SINCE_CHOICES: readonly MailSince[];
/** The mutable choice state one Mail start dialog holds. */
export type MailFieldState = {
    mode: ScribeMode;
    since: MailSince;
    sent: boolean;
};
/** Initial Mail choices: ongoing, the last 7 days, sent mail included. */
export declare function mailFieldState(initial?: {
    since: MailSince;
    sent: boolean;
    schedule?: string;
}): MailFieldState;
/** Whether `value` is one of the "Starting from" choices. */
export declare function mailSinceValid(value: string): value is MailSince;
/** Whether `options` can start a Mail run: a known window and a boolean sent choice. */
export declare function mailOptionsValid(options: {
    since: string;
    sent: unknown;
}): boolean;
/** The options a start sends, keeping the schedule an earlier automation saved. */
export declare function mailFieldOptions(state: MailFieldState, initial?: {
    since: MailSince;
    sent: boolean;
    schedule?: string;
}): {
    since: MailSince;
    sent: boolean;
    schedule: string;
};
//# sourceMappingURL=mail-fields.d.ts.map